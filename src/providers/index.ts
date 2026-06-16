/**
 * ZeroCostAI - Provider Factory
 *
 * Loads the manifest.json config and returns a properly-typed Provider
 * instance for the requested provider id.
 *
 * The manifest is read from disk at runtime. The `prepublishOnly` /
 * `build` scripts in package.json copy src/providers/manifest.json to
 * dist/providers/manifest.json so the file is always available at
 * runtime.
 */

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

import { OpenAIProvider } from './openai-provider.js';
import { AnthropicProvider } from './anthropic-provider.js';
import { GeminiProvider } from './gemini-provider.js';
import type { Provider, ProviderConfig } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Map of provider id -> env var name that holds the API key.
 * Providers that don't require keys (e.g. local Ollama) are not listed.
 */
const API_KEY_ENV: Record<string, string> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  gemini: 'GEMINI_API_KEY',
  groq: 'GROQ_API_KEY',
  mistral: 'MISTRAL_API_KEY',
  cohere: 'COHERE_API_KEY',
  together: 'TOGETHER_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

/**
 * Resolve the path to the manifest.json. Looks in dist/providers/ first
 * (production), then src/providers/ (dev with tsx), then in the
 * package's `files/` directory (when installed as a dep).
 */
function resolveManifestPath(): string {
  const candidates = [
    join(__dirname, 'manifest.json'),                    // dist/providers/manifest.json
    resolve(__dirname, '..', '..', 'src', 'providers', 'manifest.json'), // dev with tsx
    resolve(__dirname, '..', '..', 'files', 'providers', 'manifest.json'),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return candidates[0]!;
}

/**
 * Load the manifest.json file that lists every supported provider.
 */
export function loadManifest(): ProviderConfig[] {
  const manifestPath = resolveManifestPath();
  let raw: string;
  try {
    raw = readFileSync(manifestPath, 'utf-8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not load provider manifest at ${manifestPath}: ${msg}`);
  }
  try {
    return JSON.parse(raw) as ProviderConfig[];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in provider manifest: ${msg}`);
  }
}

/**
 * Construct a Provider instance for the given config.
 * Provider-specific subclasses handle the protocol differences; the
 * OpenAI-compatible subclass covers the majority of providers.
 */
export function createProvider(config: ProviderConfig, apiKey: string): Provider {
  switch (config.id) {
    case 'openai':
      return new OpenAIProvider(config, apiKey);
    case 'anthropic':
      return new AnthropicProvider(config, apiKey);
    case 'gemini':
      return new GeminiProvider(config, apiKey);
    // All other configured providers speak the OpenAI Chat Completions spec.
    case 'groq':
    case 'mistral':
    case 'cohere':
    case 'together':
    case 'openrouter':
    case 'ollama':
    default:
      return new OpenAIProvider(config, apiKey);
  }
}

/**
 * Find a provider config by id and return a ready-to-use Provider.
 * Returns null if the id is not in the manifest.
 */
export function getProvider(id: string, apiKey: string): Provider | null {
  const manifest = loadManifest();
  const config = manifest.find((p) => p.id === id);
  if (!config) return null;
  return createProvider(config, apiKey);
}

/**
 * Resolve the API key for a provider id from environment variables.
 * Returns an empty string for providers that don't require a key.
 */
export function getApiKeyForProvider(id: string): string {
  const envName = API_KEY_ENV[id];
  if (!envName) {
    // No env mapping -> either local-only provider (Ollama) or unknown id
    return '';
  }
  return process.env[envName]?.trim() ?? '';
}

/**
 * Get the env-var name that holds a provider's API key (for help output).
 */
export function getApiKeyEnvName(id: string): string | null {
  return API_KEY_ENV[id] ?? null;
}

export { OpenAIProvider, AnthropicProvider, GeminiProvider };
export * from './types.js';
