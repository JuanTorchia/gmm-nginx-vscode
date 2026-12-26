import * as fs from 'fs';
import * as os from 'os';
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

describe('renaming an upstream', () => {
  const URI = 'file:///tmp/nginx.conf';

  function rename(text: string, from: string, to: string, search = noWorkspace): string {
    const lines = text.split('\n');
    const line = lines.findIndex((l) => l.includes(`upstream ${from} `));
    const edits = provideRename(parseNginx(text, URI), at(line, 'upstream '.length), to, search)?.changes?.[URI] ?? [];
    for (const edit of [...edits].sort((a, b) => b.range.start.character - a.range.start.character)) {
      const { start, end } = edit.range;
      lines[start.line] = lines[start.line].slice(0, start.character) + edit.newText + lines[start.line].slice(end.character);
    }
    return lines.join('\n');
  }

  it.each([
    ['map values', 'map $arg_v $b { default app; ~^2 "app"; 3 other; }\nserver { location / { proxy_pass http://$b; } }', 'map $arg_v $b { default web; ~^2 "web"; 3 other; }\nserver { location / { proxy_pass http://$b; } }'],
    ['set values', 'server { set $b app; location / { proxy_pass http://${b}/x; } }', 'server { set $b web; location / { proxy_pass http://${b}/x; } }'],
    ['values with a scheme', 'server { set $b http://app; location / { proxy_pass $b; } }', 'server { set $b http://web; location / { proxy_pass $b; } }'],
    ['geo and split_clients values', 'geo $b { default app; 10.0.0.0/8 other; }\nsplit_clients $remote_addr $c { 10% other; * app; }\nserver { location /b { fastcgi_pass $b; } location /c { grpc_pass grpc://$c; } }', 'geo $b { default web; 10.0.0.0/8 other; }\nsplit_clients $remote_addr $c { 10% other; * web; }\nserver { location /b { fastcgi_pass $b; } location /c { grpc_pass grpc://$c; } }'],
    ['variables assigned from other variables', 'map $arg_v $a { default app; }\nserver { set $b $a; location / { proxy_pass http://$b$request_uri; } }', 'map $arg_v $a { default web; }\nserver { set $b $a; location / { proxy_pass http://$b$request_uri; } }'],
    ['a literal upstream followed by a URI variable', 'server { location / { proxy_pass http://app$request_uri; } location /x { proxy_pass http://app/$uri; } location ~ ^/y(/.*) { proxy_pass http://app$1; } }', 'server { location / { proxy_pass http://web$request_uri; } location /x { proxy_pass http://web/$uri; } location ~ ^/y(/.*) { proxy_pass http://web$1; } }'],
    ['comparisons with the renamed value', 'map $b $ttl { app 1; default 0; }\nserver { set $b app; if ($b = app) { return 204; } if ($b != "app") { return 205; } location / { proxy_pass http://$b; } }', 'map $b $ttl { web 1; default 0; }\nserver { set $b web; if ($b = web) { return 204; } if ($b != "web") { return 205; } location / { proxy_pass http://$b; } }'],
  ])('follows %s', (_name, rest, expected) => {
    expect(rename(`upstream app { server 127.0.0.1; }\n${rest}`, 'app', 'web')).toBe(`upstream web { server 127.0.0.1; }\n${expected}`);
  });

  it('leaves the same word alone when it does not name the upstream', () => {
    const rest = 'map $arg_v $title { default app; }\nserver { server_name app; if ($host = app) { return 204; } add_header X-Title $title; location / { proxy_pass http://$host; } location /app { proxy_pass http://app; } }';
    expect(rename(`upstream app { server 127.0.0.1; }\n${rest}`, 'app', 'web')).toBe(
      `upstream web { server 127.0.0.1; }\n${rest.replace('http://app', 'http://web')}`
    );
  });

  it('does not confuse the name with the URL scheme', () => {
    expect(rename('upstream p { server 127.0.0.1; }\nserver { location / { proxy_pass http://p; } }', 'p', 'web')).toContain('proxy_pass http://web;');
  });

  it('starts from a value in a map', () => {
    const text = 'upstream app { server 127.0.0.1; }\nmap $arg_v $b { default app; }\nserver { location / { proxy_pass http://$b; } }';
    const document = parseNginx(text, URI);
    const position = at(1, text.split('\n')[1].indexOf('app') + 1);
    expect(prepareRename(document, position, noWorkspace)?.placeholder).toBe('app');
    expect(provideRename(document, position, 'web', noWorkspace)?.changes?.[URI]).toHaveLength(2);
  });

  it('refuses when a proxy_pass builds the name from parts', () => {
    const text = 'upstream app_blue { server 127.0.0.1; }\nupstream api { server 127.0.0.1; }\nserver { location / { proxy_pass http://app_$color; } }';
    expect(() => rename(text, 'app_blue', 'web')).toThrow(/nginx\.conf:3.*app_\$color/);
    expect(rename(text, 'api', 'web')).toContain('upstream web {');
  });

  describe('across files', () => {
    let root: string;
    const write = (name: string, text: string): string => {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return pathToFileURL(file).toString();
    };
    beforeEach(() => (root = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-rename-'))));
    afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

    it('updates closed files, templates and map includes', () => {
      const upstreams = 'upstream app { server 127.0.0.1; }\n';
      const uris = [
        write('conf.d/upstreams.conf', upstreams),
        write('conf.d/maps.conf', 'map $arg_v $b { default app; include maps/tenants.map; }\n'),
        write('maps/tenants.map', 'acme app;\nother api;\n'),
        write('sites/site.conf', 'server { location / { proxy_pass http://$b; } }\n'),
        write('templates/default.conf.template', 'server { location / { proxy_pass http://app; } }\n'),
        write('roles/web/vhost.conf.j2', 'server { location / { proxy_pass http://app; } }\n'),
      ];
      const search: SymbolSearch = { openDocuments: new Map(), workspaceRoots: [root] };
      const edit = provideRename(parseNginx(upstreams, uris[0]), at(0, 10), 'web', search);
      const counts = Object.fromEntries(Object.entries(edit?.changes ?? {}).map(([uri, edits]) => [uri, edits.length]));
      expect(counts).toEqual({ [uris[0]]: 1, [uris[1]]: 1, [uris[2]]: 1, [uris[4]]: 1, [uris[5]]: 1 });

      const maps = parseNginx(fs.readFileSync(path.join(root, 'conf.d/maps.conf'), 'utf8'), uris[1]);
      expect(provideRename(maps, at(0, 25), 'web', search)).toEqual(edit);
    });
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
