import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { CodeAction, Range, TextDocumentEdit, TextEdit } from 'vscode-languageserver-types';
import { provideRefactorings } from '../../server/src/codeactions/refactorProvider';
import { PathResolver } from '../../server/src/navigation/pathResolver';
import { parseNginx } from '../../server/src/parser/parser';

const range = (startLine: number, endLine = startLine): Range => ({ start: { line: startLine, character: 0 }, end: { line: endLine, character: 0 } });

function actions(text: string, at: Range, filePath?: string, roots: string[] = []): CodeAction[] {
  const uri = filePath ? pathToFileURL(filePath).toString() : 'untitled:x';
  return provideRefactorings({
    document: parseNginx(text, uri),
    text,
    range: at,
    paths: filePath ? new PathResolver(filePath, roots) : undefined,
    canCreateFiles: true,
  });
}

function apply(text: string, edits: readonly TextEdit[]): string {
  const lines = text.split('\n');
  const offset = (p: { line: number; character: number }): number => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
  return [...edits]
    .sort((a, b) => offset(b.range.start) - offset(a.range.start))
    .reduce((result, edit) => result.slice(0, offset(edit.range.start)) + edit.newText + result.slice(offset(edit.range.end)), text);
}

const titled = (list: CodeAction[], prefix: string): CodeAction | undefined => list.find((a) => a.title.startsWith(prefix));
const editsOf = (action: CodeAction | undefined): TextEdit[] => Object.values(action?.edit?.changes ?? {})[0] ?? [];

const https = 'http {\n    server {\n        listen 443 ssl;\n        server_name example.com www.example.com;\n    }\n}\n';

describe('refactorings', () => {
  it('adds an IPv6 listen with the same parameters', () => {
    const action = titled(actions(https, range(2)), 'Add IPv6 listen');
    expect(apply(https, editsOf(action))).toContain('        listen 443 ssl;\n        listen [::]:443 ssl;\n');
    const both = https.replace('listen 443 ssl;', 'listen 443 ssl;\n        listen [::]:443 ssl;');
    expect(titled(actions(both, range(2)), 'Add IPv6 listen')).toBeUndefined();
  });

  it('adds an HTTP to HTTPS redirect server', () => {
    const action = titled(actions(https, range(3)), 'Add HTTP to HTTPS redirect');
    const result = apply(https, editsOf(action));
    expect(result).toContain('    server {\n        listen 80;\n        listen [::]:80;\n        server_name example.com www.example.com;\n        return 301 https://$host$request_uri;\n    }\n\n    server {\n        listen 443 ssl;');
    expect(titled(actions(result, range(9)), 'Add HTTP to HTTPS redirect')).toBeUndefined();
  });

  describe('includes', () => {
    let root: string;
    beforeEach(() => {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-refactor-'));
      fs.writeFileSync(path.join(root, 'nginx.conf'), 'events {}\n');
      fs.mkdirSync(path.join(root, 'snippets'));
      fs.writeFileSync(path.join(root, 'snippets', 'headers.conf'), 'add_header X-Frame-Options DENY;\nadd_header X-Content-Type-Options nosniff;\n');
    });
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('extracts selected sibling directives to snippets/', () => {
      const site = path.join(root, 'site.conf');
      const text = 'server {\n    listen 80;\n    gzip on;\n    gzip_types text/css;\n}\n';
      const action = titled(actions(text, range(2, 3), site, [root]), 'Extract 2 directives');
      const changes = action?.edit?.documentChanges ?? [];
      expect(changes[0]).toMatchObject({ kind: 'create', uri: pathToFileURL(path.join(root, 'snippets', 'server-3.conf')).toString() });
      expect(((changes[1] as TextDocumentEdit).edits[0] as TextEdit).newText).toBe('gzip on;\ngzip_types text/css;\n');
      expect(apply(text, (changes[2] as TextDocumentEdit).edits as TextEdit[])).toBe('server {\n    listen 80;\n    include snippets/server-3.conf;\n}\n');
    });

    it('does not extract half of a block', () => {
      const text = 'server {\n    location / {\n        root /srv;\n    }\n    listen 80;\n}\n';
      expect(titled(actions(text, range(0, 2), path.join(root, 'site.conf'), [root]), 'Extract')).toBeUndefined();
    });

    it('inlines an included file', () => {
      const site = path.join(root, 'site.conf');
      const text = 'server {\n    include snippets/headers.conf;\n}\n';
      const action = titled(actions(text, range(1), site, [root]), 'Inline snippets/headers.conf');
      expect(apply(text, editsOf(action))).toBe('server {\n    add_header X-Frame-Options DENY;\n    add_header X-Content-Type-Options nosniff;\n}\n');
      expect(titled(actions('server {\n    include snippets/*.conf;\n}\n', range(1), site, [root]), 'Inline')).toBeUndefined();
    });
  });
});
