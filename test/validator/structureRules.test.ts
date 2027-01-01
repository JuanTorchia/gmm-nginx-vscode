import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { codes, fixturePath, lint } from '../helpers/lint';

interface Case {
  readonly name: string;
  readonly config: string;
  readonly code?: string;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const CASES = require('../helpers/structure-cases.cjs') as readonly Case[];
const RULES = new Set(CASES.flatMap(({ code }) => code ?? []));
const structure = (...args: Parameters<typeof lint>): string[] => codes(lint(...args)).filter((code) => RULES.has(code));
const main = (body: string): string => `events {}\nhttp {\n${body}\n}\n`;

describe('configs nginx -t rejects', () => {
  it.each(CASES.filter(({ code }) => code).map((entry) => [`${entry.code!}: ${entry.name}`, entry] as const))('%s', (_label, { config, code }) => {
    expect(structure(config)).toEqual([code]);
  });
});

describe('configs nginx -t accepts', () => {
  it.each(CASES.filter(({ code }) => !code).map(({ name, config }) => [name, config] as const))('%s', (_name, config) => {
    expect(structure(config)).toEqual([]);
  });
});

describe('messages and ranges', () => {
  it('points at the repetition and names the line of the first one', () => {
    const [found] = lint(main('server {\nlocation /a {}\nlocation /a {}\n}'));
    expect(found).toMatchObject({
      message: 'Duplicate location "/a": it is already defined on line 4.',
      severity: DiagnosticSeverity.Error,
      range: { start: { line: 4, character: 9 }, end: { line: 4, character: 11 } },
    });
  });

  it('underlines only the unknown variable, as a warning', () => {
    const [found] = lint(main('server { return 200 "a $hots"; }'));
    expect(found).toMatchObject({ severity: DiagnosticSeverity.Warning, range: { start: { line: 2, character: 23 }, end: { line: 2, character: 28 } } });
  });

  it('can be silenced on one line', () => {
    expect(structure(main('server {\n# gmm-lint-disable-next-line unknown-variable\nreturn 200 $from_module;\n}'))).toEqual([]);
  });
});

describe('files that are only part of a configuration', () => {
  it('reports what is wrong wherever the fragment is included', () => {
    expect(structure('location /a {}\nlocation /a {}\n')).toEqual(['duplicate-location']);
    expect(structure('gzip on;\ngzip off;\n')).toEqual(['duplicate-directive']);
    expect(structure('server { location ~ a { proxy_pass http://b/x; } }')).toEqual(['proxy-pass-uri']);
  });

  it('does not guess the block a fragment goes in', () => {
    expect(structure('proxy_pass http://backend/x;\nlocation /b {}\nlocation @c {}\n')).toEqual([]);
  });

  it('does not look for names that may be defined elsewhere', () => {
    const body = 'server {\nlimit_req zone=elsewhere;\naccess_log /tmp/a.log elsewhere;\nreturn 200 $elsewhere;\n}';
    expect(structure(body)).toEqual([]);
    expect(structure(main(body))).toHaveLength(3);
    for (const unseen of ['include conf.d/*.conf;', 'include missing.conf;', 'lua_shared_dict a 1m;', 'my_module on;']) {
      expect(structure(main(`${unseen}\n${body}`))).toEqual([]);
    }
  });

  it('does not check variables when a module is loaded', () => {
    expect(structure(`load_module modules/custom.so;\n${main('server { return 200 $from_module; }')}`)).toEqual([]);
  });

  it('keeps checking when only mime.types or *_params are out of sight', () => {
    expect(structure(main('include /etc/nginx/mime.types;\nserver { return 200 $nope; }'))).toEqual(['unknown-variable']);
  });
});

describe('includes', () => {
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-nginx-includes-'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const lintWith = (included: string, body: string): string[] => {
    fs.writeFileSync(path.join(root, 'names.conf'), included);
    return structure(main(`include names.conf;\n${body}`), {}, path.join(root, 'nginx.conf'), undefined, [root]);
  };
  const body = 'server {\nlimit_req zone=req;\naccess_log /tmp/a.log short;\nreturn 200 $mapped;\n}';

  it('finds names defined in an included file', () => {
    expect(lintWith('map $uri $mapped { default 1; }\nlog_format short $uri;\nlimit_req_zone $uri zone=req:1m rate=1r/s;\n', body)).toEqual([]);
  });

  it('reports names that no file defines', () => {
    expect(lintWith('gzip on;\n', body)).toEqual(['unknown-zone', 'unknown-log-format', 'unknown-variable']);
  });

  it('stops when an included file includes a mask, uses another module or does not parse', () => {
    for (const included of ['include extra/*.conf;\n', 'more_set_headers "a: b";\n', 'map $uri $mapped {\n']) expect(lintWith(included, body)).toEqual([]);
  });

  it('survives files that include each other', () => {
    expect(lintWith('include names.conf;\n', body)).toHaveLength(3);
  });
});

describe('templates and unfinished files', () => {
  it('accepts both branches of a Jinja condition', () => {
    const text = 'server {\n{% if tls %}\nlisten 443 default_server;\nroot /a;\n{% else %}\nlisten 443 default_server;\nroot /b;\n{% endif %}\n}\n';
    expect(structure(text, {}, fixturePath('site.conf.j2'))).toEqual([]);
  });

  it('leaves envsubst placeholders alone', () => {
    expect(structure(main('server { return 200 "$APP_NAME ${app_name}"; }'), {}, fixturePath('nginx.conf.template'))).toEqual([]);
    expect(structure(main('server { listen ${PORT}; return 200 $APP_NAME; }'))).toEqual([]);
  });

  it('waits until the braces balance', () => {
    expect(structure(main('server {\nlocation /a {\nlocation /b {}\n}'))).toEqual([]);
  });
});
