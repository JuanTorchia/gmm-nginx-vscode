import { getCatalog } from '../server/src/catalog/catalog';
import { positionalNames, provideInlayHints, provideSignatureHelp } from '../server/src/hints/parameters';
import { parseNginx } from '../server/src/parser/parser';

const whole = { start: { line: 0, character: 0 }, end: { line: 999, character: 0 } };

describe('parameter hints', () => {
  it('reads positional names from the syntax', () => {
    expect(positionalNames('rewrite regex replacement [flag];', 'rewrite')).toEqual(['regex', 'replacement']);
    expect(positionalNames('map string $variable { ... }', 'map')).toEqual(['string', 'variable']);
    expect(positionalNames('listen port [default_server];', 'listen')).toEqual(['port']);
  });

  it('labels arguments of directives with two or more parameters', () => {
    const doc = parseNginx('http {\n  map $uri $new { default 0; }\n  server {\n    rewrite ^/old /new permanent;\n    add_header X-Frame-Options DENY;\n    listen 80;\n  }\n}\n', 'untitled:x');
    const labels = provideInlayHints(doc, getCatalog(), whole).map((h) => `${h.position.line}:${typeof h.label === 'string' ? h.label : ''}`);
    expect(labels).toEqual(['1:string:', '1:variable:', '3:regex:', '3:replacement:', '4:name:', '4:value:']);
  });

  it('shows the syntax with the active argument', () => {
    const doc = parseNginx('http {\n  server {\n    rewrite ^/a ', 'untitled:x');
    const help = provideSignatureHelp(doc, getCatalog(), { line: 2, character: 16 }, '    rewrite ^/a ');
    expect(help?.signatures[0].label).toBe('rewrite regex replacement [flag];');
    expect(help?.activeParameter).toBe(1);
  });

  it('does not show nginx signature help inside embedded Lua blocks', () => {
    const doc = parseNginx('http {\n  server {\n    location / {\n      content_by_lua_block {\n        return true\n      }\n    }\n  }\n}\n', 'untitled:x');
    expect(provideSignatureHelp(doc, getCatalog(), { line: 4, character: 19 }, '        return true')).toBeNull();
  });
});
