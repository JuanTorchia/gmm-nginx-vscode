import * as fs from 'fs';
import * as path from 'path';
import { tokenize, type Token } from '../helpers/tokenize';

const ROOT = path.resolve(__dirname, '../..');
const grammar = JSON.parse(fs.readFileSync(path.join(ROOT, 'syntaxes/nginx.tmLanguage.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function collect(node: unknown, key: string, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((child) => collect(child, key, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === key && typeof v === 'string') out.push(v);
      else collect(v, key, out);
    }
  }
  return out;
}

describe('TextMate grammar', () => {
  it('is registered for the nginx language', () => {
    expect(grammar.scopeName).toBe('source.nginx');
    expect(manifest.contributes.grammars[0]).toMatchObject({ language: 'nginx', scopeName: 'source.nginx' });
  });

  it('only includes repository rules that exist', () => {
    const keys = new Set(Object.keys(grammar.repository));
    for (const include of collect(grammar, 'include')) {
      if (include.startsWith('#')) expect(keys).toContain(include.slice(1));
    }
  });

  it('compiles every pattern as a JavaScript regular expression', () => {
    const patterns = [...collect(grammar, 'match'), ...collect(grammar, 'begin'), ...collect(grammar, 'end')];
    expect(patterns.length).toBeGreaterThan(10);
    for (const pattern of patterns) expect(() => new RegExp(pattern)).not.toThrow();
  });

  it('highlights directives, blocks, variables, strings and comments', () => {
    const scopes = collect(grammar, 'name');
    for (const scope of [
      'entity.name.function.directive.nginx',
      'keyword.control.block.nginx',
      'variable.other.nginx',
      'string.quoted.double.nginx',
      'comment.line.number-sign.nginx',
      'string.regexp.location.nginx',
    ]) {
      expect(scopes).toContain(scope);
    }
  });

  it('matches directive lines', () => {
    const directive = new RegExp(grammar.repository.directive.begin);
    expect(directive.exec('    proxy_pass http://x;')![1]).toBe('proxy_pass');
    const comment = new RegExp(grammar.repository.comment.match);
    expect(comment.test('  # comment')).toBe(true);
    expect(comment.test('a#b')).toBe(false);
  });
});

describe('file detection', () => {
  const language = manifest.contributes.languages[0];
  it('recognizes nginx.conf, *.nginx and conf files under nginx folders', () => {
    expect(language.filenames).toContain('nginx.conf');
    expect(language.extensions).toContain('.nginx');
    expect(language.filenamePatterns).toEqual(
      expect.arrayContaining(['**/sites-available/*', '**/sites-enabled/*', '**/conf.d/*.conf'])
    );
  });

  it('recognizes envsubst templates of the official Docker image', () => {
    expect(language.filenamePatterns).toEqual(expect.arrayContaining(['**/*.conf.template', '**/nginx/**/*.template']));
  });

  it('recognizes Jinja templates of Ansible roles', () => {
    expect(language.filenamePatterns).toEqual(expect.arrayContaining(['**/*.conf.j2', '**/*.nginx.j2']));
  });
});

describe('embedded Lua highlighting', () => {
  const LUA = 'meta.embedded.block.lua';
  const BLOCK_END = 'punctuation.section.block.end.nginx';
  const find = (line: Token[], text: string, nth = 0): Token => line.filter((token) => token.text === text)[nth]!;

  it('keeps a multi-line Lua table inside the *_by_lua_block (hangxingliu/vscode-nginx-conf-hint#136)', async () => {
    const lines = await tokenize(fs.readFileSync(path.join(ROOT, 'test/fixtures/nginx-openresty-tables.conf'), 'utf8'));
    expect(find(lines[9]!, '}').scopes).toEqual(['source.nginx', LUA, 'source.lua', 'punctuation.section.table.end.lua']);
    expect(find(lines[10]!, 'ngx').scopes).toEqual(expect.arrayContaining([LUA, 'source.lua']));
    expect(find(lines[11]!, '}').scopes).toEqual(['source.nginx', BLOCK_END]);
    expect(find(lines[12]!, 'proxy_pass').scopes).toEqual(['source.nginx', 'entity.name.function.directive.nginx']);
  });

  it('ignores braces in Lua strings, comments and long brackets', async () => {
    const lines = await tokenize('init_by_lua_block {\n    local t = { "}" } -- }\n    local s = [[ } ]]\n}\nevents {}\n');
    expect(find(lines[1]!, '}', 1).scopes).toContain('punctuation.section.table.end.lua');
    expect(find(lines[3]!, '}').scopes).toEqual(['source.nginx', BLOCK_END]);
    expect(find(lines[4]!, 'events').scopes).toContain('keyword.control.block.nginx');
  });

  it('closes a Lua block written on one line', async () => {
    const lines = await tokenize('content_by_lua_block { ngx.say({ a = 1 }) }\nlisten 80;\n');
    expect(lines[0]!.at(-1)!.scopes).toEqual(['source.nginx', BLOCK_END]);
    expect(find(lines[1]!, 'listen').scopes).toContain('entity.name.function.directive.nginx');
  });
});
