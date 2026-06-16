/**
 * ZeroCostAI - Tools Module
 *
 * Built-in tools the agent can invoke. Each tool is registered with a
 * JSON-schema description so any provider can present them to its model.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { glob } from 'glob';

import type { Tool } from '../providers/types.js';

interface EditFileArgs {
  path: string;
  old_text: string;
  new_text: string;
}

interface ListDirArgs {
  path: string;
  recursive?: boolean;
}

interface SearchFilesArgs {
  pattern: string;
  path?: string;
}

/**
 * All tools the agent can call. Order matters for display purposes only.
 */
export const toolsList: Tool[] = [
  {
    name: 'read_file',
    description: 'Read the contents of a file from the filesystem. Use this to inspect source code, configs, or any text file.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Absolute or relative path to the file to read.',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or completely overwrite an existing file with the given content.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path where the file should be written.',
        },
        content: {
          type: 'string',
          description: 'The full content to write into the file.',
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Apply a targeted find-and-replace edit to a file. Fails if old_text is not found.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path of the file to edit.',
        },
        old_text: {
          type: 'string',
          description: 'The exact text to find in the file.',
        },
        new_text: {
          type: 'string',
          description: 'The replacement text.',
        },
      },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'list_dir',
    description: 'List the contents of a directory. Optionally recurses into subdirectories.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path of the directory to list.',
        },
        recursive: {
          type: 'boolean',
          description: 'If true, recurse into subdirectories.',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'run_command',
    description: 'Execute a shell command and return its stdout. Commands time out after 30 seconds.',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The shell command to execute (bash on unix, cmd on windows).',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'search_files',
    description: 'Find files matching a glob pattern (e.g. "**/*.ts" or "src/*.js").',
    parameters: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          description: 'Glob pattern to match files against.',
        },
        path: {
          type: 'string',
          description: 'Base directory to search from. Defaults to the current working directory.',
        },
      },
      required: ['pattern'],
    },
  },
];

/** Quick lookup map of tool name -> tool definition. */
export const toolsMap: Map<string, Tool> = new Map(toolsList.map((t) => [t.name, t]));

/**
 * Execute a tool by name with the given arguments and return its result
 * as a string. Errors are returned as strings so the model can react.
 */
export async function executeTool(name: string, args: Record<string, any>): Promise<string> {
  try {
    switch (name) {
      case 'read_file': {
        const filePath = String(args.path ?? '');
        if (!filePath) return 'Error: read_file requires a "path" argument.';
        const content = fs.readFileSync(filePath, 'utf-8');
        return content;
      }

      case 'write_file': {
        const filePath = String(args.path ?? '');
        const content = String(args.content ?? '');
        if (!filePath) return 'Error: write_file requires a "path" argument.';
        // Make sure parent directories exist so the model doesn't have to mkdir first
        const parent = path.dirname(filePath);
        if (parent && !fs.existsSync(parent)) {
          fs.mkdirSync(parent, { recursive: true });
        }
        fs.writeFileSync(filePath, content, 'utf-8');
        return `Wrote ${content.length} bytes to ${filePath}`;
      }

      case 'edit_file': {
        const { path: filePath, old_text, new_text } = args as EditFileArgs;
        if (!filePath || typeof old_text !== 'string' || typeof new_text !== 'string') {
          return 'Error: edit_file requires path, old_text, and new_text string arguments.';
        }
        if (!fs.existsSync(filePath)) {
          return `Error: file does not exist: ${filePath}`;
        }
        const original = fs.readFileSync(filePath, 'utf-8');
        if (!original.includes(old_text)) {
          return `Error: old_text not found in ${filePath}. The file may have been modified.`;
        }
        const occurrences = original.split(old_text).length - 1;
        if (occurrences > 1) {
          return `Error: old_text matches ${occurrences} places in the file. Please provide a more unique snippet.`;
        }
        const updated = original.replace(old_text, new_text);
        fs.writeFileSync(filePath, updated, 'utf-8');
        return `Edited ${filePath} (replaced ${old_text.length} chars with ${new_text.length} chars)`;
      }

      case 'list_dir': {
        const { path: dirPath, recursive } = args as ListDirArgs;
        if (!dirPath) return 'Error: list_dir requires a "path" argument.';
        if (!fs.existsSync(dirPath)) return `Error: directory does not exist: ${dirPath}`;
        const stat = fs.statSync(dirPath);
        if (!stat.isDirectory()) return `Error: not a directory: ${dirPath}`;

        const entries = fs.readdirSync(dirPath, {
          withFileTypes: true,
          recursive: !!recursive,
        });
        const formatted = entries
          .map((e: any) => {
            const isDir = typeof e.isDirectory === 'function' ? e.isDirectory() : false;
            const name = e.name ?? String(e);
            return `${isDir ? '📁' : '📄'} ${name}`;
          })
          .join('\n');
        return formatted || '(empty directory)';
      }

      case 'run_command': {
        const command = String(args.command ?? '');
        if (!command) return 'Error: run_command requires a "command" argument.';
        try {
          const output = execSync(command, {
            timeout: 30000,
            encoding: 'utf-8',
            cwd: process.cwd(),
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          return output.trim() || '(command produced no output)';
        } catch (err: any) {
          const stderr = err?.stderr ? String(err.stderr) : '';
          const stdout = err?.stdout ? String(err.stdout) : '';
          const msg = err?.message ? String(err.message) : String(err);
          return `Error running command: ${msg}\nstdout: ${stdout}\nstderr: ${stderr}`;
        }
      }

      case 'search_files': {
        const { pattern, path: cwd } = args as SearchFilesArgs;
        if (!pattern) return 'Error: search_files requires a "pattern" argument.';
        const matches = await glob(pattern, {
          cwd: cwd ?? process.cwd(),
          nodir: false,
          dot: false,
        });
        return matches.length > 0 ? matches.join('\n') : '(no files matched)';
      }

      default:
        return `Error: unknown tool "${name}"`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return `Error executing ${name}: ${msg}`;
  }
}
