/**
 * ZeroCostAI - CLI
 *
 * Implements the user-facing command-line interface:
 *   - default (no subcommand): interactive REPL
 *   - chat <prompt>: single-shot prompt
 *   - providers: list configured providers
 *   - models [--provider <id>]: list models
 *   - set-key <provider-id> <api-key>: persist a key to .env
 *   - --provider / --model global options to override defaults
 *
 * REPL slash commands (type `/help` for the list):
 *   /init, /tools, /status, /clear, /history, /model, /provider, /help, /exit
 */

import { config as loadDotenv } from 'dotenv';
import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

import {
  loadManifest,
  getApiKeyForProvider,
  getApiKeyEnvName,
  getProvider,
} from '../providers/index.js';
import type { Provider, ProviderConfig } from '../providers/types.js';
import { Agent } from '../agent/index.js';
import { SYSTEM_PROMPT } from '../agent/system-prompt.js';
import { toolsList } from '../tools/index.js';
import { buildProjectContext } from './init.js';

// Load .env from the current working directory, not the install dir.
loadDotenv({ path: resolvePath(process.cwd(), '.env') });

const BANNER = `
${chalk.bold.cyan('🧠 ZeroCostAI')} ${chalk.dim('v1.1.0')} ${chalk.green('· Free AI Coding Assistant')}
${chalk.dim('Powered by free AI APIs from a manifest. No backend required.')}
`;

const HELP_TEXT = `${chalk.bold('Slash commands:')}
  ${chalk.cyan('/help')}            Show this help
  ${chalk.cyan('/init')}            Scan the current project and inject context into the prompt
  ${chalk.cyan('/tools')}           List available tools
  ${chalk.cyan('/status')}          Show current provider, model, and history stats
  ${chalk.cyan('/provider [id] [model]')}
                     Show or switch the active provider / model
  ${chalk.cyan('/model <id>')}      Switch model on the current provider
  ${chalk.cyan('/clear')}           Clear conversation history (keeps /init context)
  ${chalk.cyan('/reset')}           Clear history AND revert the system prompt
  ${chalk.cyan('/history')}         Show message count in the history
  ${chalk.cyan('/exit')}            Exit the REPL
`;

interface GlobalOptions {
  provider?: string;
  model?: string;
}

/**
 * Resolve a (provider, model) pair from CLI options, falling back to env,
 * then to the first configured provider/model in the manifest.
 */
function resolveProviderAndModel(
  options: GlobalOptions
): { providerId: string; modelId: string; config: ProviderConfig } {
  const manifest = loadManifest();
  if (manifest.length === 0) {
    throw new Error('No providers configured. The manifest is empty.');
  }

  const providerId =
    options.provider ?? process.env.ZCAI_DEFAULT_PROVIDER ?? manifest[0].id;
  const config = manifest.find((p) => p.id === providerId);
  if (!config) {
    throw new Error(
      `Unknown provider "${providerId}". Run \`zerocostai providers\` to see valid ids.`
    );
  }
  if (config.models.length === 0) {
    throw new Error(`Provider "${providerId}" has no models configured.`);
  }

  const modelId =
    options.model ??
    process.env.ZCAI_DEFAULT_MODEL ??
    config.models[0].id;
  if (!config.models.some((m) => m.id === modelId)) {
    throw new Error(
      `Unknown model "${modelId}" for provider "${providerId}". Run \`zerocostai models --provider ${providerId}\`.`
    );
  }

  return { providerId, modelId, config };
}

/**
 * Build a (Provider, model) ready to use, validating the API key.
 */
function buildProvider(
  providerId: string,
  modelId: string
): { provider: Provider; config: ProviderConfig } {
  const manifest = loadManifest();
  const config = manifest.find((p) => p.id === providerId);
  if (!config) {
    throw new Error(`Unknown provider "${providerId}".`);
  }

  const apiKey = getApiKeyForProvider(providerId);
  if (config.requiresApiKey && !apiKey) {
    const envName = getApiKeyEnvName(providerId);
    throw new Error(
      `No API key for ${config.name}. Set ${envName ?? 'the key env var'} in your .env ` +
        `or run: zerocostai set-key ${providerId} <key>`
    );
  }

  const provider = getProvider(providerId, apiKey);
  if (!provider) {
    throw new Error(`Failed to construct provider "${providerId}".`);
  }
  return { provider, config };
}

/**
 * Print a banner indicating the active provider and model.
 */
