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

  it.each([
    ['stream', 'stream {\n    server {\n        listen 443 ssl;\n        server_name example.com;\n        proxy_pass backend;\n    }\n}\n'],
    ['mail', 'mail {\n    server {\n        listen 993 ssl;\n        server_name example.com;\n        protocol imap;\n    }\n}\n'],
    ['a stream include', '\nserver {\n    listen 443 ssl;\n    server_name example.com;\n    proxy_pass backend;\n}\n'],
    ['a mail include', '\nserver {\n    listen 993 ssl;\n    server_name example.com;\n    protocol imap;\n}\n'],
  ])('does not add an HTTP redirect server in %s', (_context, text) => {
    const offered = actions(text, range(2));
    expect(titled(offered, 'Add HTTP to HTTPS redirect')).toBeUndefined();
    expect(titled(offered, 'Add IPv6 listen')).toBeDefined();
  });

  it('adds an HTTP redirect server in an http include', () => {
    const text = 'server {\n    listen 443 ssl;\n    server_name example.com;\n    location / {\n        proxy_pass http://backend;\n    }\n}\n';
    expect(titled(actions(text, range(1)), 'Add HTTP to HTTPS redirect')).toBeDefined();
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
      const action = titled(actions(text, range(2, 4), site, [root]), 'Extract 2 directives');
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

    const extract = (text: string, at: Range, file = 'site.conf'): string[] | undefined => {
      const changes = titled(actions(text, at, path.join(root, file), [root]), 'Extract')?.edit?.documentChanges;
      const edits = (index: number): TextEdit[] => (changes?.[index] as TextDocumentEdit).edits as TextEdit[];
      return changes && [edits(1)[0].newText, apply(text, edits(2))];
    };

    it('extracts only the lines the selection covers', () => {
      const text = 'server {\n    listen 80;\n    gzip on;\n    deny all;\n}\n';
      expect(extract(text, range(2, 3))).toEqual(['gzip on;\n', 'server {\n    listen 80;\n    include snippets/server-3.conf;\n    deny all;\n}\n']);
      // From the end of line 1 to the indentation of line 3.
      const loose: Range = { start: { line: 1, character: 14 }, end: { line: 3, character: 4 } };
      expect(extract(text, loose)).toEqual(extract(text, range(2, 3)));
    });

    it('does not extract when the nginx prefix is unknown', () => {
      const text = 'server {\n    gzip on;\n    deny all;\n}\n';
      expect(extract(text, range(1, 3))).toBeDefined();
      // A server block saved as nginx.conf is mounted in conf.d, so its folder is not the prefix.
      fs.writeFileSync(path.join(root, 'nginx.conf'), text);
      expect(extract(text, range(1, 3))).toBeUndefined();
      expect(extract(text, range(1, 3), 'nginx.conf')).toBeUndefined();
      fs.rmSync(path.join(root, 'nginx.conf'));
      expect(extract(text, range(1, 3))).toBeUndefined();
    });

    it('does not extract where nginx would not load the include', () => {
      expect(extract('split_clients $uri $v {\n    10% a;\n    * b;\n}\n', range(1, 3))).toBeUndefined();
      // The new file would keep its placeholders: only the template is rendered.
      expect(extract('server {\n    listen ${PORT};\n    gzip on;\n}\n', range(1, 3), 'site.conf.template')).toBeUndefined();
    });

    it('keeps multi-line strings and Lua code as they are when extracting', () => {
      const text = 'server {\n    return 200 "a\n      b\n    c";\n    content_by_lua_block {\n        ngx.say([[\n      x]])\n    }\n}\n';
      expect(extract(text, range(1, 8))?.[0]).toBe('return 200 "a\n      b\n    c";\ncontent_by_lua_block {\n        ngx.say([[\n      x]])\n}\n');
    });

    const inline = (text: string, content: string): string => {
      fs.writeFileSync(path.join(root, 'snippets', 'x.conf'), content);
      return apply(text, editsOf(titled(actions(text, range(1), path.join(root, 'site.conf'), [root]), 'Inline')));
    };

    it('keeps what shares the line with the include', () => {
      expect(inline('server {\n    gzip on; include snippets/x.conf; deny all; # why\n}\n', 'etag off; # last\n')).toBe(
        'server {\n    gzip on;\n    etag off; # last\n    deny all; # why\n}\n'
      );
      expect(inline('server {\r\n    include snippets/x.conf; # note\r\n}\r\n', 'etag off;\r\n')).toBe('server {\r\n    etag off;\n    # note\r\n}\r\n');
      expect(inline('http {\nserver { include snippets/x.conf; }\n}\n', 'etag off;\n')).toBe('http {\nserver {\netag off;\n}\n}\n');
    });

    it('keeps multi-line strings and Lua code as they are when inlining', () => {
      expect(inline('server {\n    include snippets/x.conf;\n}\n', 'return 200 "a\n  b\n\nc";\ncontent_by_lua_block {\n  ngx.say([[\nx]])\n}\n')).toBe(
        'server {\n    return 200 "a\n  b\n\nc";\n    content_by_lua_block {\n  ngx.say([[\nx]])\n    }\n}\n'
      );
    });
  });
});
