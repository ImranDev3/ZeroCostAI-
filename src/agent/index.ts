/**
 * ZeroCostAI - Agent
 *
 * Manages conversation history and an iterative tool-call loop. The agent
 * keeps calling the provider until either:
 *   - the model returns a final text response with no tool_calls, or
 *   - maxIterations is reached.
 */

import chalk from 'chalk';

import type { Message, Provider, Tool } from '../providers/types.js';
import { executeTool } from '../tools/index.js';
import { SYSTEM_PROMPT } from './system-prompt.js';

export class Agent {
  private provider: Provider;
  private model: string;
  private tools: Tool[];
  private history: Message[];
  private baseSystemPrompt: string;
  public maxIterations: number;

  constructor(provider: Provider, model: string, tools: Tool[]) {
    this.provider = provider;
    this.model = model;
    this.tools = tools;
    this.baseSystemPrompt = SYSTEM_PROMPT;
    this.history = [{ role: 'system', content: this.baseSystemPrompt }];
    this.maxIterations = 15;
  }

  /**
   * Replace the conversation history (e.g. for /clear). Keeps the
   * current base system prompt (which may have been augmented by
   * `/init` with project context).
   */
  reset(): void {
    this.history = [{ role: 'system', content: this.baseSystemPrompt }];
  }

  /** Read-only access to the history. */
  getHistory(): Message[] {
    return this.history;
  }

  /** The number of user/assistant/tool messages (excludes the system prompt). */
  getMessageCount(): number {
    return Math.max(0, this.history.length - 1);
  }

  /** Update the model used for subsequent turns. */
  setModel(model: string): void {
    this.model = model;
  }

  /** Update the provider used for subsequent turns. */
  setProvider(provider: Provider, model: string): void {
    this.provider = provider;
    this.model = model;
  }

  /**
   * Replace the system prompt used for subsequent turns. Used by
   * `/init` to inject project context, and by `/clear` to revert to
   * the default. The first history message is updated in place so the
   * next turn sees the new prompt.
   */
  setSystemPrompt(prompt: string): void {
    this.baseSystemPrompt = prompt;
    if (this.history.length > 0 && this.history[0].role === 'system') {
      this.history[0] = { role: 'system', content: prompt };
    } else {
      this.history.unshift({ role: 'system', content: prompt });
    }
  }

  /** Read the current base system prompt. */
  getSystemPrompt(): string {
    return this.baseSystemPrompt;
  }

  /**
   * Run a single user turn through the tool-call loop. Returns the final
   * assistant text content. The conversation history is updated in place.
   */
  async run(userMessage: string): Promise<string> {
    this.history.push({ role: 'user', content: userMessage });

    for (let iteration = 0; iteration < this.maxIterations; iteration++) {
      const response = await this.provider.chat(
        this.history,
        this.tools,
        this.model
      );

      const toolCalls = response.tool_calls ?? [];

      // No tool calls -> this is the final answer.
      if (toolCalls.length === 0) {
        this.history.push({
          role: 'assistant',
          content: response.content ?? '',
        });
        return response.content ?? '';
      }

      // Tool calls: record the assistant message with its tool_calls,
      // execute each tool, and feed the results back as tool messages.
      this.history.push({
        role: 'assistant',
        content: response.content ?? '',
        tool_calls: toolCalls,
      });

      for (const tc of toolCalls) {
        let parsedArgs: Record<string, any> = {};
        try {
          parsedArgs = tc.function.arguments
            ? JSON.parse(tc.function.arguments)
            : {};
        } catch {
          parsedArgs = { _raw: tc.function.arguments };
        }

        const argsPreview = JSON.stringify(parsedArgs).slice(0, 100);
        console.log(chalk.dim.yellow(`  ⚡ ${tc.function.name}(${argsPreview})`));

        const result = await executeTool(tc.function.name, parsedArgs);

        this.history.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: result,
        });
      }
      // Loop continues: the next chat() call will see the tool results
      // and either call more tools or produce a final answer.
    }

    return 'Maximum iterations reached. Please continue with a new message.';
  }
}

export { SYSTEM_PROMPT } from './system-prompt.js';
