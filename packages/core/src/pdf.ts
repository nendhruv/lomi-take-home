/** PDF → text. Separate subpath (@lomi/core/pdf) so browser bundles never load the PDF parser. */
import { extractText } from "unpdf";

export class PdfParseError extends Error {}

/** Parses a PDF into plain text (pages joined). Empty text is a permanent failure (e.g. a scanned PDF; no OCR). */
export async function parsePdfText(pdf: Uint8Array): Promise<string> {
  let text: string;
  try {
    // unpdf may detach the buffer it is given; pass a copy so the caller's bytes stay usable.
    ({ text } = await extractText(new Uint8Array(pdf), { mergePages: true }));
  } catch (err) {
    throw new PdfParseError(`Could not parse PDF: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!text.trim()) throw new PdfParseError("PDF contains no extractable text (scanned image? OCR is not supported).");
  return text;
}
