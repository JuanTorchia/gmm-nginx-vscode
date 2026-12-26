import * as fs from 'fs';
import * as path from 'path';
import { formatEdits, formatText } from '../../server/src/formatting/formatter';
import { FIXTURES } from '../helpers/lint';

const SPACES = { tabSize: 4, insertSpaces: true };

function allFixtures(dir = FIXTURES): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return allFixtures(full);
    return entry.name.endsWith('.pem') ? [] : [full];
  });
}

const squash = (text: string): string => text.replace(/\s+/g, '');

describe('formatter safety on every fixture', () => {
  it.each(allFixtures().map((file) => [path.relative(FIXTURES, file), file]))('%s', (_name, file) => {
    const original = fs.readFileSync(file, 'utf8');
    for (const options of [SPACES, { tabSize: 2, insertSpaces: true }, { tabSize: 4, insertSpaces: false }, { ...SPACES, alignValues: true }]) {
      const formatted = formatText(original, options);
      expect(formatted.split('\n')).toHaveLength(original.split('\n').length);
      expect(squash(formatted)).toBe(squash(original));
      expect(formatText(formatted, options)).toBe(formatted);
    }
  });
});

describe('Jinja templates', () => {
  it('ignores the braces of {{ }}, {% %} and {# #} in an Ansible template', () => {
    const original = fs.readFileSync(path.join(FIXTURES, 'ansible/roles/nginx/templates/vhost.conf.j2'), 'utf8');
    expect(formatText(original, { ...SPACES, jinja: true })).toBe(original);
    const flat = original.replace(/^ +/gm, '');
    expect(formatText(flat, { ...SPACES, jinja: true, alignValues: true })).toBe(formatText(original, { ...SPACES, jinja: true, alignValues: true }));
  });
});

