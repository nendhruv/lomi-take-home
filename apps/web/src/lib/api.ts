import type { DocumentDetail, DocumentMatch, DocumentSummary, ReviewRequest } from "@lomi/core";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { cache: "no-store", ...init });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.error?.message ?? `Request failed (${res.status})`, body?.error?.code);
  return body as T;
}

export const api = {
  listDocuments: () => call<{ documents: DocumentSummary[] }>("/documents").then((r) => r.documents),
  getDocument: (id: string, versionNumber?: number) =>
    call<DocumentDetail>(versionNumber ? `/documents/${id}/versions/${versionNumber}` : `/documents/${id}`),
  matchDocument: (form: FormData) =>
    call<{ matches: DocumentMatch[] }>("/documents/match", { method: "POST", body: form }).then((r) => r.matches),
  createDocument: (form: FormData) => call<DocumentDetail>("/documents", { method: "POST", body: form }),
  addVersion: (id: string, form: FormData) => call<DocumentDetail>(`/documents/${id}/versions`, { method: "POST", body: form }),
  setType: (id: string, type: string) =>
    call<DocumentDetail>(`/documents/${id}/type`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type }),
    }),
  retry: (id: string) => call<DocumentDetail>(`/documents/${id}/retry`, { method: "POST" }),
  review: (valueId: string, body: ReviewRequest) =>
    call<DocumentDetail>(`/values/${valueId}/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
};