function printStartupBanner(providerId: string, modelId: string): void {
  const cfg = loadManifest().find((p) => p.id === providerId);
  const providerName = cfg?.name ?? providerId;
  console.log(BANNER);
  console.log(
    chalk.dim(`  Provider: ${chalk.cyan(providerName)} · Model: ${chalk.cyan(modelId)}`)
  );
  console.log(
    chalk.dim('  Type /help for commands, /exit to quit.\n')
  );
}

/* ------------------------------------------------------------------ */
/* Subcommands                                                        */
/* ------------------------------------------------------------------ */

function registerChat(program: Command): void {
  program
    .command('chat')
    .description('Run a single prompt and print the response, then exit')
    .argument('<prompt...>', 'The prompt to send to the model')
    .option('-p, --provider <id>', 'Override the default provider')
    .option('-m, --model <id>', 'Override the default model')
    .action(async (promptParts: string[], opts: GlobalOptions) => {
      const prompt = promptParts.join(' ');
      const { providerId, modelId } = resolveProviderAndModel({
        provider: opts.provider ?? program.opts().provider,
        model: opts.model ?? program.opts().model,
      });
      const { provider } = buildProvider(providerId, modelId);
      const agent = new Agent(provider, modelId, toolsList);
      const spinner = ora({ text: 'Thinking...', color: 'cyan' }).start();
      try {
        // Suppress the per-tool console.log so the spinner stays clean.
        const originalLog = console.log;
        console.log = () => {};
        const answer = await agent.run(prompt);
        console.log = originalLog;
        spinner.stop();
        console.log('\n' + chalk.bold.green('ZeroCostAI> ') + answer + '\n');
      } catch (err) {
        spinner.stop();
        throw err;
      }
    });
}

function registerProviders(program: Command): void {
  program
    .command('providers')
    .description('List all providers available in the manifest')
    .action(() => {
      const manifest = loadManifest();
      console.log(chalk.bold('\nConfigured providers\n'));
      const rows: string[][] = manifest.map((p) => {
        const key = getApiKeyEnvName(p.id);
        const isSet = key ? Boolean(process.env[key]) : true;
        return [
          p.id,
          p.name,
          String(p.models.length),
          p.requiresApiKey ? (isSet ? chalk.green('yes') : chalk.red('missing')) : chalk.dim('not needed'),
        ];
      });
      console.log(
        [
          chalk.bold('ID'.padEnd(14)),
          chalk.bold('Name'.padEnd(22)),
          chalk.bold('Models'.padEnd(8)),
          chalk.bold('API Key'),
        ].join('  ')
      );
      for (const r of rows) {
        console.log([r[0].padEnd(14), r[1].padEnd(22), r[2].padEnd(8), r[3]].join('  '));
      }
      console.log();
    });
}

function registerModels(program: Command): void {
  program
    .command('models')
    .description('List models for one or all providers')
    .option('-p, --provider <id>', 'Show only this provider')
    .action((opts: { provider?: string }) => {
      const manifest = loadManifest();
      const providers = opts.provider
        ? manifest.filter((p) => p.id === opts.provider)
        : manifest;
      if (providers.length === 0) {
        console.log(chalk.red(`No provider matched "${opts.provider}".`));
        return;
      }
      console.log(chalk.bold('\nAvailable models\n'));
      for (const p of providers) {
        console.log(chalk.cyan(`  ${p.name} ${chalk.dim(`(${p.id})`)}`));
        for (const m of p.models) {
          const toolBadge = m.supportsTools
            ? chalk.green('tools')
            : chalk.dim('no-tools');
          console.log(
            `    ${m.id.padEnd(34)} ${chalk.dim(m.name.padEnd(20))} ${toolBadge}`
          );
        }
        console.log();
      }
    });
}

function registerSetKey(program: Command): void {
  program
    .command('set-key')
    .description('Save an API key to the local .env file')
    .argument('<provider-id>', 'Provider id (e.g. openai, gemini)')
    .argument('<api-key>', 'API key value')
    .action((providerId: string, apiKey: string) => {
      const envName = getApiKeyEnvName(providerId);
      if (!envName) {
        console.log(
          chalk.red(
            `Provider "${providerId}" does not require an API key, or is not recognised.`
          )
        );
        return;
      }
      const envPath = resolvePath(process.cwd(), '.env');
      let content = existsSync(envPath)
        ? readFileSync(envPath, 'utf-8')
        : '';

      const line = `${envName}=${apiKey}`;
      const re = new RegExp(`^${envName}=.*$`, 'm');
      if (re.test(content)) {
        content = content.replace(re, line);
      } else {
        content = (content.endsWith('\n') || content === '' ? content : content + '\n') + line + '\n';
      }
      writeFileSync(envPath, content, 'utf-8');
      console.log(chalk.green(`✔ Saved ${envName} to ${envPath}`));
    });
}

