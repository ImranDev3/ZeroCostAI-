/**
 * ZeroCostAI - Google Gemini Provider
 *
 * Implements the Google Generative AI API directly using fetch.
 * Maps our internal message/tool format to Gemini's contents + parts.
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

export class GeminiProvider extends Provider {
  constructor(config: ProviderConfig, apiKey: string) {
    super(config, apiKey);
  }

  listModels(): ModelConfig[] {
    return this.config.models;
  }

  /**
   * Send a chat request to Gemini's generateContent endpoint.
   * Maps messages -> contents, system -> systemInstruction,
   * tool_calls -> functionCall parts, tool results -> functionResponse parts.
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

    // Extract system instruction
    let systemText = '';
    const nonSystem: Message[] = [];
    for (const m of messages) {
      if (m.role === 'system') {
        if (m.content) systemText += (systemText ? '\n\n' : '') + m.content;
      } else {
        nonSystem.push(m);
      }
    }

    // Convert messages to Gemini "contents"
    // Gemini requires strict user/model alternation. Merge consecutive
    // messages of the same role into a single content with multiple parts.
    const contents: any[] = [];
    for (const m of nonSystem) {
      let role: 'user' | 'model';
      const parts: any[] = [];

      if (m.role === 'assistant') {
        role = 'model';
        if (m.content) parts.push({ text: m.content });
        if (m.tool_calls) {
          for (const tc of m.tool_calls) {
            let args: any = {};
            try {
              args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
            } catch {
              args = { _raw: tc.function.arguments };
            }
            parts.push({ functionCall: { name: tc.function.name, args } });
          }
        }
      } else if (m.role === 'tool') {
        // Tool results must be sent as user-role messages with functionResponse parts
        role = 'user';
        let responsePayload: any = {};
        try {
          responsePayload = m.content ? JSON.parse(m.content) : { result: m.content };
        } catch {
          responsePayload = { result: m.content ?? '' };
        }
        parts.push({
          functionResponse: {
            name: this._toolNameFromCallId(messages, m.tool_call_id) ?? 'tool',
            response: responsePayload,
          },
        });
      } else {
        // user
        role = 'user';
        if (m.content) parts.push({ text: m.content });
      }

      const last = contents[contents.length - 1];
      if (last && last.role === role) {
        last.parts.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }

    // Ensure the conversation starts with a user turn
    while (contents.length > 0 && contents[0].role !== 'user') {
      contents.shift();
    }

    const body: Record<string, any> = {
      contents,
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 4096,
      },
    };

    if (systemText) {
      body.systemInstruction = { parts: [{ text: systemText }] };
    }

    if (tools && tools.length > 0 && this.supportsToolCalling(targetModel)) {
      body.tools = [
        {
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }

    const url = `${this.config.baseUrl.replace(/\/$/, '')}/models/${targetModel}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };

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
    const candidate = data?.candidates?.[0];
    const parts: any[] = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];

    let text = '';
    const toolCalls: ToolCall[] = [];

    parts.forEach((part: any, idx: number) => {
      if (typeof part.text === 'string') {
        text += part.text;
      } else if (part.functionCall) {
        toolCalls.push({
          id: `call_${Date.now()}_${idx}`,
          type: 'function',
          function: {
            name: part.functionCall.name ?? '',
            arguments: JSON.stringify(part.functionCall.args ?? {}),
          },
        });
      }
    });

    return {
      content: text,
      tool_calls: toolCalls,
      model: targetModel,
    };
  }

  /**
   * Look up the original tool name from the conversation so we can label
   * functionResponse parts correctly. Gemini requires the function name
   * in the response payload.
   */
  private _toolNameFromCallId(messages: Message[], callId: string | undefined): string | undefined {
    if (!callId) return undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role === 'assistant' && m.tool_calls) {
        const tc = m.tool_calls.find((c) => c.id === callId);
        if (tc) return tc.function.name;
      }
    }
    return undefined;
  }
}
