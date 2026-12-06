import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { GatewayDocument, scanGatewayDocument } from './index';

const MAX_FILES = 4_000;
const MAX_BYTES = 2 * 1024 * 1024;
const SKIP = new Set(['.git', '.idea', '.vscode', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target']);

/** Read Gateway API and Service manifests so semantic checks can resolve workspace references. */
export function loadGatewayWorkspace(roots: readonly string[]): GatewayDocument[] {
  const result: GatewayDocument[] = [];
  const pending = [...roots];
  let visited = 0;
  /* eslint-disable security/detect-non-literal-fs-filename -- traversal is bounded to workspace roots, skips symlinks and caps files and bytes */
  while (pending.length > 0 && visited < MAX_FILES) {
    const directory = pending.pop();
    if (!directory) break;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || SKIP.has(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      else if (entry.isFile() && /(?:\.ya?ml|\.ya?ml\.tpl|\.tpl)$/i.test(entry.name)) {
        visited += 1;
        const text = readSmallFile(absolute);
        if (text === undefined || (!/^[ \t]*apiVersion[ \t]*:[ \t]*["']?gateway\.networking\.k8s\.io\/(?:v1|v1beta1)["']?[ \t]*$/m.test(text) && !/^[ \t]*kind[ \t]*:[ \t]*["']?Service["']?[ \t]*$/m.test(text))) continue;
        const document = TextDocument.create(pathToFileURL(absolute).toString(), 'yaml', 0, text);
        const scanned = scanGatewayDocument(document);
        if (scanned.resources.length > 0) result.push(scanned);
      }
      if (visited >= MAX_FILES) break;
    }
  }
  /* eslint-enable security/detect-non-literal-fs-filename */
  return result;
}

function readSmallFile(file: string): string | undefined {
  /* eslint-disable security/detect-non-literal-fs-filename -- files were discovered beneath a workspace root without following symlinks */
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(file, 'r');
    return fs.fstatSync(descriptor).size <= MAX_BYTES ? fs.readFileSync(descriptor, 'utf8') : undefined;
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  /* eslint-enable security/detect-non-literal-fs-filename */
}
