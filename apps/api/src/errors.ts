import type { ErrorRequestHandler } from "express";
import multer from "multer";
import { ZodError } from "zod";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found`, "not_found");
export const conflict = (message: string, code = "conflict") => new HttpError(409, message, code);
export const badRequest = (message: string, code = "bad_request") => new HttpError(400, message, code);

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code ?? "error", message: err.message } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: { code: "validation", message: err.issues.map((i) => i.message).join("; ") } });
    return;
  }
  if (err instanceof multer.MulterError) {
    res.status(400).json({ error: { code: err.code.toLowerCase(), message: err.message } });
    return;
  }
  console.error(err);
  res.status(500).json({ error: { code: "internal", message: "Internal server error" } });
};
