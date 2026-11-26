import { readFileSync } from "node:fs";
import path from "node:path";
import type { Classification, DocumentType, LlmExtractionOutput } from "@lomi/core";
import { renderClassificationPrompt, renderPrompt, type ClassifierResult, type Extractor, type ExtractorResult } from "../src/llm.js";
export { resetDb, testPrisma } from "@lomi/db/testing";

export const fixturesDir = path.resolve(import.meta.dirname, "../../../fixtures/documents");
export const pdf = (name: string) => new Uint8Array(readFileSync(path.join(fixturesDir, name)));

const line = (text: string, prefix: string) => text.split("\n").find((l) => l.trim().startsWith(prefix))?.trim() ?? null;

/** Answers like a well-behaved LLM would for the invoice fixtures: reads values off the actual text. */
export function invoiceAnswer(text: string): LlmExtractionOutput {
  const pick = (field: string, prefix: string, value: (l: string) => string) => {
    const l = line(text, prefix);
    return l ? { field, value: value(l), evidence: l, gap_reason: null } : { field, value: null, evidence: null, gap_reason: "not found" };
  };
  const after = (l: string) => l.slice(l.indexOf(":") + 1).trim();
  return {
    fields: [
      pick("invoice_number", "Invoice Number:", after),
      pick("issue_date", "Issue Date:", after),
      pick("due_date", "Due Date:", after),
      pick("vendor_name", "MERIDIAN OFFICE SUPPLIES LLC", () => "Meridian Office Supplies LLC"),
      pick("total_amount", "Total Due:", (l) => after(l).replace(/[$,]/g, "")),
    ],
  };
}

type Behaviour = (type: DocumentType, text: string, call: number) => Promise<LlmExtractionOutput> | LlmExtractionOutput;

type ClassifyBehaviour = (text: string) => Promise<Classification> | Classification;

export class FakeExtractor implements Extractor {
  readonly model = "fake-model";
  calls = 0;
  classifyCalls = 0;
  constructor(
    private behaviour: Behaviour = (_t, text) => invoiceAnswer(text),
    private classifyBehaviour: ClassifyBehaviour = () => ({ type: "invoice", confidence: "high", reason: "An invoice." }),
  ) {}
  async classify(text: string): Promise<ClassifierResult> {
    this.classifyCalls++;
    const output = await this.classifyBehaviour(text);
    return { model: this.model, prompt: renderClassificationPrompt(text), raw: { fake: true, output }, usage: {}, output };
  }
  promptFor(type: DocumentType, text: string) {
    return renderPrompt(type, text);
  }
  async extract(type: DocumentType, text: string): Promise<ExtractorResult> {
    this.calls++;
    const output = await this.behaviour(type, text, this.calls);
    return { model: this.model, prompt: renderPrompt(type, text), raw: { fake: true, output }, usage: { input_tokens: 1 }, output };
  }
}

/** A promise you can resolve from outside — used to hold an extraction "mid-flight". */
export function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}
