/**
 * ZeroCostAI - OpenAI-Compatible Provider
 *
 * Works for: openai, groq, mistral, together, openrouter, ollama, cohere
 * Uses the OpenAI Chat Completions API spec with native fetch (no SDK).
 */

import {
  Provider,
  type ChatResponse,
  type Message,
  type ModelConfig,
  type ProviderConfig,
  type Tool,
  type ToolCall,
} from './types.js';

export class OpenAIProvider extends Provider {
  constructor(config: ProviderConfig, apiKey: string) {
    super(config, apiKey);
  }

  listModels(): ModelConfig[] {
    return this.config.models;
  }

  /**
   * Make a chat completion request to the OpenAI-compatible endpoint.
   * Strips out messages with empty content (Gemini-style responses etc.),
   * extracts system messages, and converts tools to OpenAI tool format.
   */
  async chat(
    messages: Message[],
    tools?: Tool[],
    model?: string
  ): Promise<ChatResponse> {
    const targetModel = model ?? this.config.models[0]?.id;
    if (!targetModel) {
      throw new Error(`No model specified and none configured for provider ${this.config.id}`);
    }

    // Extract system messages - OpenAI supports them in the messages array
    // but the spec says to put system first. We keep them inline for compatibility.
    const preparedMessages = messages
      .filter((m) => m.content !== undefined && m.content !== null)
      .map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
        ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
        ...(m.name ? { name: m.name } : {}),
      }));

    const body: Record<string, any> = {
      model: targetModel,
      messages: preparedMessages,
      stream: false,
    };

    // Only add tools if the model supports them AND tools were provided
    if (tools && tools.length > 0 && this.supportsToolCalling(targetModel)) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      body.tool_choice = 'auto';
    }

    // Build headers - skip Authorization for providers that don't need a key (Ollama)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    const url = `${this.config.baseUrl.replace(/\/$/, '')}/chat/completions`;

    // fetchWithTimeout already wraps the error with a useful message
    // including timeouts and network failures.
    const response = await this.fetchWithTimeout(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      let errText = '';
      try {
        const errJson = (await response.json()) as any;
        errText = errJson?.error?.message ?? JSON.stringify(errJson);
      } catch {
        errText = await response.text().catch(() => '');
      }
      throw new Error(
        `${this.config.name} API error (${response.status} ${response.statusText}): ${errText}`
      );
    }

    const data = (await response.json()) as any;
    const choice = data?.choices?.[0];
    const message = choice?.message ?? {};

    const content: string = message.content ?? '';
    const rawToolCalls: any[] = Array.isArray(message.tool_calls) ? message.tool_calls : [];

    const toolCalls: ToolCall[] = rawToolCalls
      .filter((tc) => tc && (tc.id || tc.function?.name))
      .map((tc, idx: number) => ({
        id: tc.id ?? `call_${Date.now()}_${idx}`,
        type: 'function' as const,
        function: {
          name: tc.function?.name ?? '',
          arguments:
            typeof tc.function?.arguments === 'string'
              ? tc.function.arguments
              : JSON.stringify(tc.function?.arguments ?? {}),
        },
      }));

    return {
      content,
      tool_calls: toolCalls,
      model: data?.model ?? targetModel,
    };
  }
}