/* ------------------------------------------------------------------ */
/* Interactive REPL                                                    */
/* ------------------------------------------------------------------ */

interface ReplState {
  providerId: string;
  modelId: string;
  provider: Provider;
  agent: Agent;
}

function printStatus(state: ReplState): void {
  const cfg = loadManifest().find((p) => p.id === state.providerId);
  const providerName = cfg?.name ?? state.providerId;
  const model = cfg?.models.find((m) => m.id === state.modelId);
  console.log(
    chalk.dim('  Provider: ') +
      chalk.cyan(providerName) +
      chalk.dim('  ·  Model: ') +
      chalk.cyan(state.modelId) +
      (model?.supportsTools ? chalk.green('  ·  tools ✓') : chalk.dim('  ·  no tools'))
  );
  console.log(
    chalk.dim(`  History: ${state.agent.getMessageCount()} message(s) · System prompt: ${state.agent.getSystemPrompt().length} chars`)
  );
  console.log(
    chalk.dim(`  Working dir: ${process.cwd()}`)
  );
}

function printTools(): void {
  console.log(chalk.bold('\nAvailable tools\n'));
  for (const t of toolsList) {
    console.log(`  ${chalk.cyan(t.name.padEnd(18))} ${chalk.dim(t.description)}`);
  }
  console.log();
}

