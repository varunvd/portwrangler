import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

export type ProjectKind =
  'node' | 'deno' | 'python' | 'rust' | 'go' | 'php' | 'ruby' | 'elixir' | 'java' | 'git';

export interface ProjectInfo {
  /** Folder that holds the manifest (or the git root when there is no manifest). */
  root: string;
  name: string;
  kind: ProjectKind;
  manifest?: string;
  /** Current git branch, or "detached abc1234". */
  branch?: string;
  gitRoot?: string;
  /** Name of the enclosing monorepo when the project is a package inside one. */
  workspace?: string;
}

/** Manifests in priority order when a folder has several. */
const MANIFESTS: { file: string; kind: ProjectKind }[] = [
  { file: 'package.json', kind: 'node' },
  { file: 'deno.json', kind: 'deno' },
  { file: 'deno.jsonc', kind: 'deno' },
  { file: 'pyproject.toml', kind: 'python' },
  { file: 'Cargo.toml', kind: 'rust' },
  { file: 'go.mod', kind: 'go' },
  { file: 'composer.json', kind: 'php' },
  { file: 'Gemfile', kind: 'ruby' },
  { file: 'mix.exs', kind: 'elixir' },
  { file: 'pom.xml', kind: 'java' },
  { file: 'build.gradle', kind: 'java' },
  { file: 'build.gradle.kts', kind: 'java' },
  { file: 'setup.py', kind: 'python' },
  { file: 'requirements.txt', kind: 'python' },
];

/**
 * Build-output and dependency folders. A process running inside one belongs to
 * the project that contains it (e.g. node_modules/.bin, .next/standalone).
 */
const BUILD_DIRS = new Set([
  'node_modules',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.turbo',
  '.vercel',
  '.venv',
  '.cache',
  '__pycache__',
  '.angular',
  '.parcel-cache',
  '.docusaurus',
]);

const BUILD_DIR_RE = new RegExp(
  `[\\\\/](?:${[...BUILD_DIRS].map((d) => d.replace(/\./g, '\\.')).join('|')})(?=[\\\\/]|$)`,
);

/** Cuts a path at the first build/dependency folder: /a/app/node_modules/x -> /a/app (either separator). */
export function stripBuildDirs(path: string): string {
  const m = BUILD_DIR_RE.exec(path);
  if (!m || m.index === 0) return path;
  return path.slice(0, m.index);
}

/** Reads `name = "x"` inside a TOML section, without a TOML parser. */
export function tomlName(text: string, sections: string[]): string | undefined {
  let current = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const header = /^\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (header) {
      current = header[1]!.trim();
      continue;
    }
    if (!sections.includes(current)) continue;
    const m = /^name\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(line);
    if (m) return m[1] ?? m[2];
  }
  return undefined;
}

/** Module path's last element, ignoring a major-version suffix: example.com/x/api/v2 -> api. */
export function goModuleName(text: string): string | undefined {
  const m = /^module\s+(\S+)/m.exec(text);
  if (!m) return undefined;
  const parts = m[1]!.replace(/^"|"$/g, '').split('/');
  let last = parts.pop();
  if (last && /^v\d+$/.test(last) && parts.length) last = parts.pop();
  return last;
}

function jsonName(text: string): string | undefined {
  try {
    const name = (JSON.parse(text) as { name?: unknown }).name;
    return typeof name === 'string' && name.trim() ? name.trim() : undefined;
  } catch {
    // deno.jsonc may contain comments; fall back to a regex.
    return /"name"\s*:\s*"([^"]+)"/.exec(text)?.[1];
  }
}

/** Name declared in a manifest, if it declares one. */
export function manifestName(file: string, text: string): string | undefined {
  switch (file) {
    case 'package.json':
    case 'deno.json':
    case 'deno.jsonc':
      return jsonName(text);
    case 'composer.json': {
      const n = jsonName(text);
      return n?.includes('/') ? n.split('/').pop() : n;
    }
    case 'pyproject.toml':
      return tomlName(text, ['project', 'tool.poetry']);
    case 'Cargo.toml':
      return tomlName(text, ['package']);
    case 'go.mod':
      return goModuleName(text);
    default:
      return undefined;
  }
}

