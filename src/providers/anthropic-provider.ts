/**
 * ZeroCostAI - Anthropic Claude Provider
 *
 * Implements the Anthropic Messages API directly using fetch.
 * Handles system message extraction, tool_use/tool_result conversion.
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

export class AnthropicProvider extends Provider {
  constructor(config: ProviderConfig, apiKey: string) {
    super(config, apiKey);
  }

  listModels(): ModelConfig[] {
    return this.config.models;
  }

  /**
   * Send a chat request to Anthropic's /v1/messages endpoint.
   * Anthropic requires:
   *  - system messages extracted to a top-level "system" field
   *  - alternating user/assistant messages
   *  - tool_use blocks in assistant messages, tool_result blocks in user messages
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

    // Extract system message(s)
    const systemContents: string[] = [];
    const nonSystem: Message[] = [];
    for (const m of messages) {
      if (m.role === 'system') {
        if (m.content) systemContents.push(m.content);
      } else {
        nonSystem.push(m);
      }
    }
    const systemContent = systemContents.join('\n\n').trim();

    // Convert messages to Anthropic format. Anthropic requires alternating
    // user/assistant messages, and tool results come back as user-role
    // messages containing tool_result blocks.
    const anthropicMessages: any[] = [];

    for (const m of nonSystem) {
      if (m.role === 'tool') {
        // tool result -> user message with tool_result block
        anthropicMessages.push({
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: m.tool_call_id,
              content: m.content ?? '',
            },
          ],
        });
        continue;
      }

      if (m.role === 'assistant') {
        // If the assistant emitted tool_calls, build a content array with text + tool_use blocks
        if (m.tool_calls && m.tool_calls.length > 0) {
          const blocks: any[] = [];
          if (m.content) blocks.push({ type: 'text', text: m.content });
          for (const tc of m.tool_calls) {
            let input: any = {};
            try {
              input = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
            } catch {
              input = { _raw: tc.function.arguments };
            }
            blocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.function.name,
              input,
            });
          }
          anthropicMessages.push({ role: 'assistant', content: blocks });
        } else {
          anthropicMessages.push({ role: 'assistant', content: m.content ?? '' });
        }
        continue;
      }

      // user message
      anthropicMessages.push({ role: 'user', content: m.content ?? '' });
    }

    // Ensure the message list starts with a user turn (Anthropic requirement)
    while (anthropicMessages.length > 0 && anthropicMessages[0].role !== 'user') {
      anthropicMessages.shift();
    }

    // Merge consecutive same-role messages (Anthropic requires alternation)
    const merged: any[] = [];
    for (const msg of anthropicMessages) {
      const last = merged[merged.length - 1];
      if (last && last.role === msg.role) {
        // Merge content arrays if both are arrays, otherwise concatenate text
        if (Array.isArray(last.content) && Array.isArray(msg.content)) {
          last.content = [...last.content, ...msg.content];
        } else if (Array.isArray(last.content)) {
          last.content = [...last.content, { type: 'text', text: String(msg.content) }];
        } else if (Array.isArray(msg.content)) {
          last.content = [{ type: 'text', text: String(last.content) }, ...msg.content];
        } else {
          last.content = `${last.content ?? ''}${msg.content ?? ''}`;
        }
      } else {
        merged.push({ ...msg });
      }
    }

    const body: Record<string, any> = {
      model: targetModel,
      max_tokens: 4096,
      messages: merged,
    };
    if (systemContent) body.system = systemContent;

    if (tools && tools.length > 0 && this.supportsToolCalling(targetModel)) {
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
    }

    const url = `${this.config.baseUrl.replace(/\/$/, '')}/messages`;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-api-key': this.apiKey,
      'anthropic-version': '2023-06-01',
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
    const contentBlocks: any[] = Array.isArray(data?.content) ? data.content : [];

    let text = '';
    const toolCalls: ToolCall[] = [];

    contentBlocks.forEach((block: any, idx: number) => {
      if (block.type === 'text') {
        text += block.text ?? '';
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id ?? `toolu_${Date.now()}_${idx}`,
          type: 'function',
          function: {
            name: block.name ?? '',
            arguments: JSON.stringify(block.input ?? {}),
          },
        });
      }
    });

    return {
      content: text,
      tool_calls: toolCalls,
      model: data?.model ?? targetModel,
    };
  }
}