async function runRepl(options: GlobalOptions): Promise<void> {
  const { providerId, modelId } = resolveProviderAndModel(options);
  const { provider } = buildProvider(providerId, modelId);
  const agent = new Agent(provider, modelId, toolsList);

  const state: ReplState = { providerId, modelId, provider, agent };

  printStartupBanner(providerId, modelId);
  printStatus(state);

  const rl = createInterface({ input, output, prompt: chalk.cyan('❯ ') });
  rl.prompt();

  let isProcessing = false;

  rl.on('line', async (raw) => {
    if (isProcessing) return; // Drop input while a turn is in flight
    const line = raw.trim();
    if (!line) {
      rl.prompt();
      return;
    }

    // Slash commands
    if (line.startsWith('/')) {
      const parts = line.split(/\s+/);
      const cmd = parts[0];
      const args = parts.slice(1);
      switch (cmd) {
        case '/exit':
        case '/quit': {
          console.log(chalk.dim('Goodbye! 👋'));
          rl.close();
          return;
        }
        case '/help': {
          console.log(HELP_TEXT);
          break;
        }
        case '/tools': {
          printTools();
          break;
        }
        case '/status': {
          printStatus(state);
          break;
        }
        case '/provider': {
          if (args.length === 0) {
            console.log(
              chalk.dim(`Provider: ${chalk.cyan(state.providerId)} · Model: ${chalk.cyan(state.modelId)}`)
            );
            console.log(
              chalk.dim('Usage: /provider <id> [model-id]  (e.g. /provider gemini gemini-1.5-flash)')
            );
            break;
          }
          try {
            const newProviderId = args[0];
            const newModelId = args[1]; // may be undefined -> use default
            const cfg = loadManifest().find((p) => p.id === newProviderId);
            if (!cfg) {
              console.log(chalk.red(`Unknown provider "${newProviderId}". Try /tools to list provider ids via the manifest.`));
              break;
            }
            const modelToUse = newModelId ?? cfg.models[0]?.id;
            if (!modelToUse) {
              console.log(chalk.red(`Provider "${newProviderId}" has no models.`));
              break;
            }
            if (!cfg.models.some((m) => m.id === modelToUse)) {
              console.log(
                chalk.red(
                  `Unknown model "${modelToUse}" for provider "${newProviderId}". Available: ${cfg.models.map((m) => m.id).join(', ')}`
                )
              );
              break;
            }
            const built = buildProvider(newProviderId, modelToUse);
            state.providerId = newProviderId;
            state.modelId = modelToUse;
            state.provider = built.provider;
            state.agent.setProvider(built.provider, modelToUse);
            console.log(
              chalk.green(`✔ Switched to ${chalk.cyan(cfg.name)} · ${chalk.cyan(modelToUse)}`)
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.log(chalk.red('✘ ') + msg);
          }
          break;
        }
        case '/model': {
          if (args.length === 0) {
            console.log(chalk.dim(`Current model: ${chalk.cyan(state.modelId)}`));
            console.log(chalk.dim('Usage: /model <model-id>'));
            break;
          }
          try {
            const cfg = loadManifest().find((p) => p.id === state.providerId);
            if (!cfg) {
              console.log(chalk.red('Current provider not in manifest.'));
              break;
            }
            if (!cfg.models.some((m) => m.id === args[0])) {
              console.log(
                chalk.red(
                  `Unknown model "${args[0]}" for ${cfg.name}. Available: ${cfg.models.map((m) => m.id).join(', ')}`
                )
              );
              break;
            }
            state.modelId = args[0];
            state.agent.setModel(args[0]);
            console.log(chalk.green(`✔ Model switched to ${chalk.cyan(args[0])}`));
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            console.log(chalk.red('✘ ') + msg);
          }
          break;
        }
        case '/init': {
          const spinner = ora({ text: 'Scanning project...', color: 'cyan' }).start();
          try {
            const ctx = buildProjectContext(process.cwd());
            const base = agent.getSystemPrompt();
            const merged = base.includes('## Project context')
              ? // Replace a previously injected context
                base.replace(/## Project context[\s\S]*$/, '').trimEnd() + '\n\n' + ctx
              : base + '\n\n' + ctx;
            agent.setSystemPrompt(merged);
            spinner.stop();
            console.log(chalk.green(`✔ Injected project context (${ctx.length} chars).`));
            console.log(
              chalk.dim('  The model now has a summary of this project. Ask away!')
            );
          } catch (err) {
            spinner.stop();
            const msg = err instanceof Error ? err.message : String(err);
            console.log(chalk.red('✘ /init failed: ') + msg);
          }
          break;
        }
        case '/clear': {
          agent.reset();
          console.log(chalk.green('✔ Conversation history cleared (system prompt kept).'));
          break;
        }
        case '/reset': {
          agent.setSystemPrompt(SYSTEM_PROMPT);
          agent.reset();
          console.log(chalk.green('✔ History cleared and system prompt reverted to default.'));
          break;
        }
        case '/history': {
          console.log(
            chalk.dim(`History has ${state.agent.getMessageCount()} message(s) (excluding the system prompt).`)
          );
          break;
        }
        default: {
          console.log(chalk.red(`Unknown command: ${cmd}. Type /help.`));
        }
      }
      rl.prompt();
      return;
    }

    isProcessing = true;
    const spinner = ora({ text: 'Thinking...', color: 'cyan' }).start();
    try {
      // Suppress the per-tool console.log so the spinner stays clean.
      const originalLog = console.log;
      console.log = () => {};
      const answer = await agent.run(line);
      console.log = originalLog;
      spinner.stop();
      console.log('\n' + chalk.bold.green('ZeroCostAI> ') + answer + '\n');
    } catch (err) {
      spinner.stop();
      const msg = err instanceof Error ? err.message : String(err);
      console.log(chalk.red('✘ Error: ') + msg);
    } finally {
      isProcessing = false;
      rl.prompt();
    }
  });

  rl.on('close', () => {
    process.exit(0);
  });

  // Handle Ctrl+C: if we're mid-turn, just abort; otherwise exit.
  process.on('SIGINT', () => {
    if (isProcessing) {
      console.log(chalk.dim('\n(turn interrupted - press Ctrl+C again to exit)'));
      isProcessing = false;
      rl.prompt();
    } else {
      console.log(chalk.dim('\nGoodbye! 👋'));
      rl.close();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Program entry                                                       */
/* ------------------------------------------------------------------ */

export async function main(argv: string[]): Promise<void> {
  const program = new Command();
  program
    .name('zerocostai')
    .description('ZeroCostAI - Free AI-powered coding assistant')
    .version('1.1.0')
    .option('-p, --provider <id>', 'Default provider to use (overrides ZCAI_DEFAULT_PROVIDER)')
    .option('-m, --model <id>', 'Default model to use (overrides ZCAI_DEFAULT_MODEL)');

  registerChat(program);
  registerProviders(program);
  registerModels(program);
  registerSetKey(program);

  // If no subcommand is given, drop into the interactive REPL.
  const args = argv.slice(2);
  const hasKnownSubcommand = args.some(
    (a) => ['chat', 'providers', 'models', 'set-key', '--help', '-h', '--version', '-V'].includes(a)
  );

  if (!hasKnownSubcommand) {
    try {
      await program.parseAsync(['node', 'zerocostai', ...args]);
      const opts = program.opts<GlobalOptions>();
      await runRepl(opts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(chalk.red('✘ ') + msg);
      process.exit(1);
    }
    return;
  }

  try {
    await program.parseAsync(['node', 'zerocostai', ...args]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(chalk.red('✘ ') + msg);
    process.exit(1);
  }
}