/** Parses .git/HEAD. */
export function parseGitHead(text: string): string | undefined {
  const t = text.trim();
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(t);
  if (ref) return ref[1];
  if (/^[0-9a-f]{40,64}$/.test(t)) return `detached ${t.slice(0, 7)}`;
  return undefined;
}

/**
 * Finds the project a folder belongs to. One detector caches folder listings,
 * so detecting many processes in the same tree stays cheap. Create a new
 * detector for each refresh so branch changes are picked up.
 */
export class ProjectDetector {
  private readonly listings = new Map<string, Promise<Set<string> | null>>();
  private readonly results = new Map<string, Promise<ProjectInfo | null>>();
  private readonly home: string;

  constructor(home = homedir()) {
    this.home = resolve(home);
  }

  private list(dir: string): Promise<Set<string> | null> {
    let p = this.listings.get(dir);
    if (!p) {
      p = readdir(dir)
        .then((names) => new Set(names))
        .catch(() => null);
      this.listings.set(dir, p);
    }
    return p;
  }

  detect(dir: string | undefined): Promise<ProjectInfo | null> {
    if (!dir || !isAbsolute(dir)) return Promise.resolve(null);
    const start = stripBuildDirs(resolve(dir));
    let p = this.results.get(start);
    if (!p) {
      p = this.walk(start);
      this.results.set(start, p);
    }
    return p;
  }

  private async walk(start: string): Promise<ProjectInfo | null> {
    let nearest: { dir: string; file: string; kind: ProjectKind } | null = null;
    let outermost: { dir: string; file: string } | null = null;
    let gitRoot: string | undefined;

    for (let dir = start; ;) {
      // The home folder and the filesystem root are never projects, even with a stray package.json.
      if (dir === this.home || dir === dirname(dir)) break;
      const names = await this.list(dir);
      if (names) {
        const m = MANIFESTS.find((x) => names.has(x.file));
        if (m) {
          nearest ??= { dir, file: m.file, kind: m.kind };
          outermost = { dir, file: m.file };
        }
        if (names.has('.git')) {
          gitRoot = dir;
          break;
        }
      }
      dir = dirname(dir);
    }

    if (!nearest && !gitRoot) return null;
    const root = nearest?.dir ?? gitRoot!;
    const info: ProjectInfo = {
      root,
      name: basename(root),
      kind: nearest?.kind ?? 'git',
    };
    if (nearest) {
      info.manifest = nearest.file;
      const text = await readFile(join(nearest.dir, nearest.file), 'utf8').catch(() => '');
      info.name = manifestName(nearest.file, text) ?? basename(nearest.dir);
    }
    if (gitRoot) {
      info.gitRoot = gitRoot;
      const branch = await this.branch(gitRoot);
      if (branch) info.branch = branch;
    }
    // A package inside a monorepo: remember the repo's own name too.
    if (outermost && nearest && outermost.dir !== nearest.dir) {
      const text = await readFile(join(outermost.dir, outermost.file), 'utf8').catch(() => '');
      info.workspace = manifestName(outermost.file, text) ?? basename(outermost.dir);
    }
    return info;
  }

  private async branch(gitRoot: string): Promise<string | undefined> {
    const dotGit = join(gitRoot, '.git');
    let gitDir = dotGit;
    try {
      const st = await stat(dotGit);
      if (st.isFile()) {
        // Worktrees and submodules: ".git" is a file pointing at the real git dir.
        const m = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'));
        if (!m) return undefined;
        gitDir = resolve(gitRoot, m[1]!.trim());
      }
      return parseGitHead(await readFile(join(gitDir, 'HEAD'), 'utf8'));
    } catch {
      return undefined;
    }
  }
}
