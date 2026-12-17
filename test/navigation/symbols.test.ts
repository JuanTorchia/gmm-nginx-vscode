import * as path from 'path';
import { pathToFileURL } from 'url';
import { provideCompletions } from '../../server/src/completion/completionProvider';
import { getCatalog } from '../../server/src/catalog/catalog';
import { variableDocs } from '../../server/src/catalog/variables';
import { provideHover } from '../../server/src/hover/hoverProvider';
import { symbolOccurrences } from '../../server/src/navigation/symbols';
import { prepareRename, provideReferences, provideRename, provideVariableDefinition, SymbolSearch } from '../../server/src/navigation/workspaceSymbols';
import { NginxDocument } from '../../server/src/parser/ast';
import { parseNginx } from '../../server/src/parser/parser';
import { fixturePath, readFixture } from '../helpers/lint';

const WS = fixturePath('workspace');
const API = path.join(WS, 'etc/nginx/sites-enabled/api.conf');
const noWorkspace: SymbolSearch = { openDocuments: new Map(), workspaceRoots: [] };
const at = (line: number, character: number) => ({ line, character });
const markdown = (value: unknown): string => (value as { contents: { value: string } }).contents.value;

const config = [
  'http {', // 0
  '    map $http_upgrade $connection_upgrade { default upgrade; "" close; }', // 1
  '    server {', // 2
  '        set $backend "app";', // 3
  '        location / { proxy_set_header Connection $connection_upgrade; return 200 "${backend}-$host"; try_files $uri @app; }', // 4
  '        location @app { return 404; }', // 5
  '    }', // 6
  '}', // 7
].join('\n');
const doc = (): NginxDocument => parseNginx(config, 'file:///tmp/nginx.conf');

describe('symbol occurrences', () => {
  it('finds variable definitions and references with name-only ranges', () => {
    const backend = symbolOccurrences(doc()).filter((o) => o.kind === 'variable' && o.name === 'backend');
    expect(backend.map((o) => [o.range.start, o.definition])).toEqual([
      [at(3, 13), true],
      [at(4, 84), false],
    ]);
    const upgrade = symbolOccurrences(doc()).filter((o) => o.name === 'connection_upgrade');
    expect(upgrade.map((o) => o.definition)).toEqual([true, false]);
  });

  it('finds named locations', () => {
    const app = symbolOccurrences(doc()).filter((o) => o.kind === 'location');
    expect(app.map((o) => [o.range.start, o.definition])).toEqual([
      [at(4, config.split('\n')[4].indexOf('@app') + 1), false],
      [at(5, 18), true],
    ]);
  });
});

