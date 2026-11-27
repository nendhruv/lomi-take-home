# PDF extraction with human review

PDFs go in, an LLM extracts the expected fields with the exact passage each value came from, and a
reviewer approves or corrects every value beside its source quote. When a revised PDF arrives, reviews
whose evidence didn't change carry over; only what changed goes back to the reviewer.

**Live demo:** https://app-production-1f74d454.up.railway.app · **Design notes:** [docs/DESIGN.md](docs/DESIGN.md) ·
**Original brief:** [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md)

## Run it

Needs Docker. (Node 22 + pnpm only if you want to run things outside Docker.)

```sh
cp .env.example .env        # then set ANTHROPIC_API_KEY=sk-ant-...
docker compose up
```

Open **http://localhost:3000**. Compose runs migrations, seeds version 1 of the three sample documents
from `fixtures/`, and the worker extracts them within a few seconds.

| Service | Host port | Notes |
|---|---|---|
| web (Next.js) | 3000 | proxies `/api/*` to the api |
| api (Express) | 4000 | `GET /health` |
| Postgres | 55432 | unusual host ports so the stack doesn't collide with a local Postgres/Redis |
| Redis | 56379 | |

No API key? Everything still starts; the seeded documents show **Failed** with the reason. Add the key,
`docker compose up -d worker`, and click **Retry**.

### Deployment

The live demo runs on Railway from the same Dockerfile: managed Postgres and Redis on Railway's private
network, plus one `app` container running api, worker and web as separate processes
(`APP_SERVICE=all` in [scripts/start.sh](scripts/start.sh); `api`/`worker`/`web` run them one per
container). Only the web app is public; Postgres, Redis and the api stay on the private network. An
optional shared password can be switched on with `BASIC_AUTH_USER`/`BASIC_AUTH_PASSWORD` (off when unset,
as on the demo). In production I'd run the three as separate services (e.g. Cloud Run + Cloud SQL +
Memorystore) so the worker scales independently.

## What to click first

1. **Invoice — Meridian Office Supplies.** Each value sits beside its quote; click a value to highlight
   the passage in the document text. Approve some, **Correct** one (value + optional note).
2. **New version** on the invoice's row → choose `fixtures/documents/invoice-001.v2.pdf`. A few seconds
   later: *2 values need your review · 2 changed since the previous version* (due date, total). The other
   three are **Carried over**, corrections included. The version dropdown still shows v1 and its reviews.
3. **Market report.** `median_household_income` is a **gap** with its reason — the PDF never states it.
4. **Add new document** with *Type: detect automatically* and `fixtures/documents/lease-excerpt-001.pdf`.
   It's recognised as a near-identical copy of the seeded lease and you're asked whether it's a new
   version; choose *create a separate document* and the type is detected by the LLM (*AI-detected*).

## Try to break it

| Do this | Expected |
|---|---|
| Upload a version, then immediately `docker compose kill worker && docker compose start worker` | The version finishes on its own within ~25 s (lease expiry + sweep). |
| `docker compose exec redis redis-cli FLUSHALL && docker compose restart` | No values, reviews or job outcomes lost; anything mid-extraction completes. |
| Upload two versions back to back | The first becomes **superseded** (kept for history), the second extracts and carries reviews over. |
| Remove the API key and retry | **Failed** with a readable reason and a Retry button — never stuck in *extracting*. |

## Repo layout

Turborepo + pnpm workspaces. `turbo.json` wires `build`, `typecheck`, `lint` and `test` with real
dependencies between packages.

| Package | What it is | Why it's separate |
|---|---|---|
| `apps/api` | Express HTTP API | Request path only: validates, writes Postgres, enqueues. Never calls the LLM. |
| `apps/worker` | BullMQ consumer + recovery sweeper | Slow, failure-prone LLM work in its own process: killable and scalable without touching the API. |
| `apps/web` | Next.js review UI | Talks to the api through a runtime proxy route; imports only types and pure helpers. |
| `packages/core` | Pure domain logic: evidence check, normalization, carry-over rule, prompts/schemas, API contract types | No I/O, so the rules that matter most are unit-tested in milliseconds and shared by api, worker and web. `@lomi/core/pdf` is a separate subpath so browsers never load the PDF parser. |
| `packages/db` | Prisma schema, migrations, client, seed, version/supersede transaction, test helpers | One owner of the schema and of the "add a version" rule used by api, seed and tests. |
| `packages/config` | Shared tsconfig + ESLint | Consistent settings without copy-paste. |

```sh
pnpm install
docker compose up -d postgres redis   # tests use real Postgres (separate test DBs) and Redis (db 1)
pnpm build && pnpm lint && pnpm typecheck && pnpm test
```

## Decisions at a glance

Details and trade-offs for each are in [docs/DESIGN.md](docs/DESIGN.md#open-decisions).

- **Postgres is the source of truth; Redis only delivers jobs.** Status, attempts, worker leases, values,
  reviews and the LLM run log live in Postgres; a sweeper rebuilds the queue from it.
- **Corrections sit beside the extracted value**, never overwrite it. Reviews are append-only.
- **"Unchanged" = the previous version's quote still appears in the new text and the value is the same.**
  Positions don't matter, so text moving around doesn't break it. Any doubt → pending.
- **A new version mid-extraction supersedes the old one.** The old one's results are kept for history.
- **Verbatim evidence check tolerates whitespace only.** Unverifiable quotes become gaps.
- **Type is optional.** Given → used as-is. Missing → the LLM detects it; if unsure, the reviewer picks.
- **Possible duplicates are suggested by content**, never attached without the reviewer confirming.
- **The UI polls only while something is extracting.** One reviewer and a few seconds of work don't justify
  streaming.
- **Model: `claude-haiku-5-5`**, about $0.0005 per page-long document; change it with `ANTHROPIC_MODEL`.

## Cut for time, and next

Auth and multi-reviewer conflict handling, OCR for scanned PDFs, chunking for
long documents, a review-history view, CI, and per-app pruned Docker images. What changes at 10,000
documents: [docs/DESIGN.md](docs/DESIGN.md#at-10000-documents).
