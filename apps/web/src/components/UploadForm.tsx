"use client";
import { useState, type FormEvent } from "react";
import { DOCUMENT_TYPES, type DocumentMatch } from "@lomi/core";
import { api } from "@/lib/api";

/**
 * "Add new document". Before creating anything, asks the API whether the PDF's content matches an
 * existing document's current version; if so, the reviewer decides: new version, or separate document.
 */
export function UploadForm({ onUploaded }: { onUploaded: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ form: HTMLFormElement; data: FormData; matches: DocumentMatch[] } | null>(null);

  async function run(action: () => Promise<unknown>, form: HTMLFormElement) {
    setBusy(true);
    setError(null);
    try {
      await action();
      form.reset();
      setPending(null);
      onUploaded();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError(null);
    const matches = await api.matchDocument(data).catch(() => [] as DocumentMatch[]);
    setBusy(false);
    if (matches.length > 0) setPending({ form, data, matches });
    else await run(() => api.createDocument(data), form);
  }

  function asVersion(m: DocumentMatch) {
    if (!pending) return;
    const versionData = new FormData();
    versionData.append("file", pending.data.get("file") as File);
    void run(() => api.addVersion(m.id, versionData), pending.form);
  }

  return (
    <div className="upload-wrap">
      <form className="upload" onSubmit={submit}>
        <select name="type" defaultValue="" title="Leave on 'Detect automatically' to let the LLM decide">
          <option value="">Type: detect automatically</option>
          {DOCUMENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t.replace("_", " ")}
            </option>
          ))}
        </select>
        <input name="title" placeholder="Title (optional)" />
        <input name="file" type="file" accept="application/pdf,.pdf" required onChange={() => setPending(null)} />
        <button type="submit" disabled={busy || pending !== null}>
          {busy ? "Checking…" : "Add new document"}
        </button>
      </form>
      {pending && (
        <div className="match-prompt" role="alert">
          {pending.matches.map((m) => (
            <div key={m.id} className="match">
              <div>
                {m.identical ? (
                  <>
                    <strong>This PDF is identical</strong> to the current version (v{m.versionNumber}) of “{m.title}”.
                  </>
                ) : (
                  <>
                    <strong>This looks like a new version</strong> of “{m.title}” ({Math.round(m.similarity * 100)}% of lines match
                    its v{m.versionNumber}).
                  </>
                )}
              </div>
              <button disabled={busy} onClick={() => asVersion(m)}>
                Upload as v{m.versionNumber + 1} of this document
              </button>
            </div>
          ))}
          <div className="match-actions">
            <button className="secondary" disabled={busy} onClick={() => void run(() => api.createDocument(pending.data), pending.form)}>
              No, create a separate document
            </button>
            <button className="link" onClick={() => setPending(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
