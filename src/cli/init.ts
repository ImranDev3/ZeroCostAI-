/**
 * ZeroCostAI - Project scanner for the `/init` command.
 *
 * Walks the current working directory and assembles a compact project
 * summary that can be injected into the agent's system prompt. The goal
 * is to give the model just enough context to be useful (project name,
 * type, key files, top-level structure) without flooding the prompt.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';

const MAX_TREE_ENTRIES = 80;
const MAX_FILE_BYTES = 8 * 1024; // 8KB per previewed file
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  '.idea',
  '.vscode',
  '.cache',
  'coverage',
  '.zerocostai',
]);

/** Files we want to read fully (or partially) for context. */
const KEY_FILES = [
  'package.json',
  'tsconfig.json',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'README.md',
  'README.rst',
  'README',
  'Dockerfile',
  'docker-compose.yml',
  '.env.example',
  'Makefile',
];

/** Lightweight shape used to render a tree-style listing. */
interface TreeNode {
  name: string;
  isDir: boolean;
  children: TreeNode[];
}

function shouldSkip(name: string): boolean {
  return SKIP_DIRS.has(name) || name.startsWith('.git');
}

/** Build a tree of the top of the project, capped at MAX_TREE_ENTRIES leaves. */
function buildTree(root: string, maxDepth = 3): TreeNode {
  function walk(dir: string, depth: number): TreeNode {
    const entries: TreeNode[] = [];
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return { name: relative(root, dir) || '.', isDir: true, children: [] };
    }
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
      if (shouldSkip(name)) continue;
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (depth < maxDepth) {
          entries.push(walk(full, depth + 1));
        } else {
          entries.push({ name, isDir: true, children: [] });
        }
      } else if (st.isFile()) {
        entries.push({ name, isDir: false, children: [] });
      }
    }
    return { name: relative(root, dir) || '.', isDir: true, children: entries };
  }
  return walk(root, 0);
}

function renderTree(node: TreeNode, prefix = '', isLast = true): string[] {
  const lines: string[] = [];
  const connector = isLast ? '└── ' : '├── ';
  // Always render forward-slashes in the tree, regardless of the host OS,
  // so the output is the same everywhere.
  const displayName =
    node.name === '.'
      ? '<root>'
      : node.name.replace(/\\/g, '/') + (node.isDir ? '/' : '');
  if (node.name !== '<root>') {
    lines.push(prefix + connector + displayName);
  }
  const childPrefix = node.name === '<root>' ? '' : prefix + (isLast ? '    ' : '│   ');
  for (let i = 0; i < node.children.length && lines.length < MAX_TREE_ENTRIES; i++) {
    const child = node.children[i];
    const childIsLast = i === node.children.length - 1;
    lines.push(...renderTree(child, childPrefix, childIsLast));
  }
  return lines;
}

/** Read a file up to MAX_FILE_BYTES; return null if missing or unreadable. */
function readPreview(absPath: string): string | null {
  try {
    if (!existsSync(absPath)) return null;
    const st = statSync(absPath);
    if (!st.isFile() || st.size === 0) return null;
    if (st.size > MAX_FILE_BYTES * 4) return null; // Skip very large files entirely
    const fd = readFileSync(absPath);
    const text = fd.toString('utf-8');
    if (text.length > MAX_FILE_BYTES) {
      return text.slice(0, MAX_FILE_BYTES) + '\n... (truncated)';
    }
    return text;
  } catch {
    return null;
  }
}

/** Detect the project type and primary language from the files present. */
function detectProjectType(root: string): { type: string; language: string } {
  if (existsSync(join(root, 'package.json'))) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8'));
      if (pkg.dependencies?.typescript || pkg.devDependencies?.typescript) {
        return { type: 'Node.js/TypeScript', language: 'TypeScript' };
      }
      return { type: 'Node.js', language: 'JavaScript' };
    } catch {
      return { type: 'Node.js', language: 'JavaScript' };
    }
  }
  if (existsSync(join(root, 'pyproject.toml')) || existsSync(join(root, 'setup.py'))) {
    return { type: 'Python', language: 'Python' };
  }
  if (existsSync(join(root, 'Cargo.toml'))) return { type: 'Rust', language: 'Rust' };
  if (existsSync(join(root, 'go.mod'))) return { type: 'Go', language: 'Go' };
  if (existsSync(join(root, 'pom.xml')) || existsSync(join(root, 'build.gradle'))) {
    return { type: 'JVM', language: 'Java/Kotlin' };
  }
  if (existsSync(join(root, 'index.html'))) return { type: 'Static site', language: 'HTML/JS' };
  return { type: 'Unknown', language: 'Unknown' };
}

/** Extract a short description from a README's first non-empty paragraph. */
function readmeSnippet(root: string): string | null {
  for (const f of ['README.md', 'README.rst', 'README']) {
    const p = readPreview(join(root, f));
    if (p) {
      // Take the first non-empty line that's not a heading
      const lines = p.split('\n');
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('#') || line.startsWith('!')) continue;
        if (line.startsWith('[') || line.startsWith('<')) continue;
        if (line.length < 8) continue;
        return line.slice(0, 240);
      }
    }
  }
  return null;
}

/**
 * Build a compact project-context string suitable for prepending to the
 * system prompt. The string is plain text so it works for any provider.
 */
export function buildProjectContext(cwd: string = process.cwd()): string {
  const root = resolve(cwd);
  const projectType = detectProjectType(root);
  const tree = buildTree(root);
  const treeLines = renderTree(tree).slice(0, MAX_TREE_ENTRIES);
  const treeText = treeLines.join('\n') || '(empty)';

  const fileBlocks: string[] = [];
  for (const rel of KEY_FILES) {
    const abs = join(root, rel);
    const content = readPreview(abs);
    if (content !== null) {
      fileBlocks.push(`### ${rel}\n\`\`\`\n${content.trim()}\n\`\`\``);
    }
  }

  const description = readmeSnippet(root);
  const home = homedir();
  const safeCwd = root.startsWith(home) ? '~' + root.slice(home.length) : root;

  return `## Project context (auto-generated by /init)

Working directory: \`${safeCwd}\`
Detected type: ${projectType.type}
Primary language: ${projectType.language}
${description ? `Description: ${description}\n` : ''}### Top-level layout
\`\`\`
${treeText}
\`\`\`
${fileBlocks.length > 0 ? `\n### Key files\n${fileBlocks.join('\n\n')}\n` : ''}
### Notes for the assistant
- When the user asks for changes, prefer reading the relevant file with \`read_file\` first.
- Match the existing style and conventions you see above.
- Use \`run_command\` to verify (lint, type-check, test) when you make code changes.
- Do not invent files that aren't in the layout above; if a new file is needed, say so explicitly.
`;
}
