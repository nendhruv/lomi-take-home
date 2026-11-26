import Anthropic from "@anthropic-ai/sdk";
import {
  buildExtractionPrompt,
  extractionJsonSchema,
  InvalidLlmOutputError,
  parseLlmOutput,
  type DocumentType,
  type LlmExtractionOutput,
} from "@lomi/core";

export interface ExtractorResult {
  model: string;
  /** Exactly what was sent, for debugging. */
  prompt: string;
  /** Full raw API response. */
  raw: unknown;
  usage: unknown;
  output: LlmExtractionOutput;
}

/** The LLM boundary. The worker depends on this interface; tests substitute a fake. */
export interface Extractor {
  readonly model: string;
  promptFor(type: DocumentType, text: string): string;
  extract(type: DocumentType, text: string): Promise<ExtractorResult>;
}

/** Errors worth retrying (rate limits, overload, network, timeouts, malformed output). */
export class TransientExtractionError extends Error {}
/** Errors retrying won't fix (bad key, bad request, refusal, unparseable PDF). */
export class PermanentExtractionError extends Error {}

/** Thrown with the raw response attached so the run log keeps it even on failure. */
export class LlmResponseError extends Error {
  constructor(
    message: string,
    readonly raw: unknown,
    readonly transient: boolean,
  ) {
    super(message);
  }
}

export function renderPrompt(type: DocumentType, text: string): string {
  const { system, user } = buildExtractionPrompt(type, text);
  return `### system\n${system}\n\n### user\n${user}`;
}

export class AnthropicExtractor implements Extractor {
  private readonly client: Anthropic;

  constructor(
    apiKey: string | undefined,
    readonly model: string,
  ) {
    // SDK retries once on 429/5xx/connection errors; anything beyond that goes back to our queue's
    // backoff. timeout × (retries+1) stays well inside the worker lease.
    this.client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1 });
  }

  promptFor(type: DocumentType, text: string): string {
    return renderPrompt(type, text);
  }

  async extract(type: DocumentType, text: string): Promise<ExtractorResult> {
    const { system, user } = buildExtractionPrompt(type, text);
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create({
        model: this.model,
        max_tokens: 4096,
        system,
        messages: [{ role: "user", content: user }],
        output_config: { format: { type: "json_schema", schema: extractionJsonSchema(type) } },
      });
    } catch (err) {
      throw classifyApiError(err);
    }

    if (response.stop_reason === "refusal") {
      throw new LlmResponseError("Model refused the request.", response, false);
    }
    if (response.stop_reason === "max_tokens") {
      throw new LlmResponseError("Model output was truncated (max_tokens).", response, true);
    }
    const textBlock = response.content.find((b) => b.type === "text");
    if (!textBlock || textBlock.type !== "text") {
      throw new LlmResponseError("Model returned no text output.", response, true);
    }
    let output: LlmExtractionOutput;
    try {
      output = parseLlmOutput(JSON.parse(textBlock.text));
    } catch (err) {
      const msg = err instanceof InvalidLlmOutputError ? err.message : "Model output was not valid JSON.";
      throw new LlmResponseError(msg, response, true);
    }
    return { model: response.model, prompt: renderPrompt(type, text), raw: response, usage: response.usage, output };
  }
}

function classifyApiError(err: unknown): Error {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new PermanentExtractionError(`LLM authentication failed (check ANTHROPIC_API_KEY): ${err.message}`);
  }
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError) {
    return new PermanentExtractionError(`LLM rejected the request: ${err.message}`);
  }
  if (err instanceof Anthropic.APIError) {
    // 429, 5xx, 529 overloaded, connection errors and timeouts (status undefined).
    return new TransientExtractionError(`LLM call failed${err.status ? ` (${err.status})` : ""}: ${err.message}`);
  }
  if (err instanceof Error && /api key|apiKey/i.test(err.message)) {
    return new PermanentExtractionError(`LLM is not configured: ${err.message}`);
  }
  return new TransientExtractionError(err instanceof Error ? err.message : String(err));
}
