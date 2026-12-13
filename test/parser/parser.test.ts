import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { parseNginx, walkDirectives, directiveAt } from '../../server/src/parser/parser';
import { Tokenizer } from '../../server/src/parser/tokenizer';

function words(text: string): string[] {
  const tokenizer = new Tokenizer(text);
  const out: string[] = [];
  for (let lexeme = tokenizer.next(); lexeme; lexeme = tokenizer.next()) out.push(`${lexeme.kind}:${lexeme.value}`);
  return out;
}

describe('tokenizer', () => {
  it('splits words, terminators and braces', () => {
    expect(words('listen 80;server{}')).toEqual(['word:listen', 'word:80', 'semicolon:;', 'word:server', 'open:{', 'close:}']);
  });

  it('starts comments only at the beginning of a word', () => {
    expect(words('return 200 a#b; # trailing')).toEqual(['word:return', 'word:200', 'word:a#b', 'semicolon:;', 'comment:# trailing']);
  });

  it('keeps quoted text, escapes and ${var} together', () => {
    expect(words(`add_header X "a; {b}" 'c\\'d' \${host}x;`)).toEqual([
      'word:add_header',
      'word:X',
      'word:a; {b}',
      "word:c'd",
      'word:${host}x',
      'semicolon:;',
    ]);
  });

  it('tracks positions across lines', () => {
    const tokenizer = new Tokenizer('a\n  b;');
    tokenizer.next();
    expect(tokenizer.next()!.range).toEqual({ start: { line: 1, character: 2 }, end: { line: 1, character: 3 } });
  });

  it('flags an unterminated quoted string', () => {
    const tokenizer = new Tokenizer('return 200 "abc');
    tokenizer.next();
    tokenizer.next();
    expect(tokenizer.next()!.unterminated).toBe(true);
  });
});

describe('parser', () => {
  it('builds nested blocks with parents', () => {
    const doc = parseNginx('http {\n  server {\n    listen 80;\n  }\n}\n', 'file:///x.conf');
    const listen = [...walkDirectives(doc.directives)].find((d) => d.name === 'listen')!;
    expect(listen.args.map((a) => a.value)).toEqual(['80']);
    expect(listen.parent!.name).toBe('server');
    expect(listen.parent!.parent!.name).toBe('http');
    expect(doc.errors).toEqual([]);
  });

  it('reports a block that is never closed', () => {
    const doc = parseNginx('http {\n  server {\n    listen 80;\n  }\n', 'u');
    expect(doc.errors.map((e) => e.message)).toEqual(['Block "http" is never closed: missing "}".']);
    expect(doc.errors[0]!.range.start).toEqual({ line: 0, character: 0 });
  });

  it('reports a stray closing brace and keeps parsing', () => {
    const doc = parseNginx('}\nworker_processes 1;', 'u');
    expect(doc.errors[0]!.message).toContain('Unexpected "}"');
    expect(doc.directives.map((d) => d.name)).toEqual(['worker_processes']);
  });

  it('reports a missing semicolon before } and at end of file', () => {
    expect(parseNginx('events { worker_connections 10 }', 'u').errors[0]!.message).toBe('Missing ";" before "}".');
    expect(parseNginx('worker_processes 1', 'u').errors[0]!.message).toContain('Unexpected end of file');
  });

  it('reports stray ; and anonymous {', () => {
    const doc = parseNginx(';\n{ }', 'u');
    expect(doc.errors.map((e) => e.message)).toEqual(['Unexpected ";".', 'Unexpected "{" without a block directive.']);
  });

  it('skips Lua block bodies verbatim', () => {
    const text = 'content_by_lua_block {\n  if x == "}" then ngx.say("{") end -- }\n  local t = { a = [[ } ]] }\n}\nlisten 80;';
    const doc = parseNginx(text, 'u');
    expect(doc.errors).toEqual([]);
    expect(doc.directives.map((d) => d.name)).toEqual(['content_by_lua_block', 'listen']);
    expect(doc.directives[0]!.block!.raw).toBe(true);
  });

  it('keeps a multi-line Lua table inside its Lua block', () => {
    const doc = parseNginx('location / {\n  content_by_lua_block {\n    local t = {\n      a = 1,\n    }\n    ngx.say(t.a)\n  }\n  proxy_pass http://app;\n}\n', 'u');
    expect(doc.errors).toEqual([]);
    const children = doc.directives[0]!.block!.children;
    expect(children.map((d) => d.name)).toEqual(['content_by_lua_block', 'proxy_pass']);
    expect(children[0]!.block!.closeRange!.start.line).toBe(6);
  });

  it('reports an unclosed Lua block', () => {
    expect(parseNginx('content_by_lua_block {\n ngx.say(1)', 'u').errors[0]!.message).toContain('never closed');
  });

  it('marks trailing comments as not standalone', () => {
    const doc = parseNginx('# a\nlisten 80; # b\n', 'u');
    expect(doc.comments.map((c) => c.standalone)).toEqual([true, false]);
  });

  it('finds the innermost directive at a position', () => {
    const doc = parseNginx('server {\n  listen 80;\n}', 'u');
    expect(directiveAt(doc.directives, 1, 4)!.name).toBe('listen');
    expect(directiveAt(doc.directives, 0, 2)!.name).toBe('server');
    expect(directiveAt(doc.directives, 5, 0)).toBeUndefined();
  });
});

describe('Jinja templates', () => {
  const template = [
    '# {{ ansible_managed }}',
    '{% if tls %}',
    'server {',
    '    listen {{ port | default(443) }} ssl;',
    '    server_name {{ names | join(" ") }} www.{{ domain }};',
    '{# comment #}',
    '}',
    '{% endif %}',
    '',
  ].join('\n');

  it('treats {{ }} as a placeholder and skips {% %} and {# #} in .j2 files', () => {
    const doc = parseNginx(template, 'file:///roles/nginx/templates/site.conf.j2');
    expect(doc.errors).toEqual([]);
    const server = doc.directives[0]!;
    expect(server.name).toBe('server');
    const [listen, serverName] = server.block!.children;
    expect(listen!.args.map((a) => a.text)).toEqual(['{{ port | default(443) }}', 'ssl']);
    expect(listen!.args[0]!.value).toContain('$');
    expect(listen!.args[0]!.range).toEqual({ start: { line: 3, character: 11 }, end: { line: 3, character: 36 } });
    expect(serverName!.args.map((a) => a.text)).toEqual(['{{ names | join(" ") }}', 'www.{{ domain }}']);
  });

  it('parses the Ansible role fixture without errors', () => {
    const file = path.join(__dirname, '../fixtures/ansible/roles/nginx/templates/vhost.conf.j2');
    expect(parseNginx(fs.readFileSync(file, 'utf8'), pathToFileURL(file).toString()).errors).toEqual([]);
  });

  it('leaves other files untouched', () => {
    expect(parseNginx(template, 'file:///site.conf').errors.length).toBeGreaterThan(0);
  });
});
