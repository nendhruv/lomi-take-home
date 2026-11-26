"use client";
import { useState } from "react";
import { DOCUMENT_TYPES, type DocumentDetail, type DocumentSummary } from "@lomi/core";
import { api } from "@/lib/api";
import { isBusy } from "@/lib/format";

export const typeName = (t: string) => t.replace(/_/g, " ");

/** "invoice · AI-detected", "Detecting type…", or "Type needed". */
export function TypeLabel({ doc }: { doc: DocumentSummary }) {
  if (doc.needsType) return <span className="badge type-needed">Type needed</span>;
  if (!doc.type) return <span className="muted small">{isBusy(doc.status) ? "Detecting type…" : "Type unknown"}</span>;
  return (
    <span className="muted small">
      {typeName(doc.type)}
      {doc.typeSource === "llm" && (
        <span className="ai-tag" title="Detected by the LLM because no type was chosen at upload">
          AI-detected
        </span>
      )}
    </span>
  );
}

/** Select + button to set the type. On a typed document this re-extracts as a new version. */
export function TypePicker({
  doc,
  onChanged,
  label,
}: {
  doc: DocumentDetail;
  onChanged: (d: DocumentDetail) => void;
  label: string;
}) {
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = DOCUMENT_TYPES.filter((t) => t !== doc.type);

  async function apply() {
    if (!choice) return;
    if (
      doc.type &&
      !window.confirm(
        `Change type to "${typeName(choice)}"?\n\nThe same PDF is re-extracted as a new version with ${typeName(choice)} fields. The current version and its reviews stay in the version history.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      onChanged(await api.setType(doc.id, choice));
      setChoice("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="type-picker">
      <select value={choice} onChange={(e) => setChoice(e.target.value)} disabled={busy}>
        <option value="">{doc.type ? "Change type…" : "Choose type…"}</option>
        {options.map((t) => (
          <option key={t} value={t}>
            {typeName(t)}
          </option>
        ))}
      </select>
      {choice && (
        <button onClick={() => void apply()} disabled={busy}>
          {busy ? "Saving…" : label.replace("{type}", typeName(choice))}
        </button>
      )}
      {error && <span className="error small"> {error}</span>}
    </span>
  );
}
