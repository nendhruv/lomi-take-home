import type { Progress } from "@lomi/core";

export function ProgressBar({ progress }: { progress: Progress }) {
  const { total } = progress;
  if (total === 0) return <span className="muted">—</span>;
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <div className="progress">
      <div className="progress-bar" aria-hidden>
        <span className="seg seg-approved" style={{ width: pct(progress.approved) }} />
        <span className="seg seg-corrected" style={{ width: pct(progress.corrected) }} />
        <span className="seg seg-carried" style={{ width: pct(progress.carried_over) }} />
      </div>
      <span className="progress-label">
        {progress.pending > 0 ? <strong>{progress.pending} to review</strong> : <span className="done">All reviewed</span>}
        <span className="muted">
          {" "}
          · {progress.approved} approved · {progress.corrected} corrected · {progress.carried_over} carried over
        </span>
      </span>
    </div>
  );
}
