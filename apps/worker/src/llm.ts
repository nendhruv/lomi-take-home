import Anthropic from "@anthropic-ai/sdk";
import {
  buildClassificationPrompt,
  buildExtractionPrompt,
  classificationJsonSchema,
  extractionJsonSchema,
  InvalidClassificationError,
  InvalidLlmOutputError,
  parseClassification,
  parseLlmOutput,
  type Classification,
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

export interface ClassifierResult {
  model: string;
  prompt: string;
  raw: unknown;
  usage: unknown;
  output: Classification;
}

/** The LLM boundary. The worker depends on this interface; tests substitute a fake. */
export interface Extractor {
  readonly model: string;
  promptFor(type: DocumentType, text: string): string;
  extract(type: DocumentType, text: string): Promise<ExtractorResult>;
  /** Only called when the uploader didn't choose a type. */
  classify(text: string): Promise<ClassifierResult>;
}

/** Errors worth retrying (rate limits, overload, network, timeouts, malformed output). */
export class TransientExtractionError extends Error {}
/** Errors retrying won't fix (bad key, bad request, refusal, unparseable PDF). */
export class PermanentExtractionError extends Error {}
/** Detection ran but couldn't decide; the reviewer chooses the type. Permanent until they do. */
export class TypeUndeterminedError extends PermanentExtractionError {}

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

const render = ({ system, user }: { system: string; user: string }) => `### system\n${system}\n\n### user\n${user}`;

export function renderPrompt(type: DocumentType, text: string): string {
  return render(buildExtractionPrompt(type, text));
}

export function renderClassificationPrompt(text: string): string {
  return render(buildClassificationPrompt(text));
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
    const { response, json } = await this.structured(buildExtractionPrompt(type, text), extractionJsonSchema(type), 4096);
    let output: LlmExtractionOutput;
    try {
      output = parseLlmOutput(json);
    } catch (err) {
      throw new LlmResponseError(err instanceof InvalidLlmOutputError ? err.message : String(err), response, true);
    }
    return { model: response.model, prompt: renderPrompt(type, text), raw: response, usage: response.usage, output };
  }

  async classify(text: string): Promise<ClassifierResult> {
    const { response, json } = await this.structured(buildClassificationPrompt(text), classificationJsonSchema(), 1024);
    let output: Classification;
    try {
      output = parseClassification(json);
    } catch (err) {
      throw new LlmResponseError(err instanceof InvalidClassificationError ? err.message : String(err), response, true);
    }
    return { model: response.model, prompt: renderClassificationPrompt(text), raw: response, usage: response.usage, output };
  }

  /** One structured-output call; maps API errors and unusable responses to our error types. */
  private async structured(prompt: { system: string; user: string }, schema: Record<string, unknown>, maxTokens: number) {
    let response: Anthropic.Message;
    try {
      response = await this.client.messages.create({
        model: this.model,
        max_tokens: maxTokens,
        system: prompt.system,
        messages: [{ role: "user", content: prompt.user }],
        output_config: { format: { type: "json_schema", schema } },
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
    try {
      return { response, json: JSON.parse(textBlock.text) as unknown };
    } catch {
      throw new LlmResponseError("Model output was not valid JSON.", response, true);
    }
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