describe('formatter', () => {
  it('indents by block depth and trims trailing whitespace', () => {
    const input = 'http {\nserver {   \n      listen 80;\n        location / {\nroot /x;\n}\n}\n}\n';
    expect(formatText(input, SPACES)).toBe(
      'http {\n    server {\n        listen 80;\n        location / {\n            root /x;\n        }\n    }\n}\n'
    );
  });

  it('keeps blank lines and comments, aligning standalone comments', () => {
    const input = 'server {\n\n# note\n      listen 80;   # keep   spacing\n\n\n}\n';
    expect(formatText(input, SPACES)).toBe('server {\n\n    # note\n    listen 80;   # keep   spacing\n\n\n}\n');
  });

  it('indents continuation lines one level deeper', () => {
    const input = "http {\nlog_format main '$a'\n'$b'\n'$c';\n}";
    expect(formatText(input, SPACES)).toBe("http {\n    log_format main '$a'\n        '$b'\n        '$c';\n}");
  });

  it('keeps aligned continuation lines aligned', () => {
    const input = "http {\n  log_format  main  '$remote_addr - $remote_user '\n                    '\"$request\" $status';\n}";
    const expected = "http {\n    log_format  main  '$remote_addr - $remote_user '\n                      '\"$request\" $status';\n}";
    expect(formatText(input, SPACES)).toBe(expected);
    expect(formatText(expected, SPACES)).toBe(expected);
    expect(formatText(expected, { tabSize: 4, insertSpaces: false })).toBe(expected.replace(/^ {4}/gm, '\t'));
  });

  it('keeps the alignment of tab-indented files', () => {
    const tabs = { tabSize: 4, insertSpaces: false };
    const input = "http {\n\tlog_format main '$a'\n\t                '$b';\n\tset $x\n\t\t\t\ty;\n}";
    expect(formatText(input, tabs)).toBe(input);
    expect(formatText(input, SPACES)).toBe(input.replace(/\t/g, '    '));
  });

  it('keeps a continuation aligned with a short directive', () => {
    const input = 'server {\n    if ($a =\n        b) {\n        return 204;\n    }\n    root\n    /x;\n}';
    const wide = { tabSize: 8, insertSpaces: true };
    expect(formatText('allow all\n      ;\nlisten 80\n       ssl;', wide)).toBe('allow all\n      ;\nlisten 80\n       ssl;');
    expect(formatText(input, SPACES)).toBe(input.replace('    /x', '        /x'));
  });

  it('leaves multi-line strings untouched', () => {
    const input = 'location / {\nreturn 200 "line one   \n   line two";\n}';
    expect(formatText(input, SPACES)).toBe('location / {\n    return 200 "line one   \n   line two";\n}');
  });

  it('leaves Lua code untouched but aligns its closing brace', () => {
    const input = 'location / {\ncontent_by_lua_block {\n  local t = {\n      a = 1 }\n      ngx.say("}")\n      }\n}';
    expect(formatText(input, SPACES)).toBe(
      'location / {\n    content_by_lua_block {\n  local t = {\n      a = 1 }\n      ngx.say("}")\n    }\n}'
    );
  });

  it('preserves Lua strings, comments, long brackets and opening-line whitespace while formatting nginx around them', () => {
    const openingString = 'location / {\ncontent_by_lua_block { local s = [[hello   \n  world]]\n}\nreturn 200 "ok";\n}';
    expect(formatText(openingString, SPACES)).toBe(
      'location / {\n    content_by_lua_block { local s = [[hello   \n  world]]\n    }\n    return 200 "ok";\n}'
    );

    const crlf = 'location / {\r\nset_by_lua_block $res {\r\n  local s = "foo \\\r\n }"\r\n  local l = [============[ } ]============]\r\n  return s .. l\r\n}\r\nreturn 200 $res;\r\n}';
    expect(formatText(crlf, SPACES)).toBe(
      'location / {\r\n    set_by_lua_block $res {\r\n  local s = "foo \\\r\n }"\r\n  local l = [============[ } ]============]\r\n  return s .. l\r\n    }\r\n    return 200 $res;\r\n}'
    );
  });

  it('never goes negative on unbalanced braces and keeps Allman braces aligned', () => {
    expect(formatText('}\n  listen 80;', SPACES)).toBe('}\nlisten 80;');
    expect(formatText('server\n{\nlisten 80;\n}', SPACES)).toBe('server\n{\n    listen 80;\n}');
  });

  it('preserves CRLF line endings', () => {
    expect(formatText('server {\r\nlisten 80;\r\n}\r\n', SPACES)).toBe('server {\r\n    listen 80;\r\n}\r\n');
  });

  it('returns one edit per changed line, never removing lines', () => {
    const edits = formatEdits('server {\nlisten 80;\n    root /x;\n}', SPACES);
    expect(edits).toEqual([
      { range: { start: { line: 1, character: 0 }, end: { line: 1, character: 10 } }, newText: '    listen 80;' },
    ]);
  });
});

describe('value alignment', () => {
  const ALIGN = { ...SPACES, alignValues: true };

  it('lines up map, geo and types values', () => {
    const text = 'map $uri $new {\n  default 0;\n  /old/page.html /new;\n  ~^/a  1;\n}\ntypes {\n text/html html;\n application/javascript js;\n}\n';
    expect(formatText(text, ALIGN)).toBe(
      'map $uri $new {\n    default        0;\n    /old/page.html /new;\n    ~^/a           1;\n}\ntypes {\n    text/html              html;\n    application/javascript js;\n}\n'
    );
  });

  it('leaves long keys, multi-line entries and other blocks alone', () => {
    const long = 'x'.repeat(50);
    const text = `map $a $b {\n    default 0;\n    one 1;\n    ${long} 2;\n    "two\nlines" 3;\n}\nserver {\n    listen   80;\n}\n`;
    const formatted = formatText(text, ALIGN);
    expect(formatted).toContain(`    ${long} 2;`);
    expect(formatted).toContain('    default 0;\n    one     1;');
    expect(formatted).toContain('    listen   80;');
  });

  it('is off unless asked for', () => {
    expect(formatText('map $a $b {\n    default 0;\n    one 1;\n}\n', SPACES)).toBe('map $a $b {\n    default 0;\n    one 1;\n}\n');
  });
});