describe('references and rename', () => {
  it('lists references of a variable, with or without its definition', () => {
    expect(provideReferences(doc(), at(4, 86), true, noWorkspace)).toHaveLength(2);
    expect(provideReferences(doc(), at(4, 86), false, noWorkspace)).toHaveLength(1);
  });

  it('renames a user variable everywhere and keeps the sigil', () => {
    const edit = provideRename(doc(), at(3, 14), '$target', noWorkspace);
    expect(edit?.changes?.['file:///tmp/nginx.conf'].map((e) => [e.range.start, e.newText])).toEqual([
      [at(3, 13), 'target'],
      [at(4, 84), 'target'],
    ]);
  });

  it('renames named locations', () => {
    const edit = provideRename(doc(), at(5, 19), 'fallback', noWorkspace);
    expect(edit?.changes?.['file:///tmp/nginx.conf']).toHaveLength(2);
  });

  it('refuses built-in variables and invalid names', () => {
    const host = config.split('\n')[4].indexOf('$host') + 2;
    expect(prepareRename(doc(), at(4, host), noWorkspace)).toBeUndefined();
    expect(provideRename(doc(), at(3, 14), 'bad name', noWorkspace)).toBeUndefined();
    expect(prepareRename(doc(), at(3, 14), noWorkspace)).toEqual({ range: { start: at(3, 13), end: at(3, 20) }, placeholder: 'backend' });
  });

  it('follows upstreams across workspace files', () => {
    const api = parseNginx(readFixture('workspace/etc/nginx/sites-enabled/api.conf'), pathToFileURL(API).toString());
    const search: SymbolSearch = { openDocuments: new Map(), workspaceRoots: [WS] };
    const references = provideReferences(api, at(5, 30), true, search);
    expect(references.map((r) => path.basename(new URL(r.uri).pathname)).sort()).toEqual(['api.conf', 'upstreams.conf']);
    const edit = provideRename(api, at(5, 30), 'api_v2', search);
    expect(Object.keys(edit?.changes ?? {})).toHaveLength(2);
  });

  it('goes to variable definitions', () => {
    expect(provideVariableDefinition(doc(), at(4, 86), noWorkspace).map((l) => l.range.start)).toEqual([at(3, 13)]);
  });

  it('tracks variables defined by set_by_lua_block across hover, definition, references, rename and completion', () => {
    const luaConfig = [
      'http {',
      '    server {',
      '        location / {',
      '            set_by_lua_block $res { return ngx.var.arg_a }',
      '            return 200 $res;',
      '        }',
      '    }',
      '}',
    ].join('\n');
    const luaDoc = parseNginx(luaConfig, 'file:///tmp/openresty.conf');
    const res = symbolOccurrences(luaDoc).filter((o) => o.kind === 'variable' && o.name === 'res');
    expect(res.map((o) => [o.range.start, o.definition])).toEqual([
      [at(3, 30), true],
      [at(4, 24), false],
    ]);
    expect(provideVariableDefinition(luaDoc, at(4, 25), noWorkspace).map((l) => l.range.start)).toEqual([at(3, 30)]);
    expect(provideReferences(luaDoc, at(4, 25), true, noWorkspace)).toHaveLength(2);
    expect(markdown(provideHover(luaDoc, getCatalog(), at(4, 25)))).toContain('line 4');
    expect(prepareRename(luaDoc, at(4, 25), noWorkspace)).toEqual({ range: { start: at(4, 24), end: at(4, 27) }, placeholder: 'res' });
    const renamed = provideRename(luaDoc, at(4, 25), '$result', noWorkspace);
    expect(renamed?.changes?.['file:///tmp/openresty.conf'].map((e) => [e.range.start, e.newText])).toEqual([
      [at(3, 30), 'result'],
      [at(4, 24), 'result'],
    ]);
    const completed = provideCompletions(luaDoc, getCatalog(), at(4, 24), '            return 200 $');
    expect(completed.find((i) => i.label === 'res')?.sortText).toBe('0res');
  });
});

describe('variable documentation and completion', () => {
  it('documents built-in variables and prefixes from nginx.org', () => {
    expect(variableDocs('host')[0]?.module).toBe('ngx_http_core_module');
    expect(variableDocs('arg_page')[0]?.name).toBe('arg_');
    expect(variableDocs('http_x_forwarded_for')[0]?.name).toBe('http_');
    const hostColumn = config.split('\n')[4].indexOf('$host') + 2;
    expect(markdown(provideHover(doc(), getCatalog(), at(4, hostColumn)))).toContain('ngx_http_core_module');
  });

  it('shows where a user variable is set', () => {
    expect(markdown(provideHover(doc(), getCatalog(), at(4, 86)))).toContain('line 4');
  });

  it('completes variables after $ and named locations after @', () => {
    const text = 'http {\n    server {\n        set $mine 1;\n        location @app { }\n        return 200 $';
    const document = parseNginx(text, 'untitled:x');
    const items = provideCompletions(document, getCatalog(), at(4, 20), '        return 200 $');
    expect(items.find((i) => i.label === 'mine')?.sortText).toBe('0mine');
    expect(items.some((i) => i.label === 'request_uri')).toBe(true);
    expect(items.find((i) => i.label === 'arg_name')?.insertText).toBe('arg_${1:name}');
    const named = provideCompletions(document, getCatalog(), at(4, 20), '        try_files $uri @');
    expect(named.map((i) => i.label)).toEqual(['app']);
  });
});
