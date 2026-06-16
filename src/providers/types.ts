/**
 * ZeroCostAI - Provider Type Definitions
 * Core types/interfaces shared by all provider implementations.
 */

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface Message {
  role: MessageRole;
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export interface ToolResult {
  tool_call_id: string;
  content: string;
}

export interface ModelConfig {
  id: string;
  name: string;
  supportsTools: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  models: ModelConfig[];
  requiresApiKey: boolean;
}

export interface ChatResponse {
  content: string;
  tool_calls: ToolCall[];
  model: string;
}

/**
 * Abstract base class for all AI providers.
 * Subclasses must implement chat() and listModels().
 */
export abstract class Provider {
  protected config: ProviderConfig;
  protected apiKey: string;

  constructor(config: ProviderConfig, apiKey: string) {
    this.config = config;
    this.apiKey = apiKey;
  }

  /**
   * Send a chat completion request to the provider.
   * @param messages Conversation history
   * @param tools Optional list of tools the model can call
   * @param model Optional model id (defaults to first configured model)
   */
  abstract chat(
    messages: Message[],
    tools?: Tool[],
    model?: string
  ): Promise<ChatResponse>;

  /**
   * Return the configured models for this provider.
   */
  abstract listModels(): ModelConfig[];

  /**
   * Check whether the given (or default) model supports tool calling.
   */
  supportsToolCalling(model?: string): boolean {
    const targetId = model ?? this.config.models[0]?.id;
    const target = this.config.models.find((m) => m.id === targetId);
    return target?.supportsTools ?? false;
  }

  /** The provider id (e.g. "openai") */
  get id(): string {
    return this.config.id;
  }

  /** Human-friendly provider name */
  get name(): string {
    return this.config.name;
  }

  /**
   * Default HTTP timeout in milliseconds. Can be overridden by setting
   * the `ZCAI_HTTP_TIMEOUT_MS` environment variable.
   */
  protected get httpTimeoutMs(): number {
    const raw = process.env.ZCAI_HTTP_TIMEOUT_MS;
    const n = raw ? Number.parseInt(raw, 10) : NaN;
    return Number.isFinite(n) && n > 0 ? n : 60_000;
  }

  /**
   * Wrap `fetch` with an AbortController so a network call can never
   * hang forever. On timeout, throws an Error with a clear message.
   */
  protected async fetchWithTimeout(
    url: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.httpTimeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        throw new Error(
          `Request to ${this.config.name} timed out after ${this.httpTimeoutMs}ms (${url})`
        );
      }
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Network error contacting ${this.config.name}: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }
}
