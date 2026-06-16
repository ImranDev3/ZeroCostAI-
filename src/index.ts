#!/usr/bin/env node
/**
 * ZeroCostAI - CLI entry point.
 *
 * Forwards control to the CLI module which registers subcommands and
 * either dispatches to a subcommand handler or drops into the REPL.
 */

import { main } from './cli/index.js';

main(process.argv).catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  // Last-resort error reporting - anything thrown before main() can
  // set up its own handlers lands here.
  // eslint-disable-next-line no-console
  console.error('Fatal error: ' + msg);
  process.exit(1);
});
