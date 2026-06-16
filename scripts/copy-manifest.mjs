#!/usr/bin/env node
/**
 * copy-manifest.mjs
 *
 * Copies the provider manifest.json from src/ to dist/ after the
 * TypeScript compiler has finished, so the CLI can read it at runtime.
 */

import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const root = resolve(__dirname, '..');
const src = join(root, 'src', 'providers', 'manifest.json');
const dest = join(root, 'dist', 'providers', 'manifest.json');

if (!existsSync(src)) {
  console.error(`[copy-manifest] Source manifest not found: ${src}`);
  process.exit(1);
}

mkdirSync(dirname(dest), { recursive: true });
copyFileSync(src, dest);
console.log(`[copy-manifest] Copied manifest: ${src} -> ${dest}`);
