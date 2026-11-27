# Design notes

How the system works and why it's built this way. Start with the [README](../README.md) to run it.

- [Architecture](#architecture)
- [Schema](#schema)
- [Redis vs Postgres](#redis-vs-postgres)
- [Extraction and the hallucination defense](#extraction-and-the-hallucination-defense)
- [Re-extraction and carry-over](#re-extraction-and-carry-over)
- [Open decisions](#open-decisions)
- [Testing](#testing)
- [Cut for time](#cut-for-time)
- [At 10,000 documents](#at-10000-documents)

## Architecture

```
 browser ──▶ web (Next.js) ──/api/* proxy──▶ api (Express) ──▶ Postgres  ◀── source of truth
                                               │  enqueue after commit            ▲
                                               ▼                                  │ claim, lease,
                                        Redis (BullMQ) ──▶ worker ──▶ Anthropic   │ values, reviews,
                                               ▲             │                    │ run log
                                               └── sweeper ◀─┴────────────────────┘
                                         (rebuilds the queue from Postgres)
```

- **api** validates input, writes Postgres, enqueues a job and returns. It never waits for the LLM.
- **worker** claims a version, parses the PDF, detects the type if none was given, calls the LLM, validates
  the evidence and commits values with carry-over. Its **sweeper** reconciles Redis with Postgres on boot
  and every 10 s.
- **web** is a client-side app that polls the api only while something is queued or extracting.

## Schema

```
Document ──< DocumentVersion ──< ExtractionRun        (one per attempt and kind: classify | extract)
   │ currentVersionId    │
   └─────────────────────┴──< ExtractedValue ──< Review   (append-only)
                               │ previousValueId → same field in the version it was compared with
                               │ UNIQUE(versionId, field)
```

| Table | Holds | Why |
|---|---|---|
| `Document` | title, `type` (nullable), `typeSource` (`user`/`llm`), `currentVersionId` | Type is known up front or detected later; the source is kept so the UI can say "AI-detected". |
| `DocumentVersion` | PDF bytes, `parsedText`, `status` (`queued`, `extracting`, `extracted`, `failed`, `superseded`), `attempts`, `leaseExpiresAt`, `lastError` | Each version keeps its own text, so evidence checks and highlighting for version N keep working after N+1 exists. Attempts and the lease live here, not in Redis, so they survive a flush. |
| `ExtractionRun` | prompt, raw LLM response, usage, outcome, error | Every LLM call is debuggable after the fact, including failed ones. |
| `ExtractedValue` | normalized `value` (null = gap), `evidence` + character offsets, `gapReason`, `reviewStatus`, `previousValueId` | Immutable once written. `UNIQUE(versionId, field)` is the database-level guarantee that a version never gets duplicate values. |
| `Review` | `approve` / `correct`, `correctedValue`, `note`, `carriedFromReviewId` | Append-only history; the latest row is the current review. Carried-over reviews are copies that point at the original. |

`reviewStatus` on the value (`pending`, `approved`, `corrected`, `carried_over`) is denormalized from the
latest review so progress counts are one `GROUP BY`. Nothing is ever deleted: old versions, their values
and their reviews stay queryable (`GET /documents/:id/versions/:n`).

## Redis vs Postgres

**The rule: Postgres stores everything a user can see or that must survive; Redis only delivers "go work
on version X" and spaces out retries.** A lost or duplicated Redis job is therefore harmless: the
sweeper re-creates lost ones, and Postgres guards turn duplicates into no-ops.

**Upload.** One transaction inserts the version as `queued`, marks older unfinished versions
`superseded` and makes the new one current. After the commit the api enqueues a job whose id is derived
from the version id. The enqueue fails fast (no offline queue, 1 s cap). If it fails, the upload still
returns 202: the `queued` row acts as the outbox and the sweeper enqueues it.

**Claim.** One conditional `UPDATE … SET status='extracting', attempts=attempts+1, leaseExpiresAt=now+20s
WHERE id=? AND attempts<3 AND (status='queued' OR (status='extracting' AND leaseExpiresAt<now))`. If no
row matches, the job is dropped: the version is done, superseded or owned by a live worker.

**Lease.** While working, the worker renews its lease every 5 s. BullMQ's own lock (20 s) and stalled
check (10 s) are set to the same timescale, so a job held by a dead worker is released about when its
Postgres lease expires.

**Commit.** One transaction locks the version row (`FOR UPDATE`), checks that the attempt number is still
this worker's, writes the values (`createMany` against the unique key) and any carried-over reviews, and
marks the version `extracted`. A worker whose lease was taken over discards its results.

**Sweeper.** Expired lease → back to `queued`, or `failed` once 3 attempts are used. Every `queued` row is
re-added to Redis; re-adding an existing job id is a no-op. Finished jobs are removed from Redis because
their outcome already lives in Postgres.

| Failure | What happens |
|---|---|
| Worker killed mid-extraction | The lease expires within 20 s; the sweeper re-queues and closes the dead attempt's run log as *interrupted*; the next attempt completes (about 25 s in practice). |
| Redis killed mid-extraction | The in-flight job still commits to Postgres; the worker reconnects when Redis is back and the sweeper re-adds anything still `queued`. |
| `FLUSHALL` + restart | Postgres is untouched. On boot the sweeper re-enqueues every `queued` row and recovers expired `extracting` ones. |
| Redis down during upload | The upload still succeeds; the enqueue is deferred to the sweeper once Redis is back. |
| Same job delivered twice, or two workers | Only one claim succeeds; the unique key and attempt guard make a second commit a no-op. |
| LLM 429 / 5xx / timeout / malformed output | Transient: the version goes back to `queued` in Postgres first, then BullMQ retries with backoff. After 3 attempts → `failed`. |
| Bad API key, refusal, unreadable PDF | Permanent: `failed` immediately with the reason; **Retry** resets the attempt budget. |
| Postgres killed mid-extraction | The api returns 500 while it's down. The in-flight LLM result can't be committed; once Postgres is back, the lease expires and the sweeper re-queues it, and attempt 2 completes (about 23 s after restart in practice), with no duplicate values. |

## Extraction and the hallucination defense

1. **Parse** the PDF with `unpdf` and store the text on the version.
2. **Type.** If the uploader chose one, use it. Otherwise ask the LLM to classify the first 6,000
   characters (structured output: type, confidence, reason). Unknown type or low confidence → nothing is
   extracted and the reviewer is asked to choose.
3. **Extract** with structured output: for each expected field, a value, an evidence quote and a
   gap reason. The prompt forbids inferring or computing values (e.g. deriving a due date from payment
   terms).
4. **Validate** every field in code:
   - the evidence must appear in **this version's** text: exact match first, then with whitespace runs
     collapsed (PDF layout spacing). Characters, case and punctuation must match. Offsets are stored
     against the original text for highlighting;
   - the value must normalize for its type (money `5230.29`, date `2025-10-14`, percent `4.2`, number);
   - money, number and percent values must actually occur inside their own evidence.
   Any failure turns the value into a **gap** with the reason (e.g. *"Quoted evidence was not found
   verbatim…"*). The value is discarded, never kept.
5. **Log** the prompt and the raw response on an `ExtractionRun` row, successful or not.

The model is `claude-haiku-5-5`: one page costs about 1,300 input and 300–800 output tokens (≈ $0.0005).
The evidence check is what makes a small model safe here: a wrong quote can't slip through as a
confident value. `ANTHROPIC_MODEL` switches models without code changes.

## Re-extraction and carry-over

For each field of the new version, compared with the **latest earlier version that finished
extraction**:

> carry the review over **iff** the previous value was reviewed and had evidence, **and** that evidence
> quote still appears in the new version's text (whitespace-insensitive), **and** the new value equals the
> previous value after normalization.

Otherwise the value is **pending**, linked to the previous value so the UI shows what it was and how it
was reviewed.

- **Not position-based.** The revised invoice adds lines and changes the header, so every offset moves.
  The check is "is the passage still there?", not "is it in the same place?".
- **Doesn't depend on the LLM quoting the same passage twice.** It checks the *old* quote against the
  *new* text, and separately compares values.
- **Doubt resolves to pending.** A false "changed" costs a reviewer one click; a false "unchanged" would
  silently keep a stale approval.
- **Fixture result:** invoice v1 → v2 keeps `invoice_number`, `issue_date` and `vendor_name` (including a
  correction on it) and re-queues exactly `due_date` (Net 30 → Net 60) and `total_amount`.
- **Race-free.** Reviews are accepted only on the current version, so a version that is superseded or
  older can't receive reviews after a newer one has read them.

Known limitations: a very short quote that also appears elsewhere in the document can count as "still
present". The value comparison catches this whenever the value itself changed. A gap the reviewer filled
in by hand has no evidence to re-check, so it goes back to pending on the next version.

## Open decisions

| Decision | Chosen | Why / trade-off |
|---|---|---|
| Correction model | **Beside** the extracted value (`Review.correctedValue`) | Provenance: you can always see what the LLM said and what the human changed. The API returns `value` (LLM) and `effectiveValue` (after review). |
| New version while the previous one is extracting | **Supersede** | The newest PDF is what matters; no reviewer time is wasted on a stale version. Alternatives: *queue* (simpler ordering, but extracts a version nobody will review) and *reject* (pushes the problem onto the user). An in-flight superseded run still finishes and keeps its values for history. |
| What "unchanged" means | Old quote still in new text **and** same value | See above. |
| How strict "verbatim" is | Exact, else whitespace-collapsed | PDF extraction emits layout spacing the model can't reproduce byte for byte; tolerating anything more (case, punctuation) would accept paraphrases. |
| Parsed text | Stored per version | Re-parsing could drift if the parser changes; stored text guarantees version N is validated and highlighted against exactly what was extracted. |
| UI updates | Poll every 2 s **only while** something is queued or extracting | Extraction takes seconds and there's one reviewer. SSE would need pub/sub that also has to survive a Redis flush, with no visible gain. |
| Retries | Transient errors ×3 with backoff; permanent errors fail at once | A single 529 shouldn't fail a document; a bad key shouldn't burn three calls. |
| Gaps | Reviewable: confirm "not in document" or enter the value | Every field reaches a reviewed state, so "nothing pending" means done. |
| Document type | Optional; LLM detects when missing; reviewer picks when unsure; changing it re-extracts as a new version | Never extracts with a guessed field set. A type chosen by a person is never overwritten. |
| Possible duplicate uploads | Line-level text similarity ≥ 0.6 → suggest "new version of X"; the reviewer confirms | Two invoices from the same vendor share headers and footers, so auto-attaching could merge two clients' documents. |
| PDF storage | Postgres `bytea` | The api and worker share no filesystem, and one-page PDFs are small. At scale → object storage (below). |
| LLM provider | Anthropic, Haiku 5.5 | Cheapest current model with structured output; the evidence check covers its mistakes. |

## Testing

About 90 tests, run through `turbo` (`pnpm test`). They focus on what's most likely to break:

- **`packages/core`** (pure, fast): the evidence matcher (exact, whitespace, offsets, rejecting
  paraphrases), normalizers, extraction validation (hallucinated quotes, missing fields, numbers absent
  from their evidence), the carry-over rule on the real fixture text (exactly 2 pending), similarity and
  classification.
- **`apps/worker`** (real Postgres + Redis): idempotency, including 3 concurrent runs; crash after commit;
  a lost lease discarding results; transient → retry → failed; permanent failures; supersede
  mid-extraction; sweeper recovery after a flush, without duplicate jobs; type detection, including a
  person's choice winning over the LLM's.
- **`apps/api`** (supertest + real Postgres): upload returns immediately even if the enqueue is lost;
  validation; reviews (approve, correct, fill a gap, 409 on old versions); retry; type set/change; match.

These were also run by hand against the full Docker stack with the real model: kill the worker
mid-extraction, `FLUSHALL` + restart mid-extraction, a new version mid-extraction, and no API key.

## Cut for time

- **Auth and multiple reviewers.** Reviews are last-write-wins (history is kept). Next: users, review
  attribution and optimistic concurrency on review.
- **OCR.** Scanned PDFs fail with "no extractable text".
- **Long documents.** The whole text goes into one prompt. Next: chunk by page and merge, with evidence
  per page.
- **Review history UI and undo.** The data is stored (append-only) but not shown.
- **CI and pruned images.** One Docker image runs every service; next: `turbo prune` per app and a CI
  workflow running `pnpm build lint typecheck test` against service containers.
- **Prompt evaluation.** A small labelled set to measure gap and evidence-failure rates before changing
  the prompt or model.

## At 10,000 documents

- **PDF bytes → object storage** (GCS/S3), with Postgres keeping the key and a content hash. Identical
  re-uploads are detected by hash, without any LLM call.
- **List and progress:** paginate and filter ("needs review"), and keep progress counts denormalized
  on the version instead of a `GROUP BY` per page load.
- **Sweeper:** batched queries with `FOR UPDATE SKIP LOCKED` so several workers can sweep without
  stepping on each other. The `(status, updatedAt)` index already supports it.
- **Workers:** scale horizontally. Add a BullMQ rate limiter sized to the LLM rate limit, prompt caching
  for the fixed system prompt, and the Message Batches API (half price) for bulk backfills.
- **Duplicate detection:** the current match compares against every document (O(n)). Replace it with an
  index (MinHash/LSH, or embeddings in pgvector).
- **Run log:** move raw responses older than N days to cold storage; partition `ExtractionRun` by month.
- **Observability:** metrics per prompt version on gap rate, evidence-failure rate, retries and cost
  per document, so a model or prompt change is measured rather than guessed.
- **UI:** with many concurrent reviewers, switch from polling to SSE.
