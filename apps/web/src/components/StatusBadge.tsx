import type { ReviewStatus, VersionStatus } from "@lomi/core";
import { REVIEW_LABEL, STATUS_LABEL } from "@/lib/format";

export function StatusBadge({ status }: { status: VersionStatus | null }) {
  if (!status) return null;
  return <span className={`badge status-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function ReviewBadge({ status }: { status: ReviewStatus }) {
  return <span className={`badge review-${status}`}>{REVIEW_LABEL[status]}</span>;
}
