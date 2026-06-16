#!/usr/bin/env node
/**
 * Smoke-test runner for the ZeroCostAI CLI. Runs each subcommand and
 * prints the result so we can quickly verify the build.
 */
import { spawnSync } from 'node:child_process';

const cmds = [
  ['version',      ['--version']],
  ['providers',    ['providers']],
  ['models-gemini', ['models', '--provider', 'gemini']],
  ['models-ollama', ['models', '--provider', 'ollama']],
  ['set-key-help', ['set-key', '--help']],
  ['chat-help',    ['chat', '--help']],
  ['help',         ['--help']],
];

let failed = 0;
for (const [label, args] of cmds) {
  console.log('\n=== ' + label + ' ===');
  const r = spawnSync('node', ['dist/index.js', ...args], {
    encoding: 'utf-8',
    timeout: 8000,
  });
  if (r.stdout) console.log(r.stdout.trim());
  if (r.stderr) console.log('[stderr]\n' + r.stderr.trim());
  if (r.status !== 0) {
    console.log('[exit ' + r.status + (r.signal ? ' signal=' + r.signal : '') + ']');
    failed++;
  } else {
    console.log('[ok exit 0]');
  }
}

console.log('\n=== SUMMARY ===');
console.log('total: ' + cmds.length + ', failed: ' + failed);
process.exit(failed === 0 ? 0 : 1);
