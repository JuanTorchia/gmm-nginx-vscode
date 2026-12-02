import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { Location } from 'vscode-languageserver-types';

const MAX_FILES = 2000;
const MAX_DEPTH = 8;
const MAX_FILE_BYTES = 1024 * 1024;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', 'vendor', '.vscode-test']);
const UPSTREAM = /^[ \t]*upstream[ \t]+([^\s{;]+)[ \t]*\{/gm;

/** True for file names the extension treats as nginx configuration. */
export function isNginxFileName(filePath: string): boolean {
  const base = path.basename(filePath);
  if (/\.(?:conf|nginx|nginxconf)$/.test(base) || base === 'nginx.conf') return true;
  return /[\\/]sites-(?:available|enabled)[\\/][^\\/]+$/.test(filePath);
}

/**
 * Finds `upstream <name> {` definitions in nginx files under the given roots.
 * Upstreams usually live in another file (`conf.d/upstreams.conf`) than the
 * `proxy_pass` that uses them, so go-to-definition searches the workspace.
 */
export function findUpstreamDefinitions(name: string, roots: readonly string[]): Location[] {
  const locations: Location[] = [];
  let budget = MAX_FILES;
  const visit = (dir: string, depth: number): void => {
    if (depth > MAX_DEPTH || budget <= 0) return;
    let entries: fs.Dirent[];
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- walks workspace folders only
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) visit(full, depth + 1);
      } else if (entry.isFile() && isNginxFileName(full) && budget-- > 0) {
        locations.push(...upstreamsIn(full, name));
      }
    }
  };
  for (const root of new Set(roots)) visit(root, 0);
  return locations;
}

function upstreamsIn(filePath: string, name: string): Location[] {
  let text: string;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- workspace nginx files only
    if (fs.statSync(filePath).size > MAX_FILE_BYTES) return [];
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- workspace nginx files only
    text = fs.readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  const locations: Location[] = [];
  for (const match of text.matchAll(UPSTREAM)) {
    if (match[1] !== name) continue;
    const offset = match.index + match[0].indexOf(name, match[0].indexOf('upstream') + 8);
    const before = text.slice(0, offset);
    const line = before.split('\n').length - 1;
    const character = offset - (before.lastIndexOf('\n') + 1);
    locations.push({
      uri: pathToFileURL(filePath).toString(),
      range: { start: { line, character }, end: { line, character: character + name.length } },
    });
  }
  return locations;
}
