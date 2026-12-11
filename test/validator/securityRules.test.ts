import * as fs from 'fs';
import * as path from 'path';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { DEFAULT_LINT_OPTIONS, LintOptions, SECURITY_RULE_IDS, SecurityLintOptions } from '../../server/src/validation/rules/shared';
import { codes, describe_, lint, lintFixture } from '../helpers/lint';

const main = (body: string): string => `events {}\nhttp {\n${body}\n}\n`;
const server = (body: string): string => main(`server { listen 80; ${body} }`);
const security = (overrides: Partial<SecurityLintOptions>): Partial<LintOptions> => ({ security: { ...DEFAULT_LINT_OPTIONS.security, ...overrides } });
const sec = (diagnostics: Diagnostic[]): string[] => codes(diagnostics).filter((code) => code.startsWith('sec-'));

describe('valid configs stay quiet', () => {
  it.each([
    'debian/nginx.conf',
    'debian/sites-available/default',
    'debian/sites-available/app.example.com',
    'debian/sites-available/php.example.com',
    'debian/conf.d/performance.conf',
    'docker/default.conf',
    'docker/spa.conf',
    'docker/templates/default.conf.template',
    'ansible/roles/nginx/templates/vhost.conf.j2',
    'stream/nginx.conf',
    'openresty.conf',
    'kitchen-sink.conf',
    'mozilla/intermediate.conf',
  ])('%s', (fixture) => {
    expect(sec(lintFixture(fixture, { missingCertificates: false }))).toEqual([]);
  });
});

describe('alias traversal', () => {
  it('warns when the location lacks the trailing slash its alias has', () => {
    const [d] = lint(server('location /static { alias /var/www/static/; }'));
    expect(d).toMatchObject({ code: 'sec-alias-traversal', severity: DiagnosticSeverity.Warning });
    expect(d!.range.start).toEqual({ line: 2, character: 29 });
    expect(d!.message).toContain('"/static../"');
  });

  it('checks ^~ locations too', () => {
    expect(sec(lint(server('location ^~ /img { alias /data/img/; }')))).toEqual(['sec-alias-traversal']);
  });

  it('accepts matching slashes, regex and exact locations', () => {
    for (const body of [
      'location /static/ { alias /var/www/static/; }',
      'location /static { alias /var/www/static; }',
      'location = /favicon.ico { alias /var/www/icons/; }',
      'location ~ ^/img/(.*)$ { alias /data/img/$1; }',
      'location /files { alias $files_root/; }',
    ]) {
      expect(sec(lint(server(body)))).toEqual([]);
    }
  });
});

describe('add_header inheritance', () => {
  const headers = 'add_header X-Frame-Options DENY; add_header X-Content-Type-Options nosniff;';

  it('reports the headers a nested block drops', () => {
    const [d] = lint(server(`${headers} location /assets/ { add_header Cache-Control public; }`));
    expect(d).toMatchObject({ code: 'sec-add-header-inheritance', severity: DiagnosticSeverity.Information });
    expect(d!.message).toContain('lose X-Frame-Options, X-Content-Type-Options');
  });

  it('follows inheritance through levels without add_header', () => {
    expect(sec(lint(main(`${headers} server { listen 80; location / { add_header Cache-Control no-store; } }`)))).toEqual(['sec-add-header-inheritance']);
  });

  it('accepts repeated headers, merge mode, includes and HSTS-only losses', () => {
    for (const body of [
      `${headers} location / { add_header Cache-Control public; ${headers} }`,
      `${headers} add_header_inherit merge; location / { add_header Cache-Control public; }`,
      `${headers} location / { add_header_inherit off; add_header Cache-Control public; }`,
      `${headers} location / { include snippets/headers.conf; add_header Cache-Control public; }`,
      `include snippets/headers.conf; location / { add_header Cache-Control public; }`,
      `add_header Strict-Transport-Security "max-age=63072000" always; location / { add_header Cache-Control public; }`,
      `${headers} location / { if ($request_method = OPTIONS) { add_header Access-Control-Allow-Origin *; return 204; } }`,
    ]) {
      expect(sec(lint(server(body)))).toEqual([]);
    }
  });
});

describe('host spoofing', () => {
  it('warns when proxy_pass picks the upstream from a client header', () => {
    for (const target of ['http://$host', 'http://$http_host/api', 'https://${http_x_forwarded_host}']) {
      const [d] = lint(server(`location / { proxy_pass ${target}; }`));
      expect(d).toMatchObject({ code: 'sec-host-spoofing', severity: DiagnosticSeverity.Warning });
    }
  });

  it('reports redirects that copy $http_host', () => {
    expect(sec(lint(server('return 301 https://$http_host$request_uri;')))).toEqual(['sec-host-spoofing']);
    expect(sec(lint(server('rewrite ^ https://$http_host$request_uri permanent;')))).toEqual(['sec-host-spoofing']);
  });

  it('accepts the usual $host redirect and fixed upstreams', () => {
    expect(sec(lint(server('return 301 https://$host$request_uri; location / { proxy_pass http://app; proxy_set_header Host $host; }')))).toEqual([]);
    expect(sec(lint(server('location / { proxy_pass http://127.0.0.1:8080$request_uri; }')))).toEqual([]);
  });
});

describe('single-directive checks', () => {
  it('reports server_tokens on', () => {
    expect(sec(lint(main('server_tokens on;')))).toEqual(['sec-server-tokens']);
    expect(sec(lint(main('server_tokens off;')))).toEqual([]);
  });

  it('reports valid_referers none', () => {
    expect(sec(lint(server('location /img/ { valid_referers none blocked example.com; if ($invalid_referer) { return 403; } }')))).toEqual(['sec-valid-referers-none']);
    expect(sec(lint(server('location /img/ { valid_referers blocked example.com; if ($invalid_referer) { return 403; } }')))).toEqual([]);
  });

  it('reports add_header Content-Type', () => {
    expect(sec(lint(server('location /feed { add_header Content-Type application/rss+xml; }')))).toEqual(['sec-add-header-content-type']);
    expect(sec(lint(server('location /feed { default_type application/rss+xml; }')))).toEqual([]);
  });
});

describe('if in location', () => {
  it('reports an if that does more than return or rewrite … last', () => {
    expect(sec(lint(server('location / { if ($arg_debug) { set $x 1; proxy_pass http://debug; } proxy_pass http://app; }')))).toEqual(['sec-if-in-location']);
  });

  it('accepts return, rewrite … last and if in server', () => {
    for (const body of [
      'location / { if ($bad) { return 403; } }',
      'location / { if ($request_method = OPTIONS) { add_header Allow "GET"; return 204; } }',
      'location / { if (!-e $request_filename) { rewrite ^ /index.php last; } }',
      'if ($host = old.example.com) { set $redirect 1; }',
    ]) {
      expect(sec(lint(server(body)))).toEqual([]);
    }
  });
});

describe('allow without deny all', () => {
  it('warns once per level', () => {
    const diagnostics = lint(server('location /admin { allow 10.0.0.0/8; allow 192.168.0.0/16; }'));
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ code: 'sec-allow-without-deny', severity: DiagnosticSeverity.Warning });
  });

  it('checks stream too', () => {
    expect(sec(lint('events {}\nstream { server { listen 5432; allow 10.0.0.1; proxy_pass db:5432; } }'))).toEqual(['sec-allow-without-deny']);
  });

  it('accepts deny all, includes and fragments', () => {
    expect(sec(lint(server('location /admin { allow 10.0.0.0/8; deny all; }')))).toEqual([]);
    expect(sec(lint(server('location /admin { allow 10.0.0.0/8; include deny.conf; }')))).toEqual([]);
    expect(sec(lint('allow 10.0.0.1;\nallow 10.0.0.2;\n'))).toEqual([]);
  });
});

describe('default_server', () => {
  it('reports servers sharing a port without a default', () => {
    const diagnostics = lint(main('server { listen 80; server_name a.example; }\nserver { listen 80; server_name b.example; }'));
    expect(sec(diagnostics)).toEqual(['sec-no-default-server']);
    expect(diagnostics[0].range.start.line).toBe(2);
  });

  it('accepts a default, separate ports, a single server and includes', () => {
    for (const body of [
      'server { listen 80 default_server; return 444; }\nserver { listen 80; server_name a.example; }',
      'server { listen 80; server_name a.example; }\nserver { listen 8080; server_name b.example; }',
      'server { listen 80; server_name a.example; }',
      'server { listen 80; server_name a.example; }\ninclude sites-enabled/*;',
      'server { listen 80; server_name a.example; }\nserver { listen 80; include listen-default.conf; }',
    ]) {
      expect(sec(lint(main(body)))).toEqual([]);
    }
  });
});

describe('unanchored location regex', () => {
  it('reports an extension match that reaches a backend', () => {
    const [d] = lint(server('location ~ \\.php { fastcgi_pass unix:/run/php.sock; }'));
    expect(d).toMatchObject({ code: 'sec-unanchored-regex', severity: DiagnosticSeverity.Information });
    expect(d!.message).toContain('/uploads/image.php.png');
    expect(sec(lint(server('location ~* \\.(php|phtml) { proxy_pass http://php; }')))).toEqual(['sec-unanchored-regex']);
  });

  it('accepts anchored patterns and blocks that serve no backend', () => {
    for (const body of [
      'location ~ \\.php$ { fastcgi_pass unix:/run/php.sock; }',
      'location ~ \\.php(/|$) { fastcgi_pass unix:/run/php.sock; }',
      'location ~ /\\.ht { deny all; }',
    ]) {
      expect(sec(lint(server(body)))).toEqual([]);
    }
  });
});

describe('settings and suppression', () => {
  const risky = server('location /static { alias /var/www/static/; }');

  it('turns the whole lint off', () => {
    expect(sec(lint(risky, security({ enabled: false })))).toEqual([]);
  });

  it('skips disabled rules', () => {
    expect(sec(lint(risky, security({ disabledRules: ['sec-alias-traversal'] })))).toEqual([]);
  });

  it('honors gmm-lint-disable comments', () => {
    expect(sec(lint(main('# gmm-lint-disable-next-line sec-server-tokens\nserver_tokens on;')))).toEqual([]);
    expect(sec(lint(main('server_tokens on; # gmm-lint-disable-line')))).toEqual([]);
    expect(sec(lint(main('server_tokens on; # gmm-lint-disable-line tls-weak-protocol')))).toEqual(['sec-server-tokens']);
  });

  it('lists every rule in the settings schema and the docs', () => {
    const root = path.resolve(__dirname, '../..');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { items: { enum: string[] } }> } };
    };
    expect(manifest.contributes.configuration.properties['nginx.security.lint.disabledRules'].items.enum).toEqual(SECURITY_RULE_IDS);
    const docs = fs.readFileSync(path.join(root, 'docs/security-lint.md'), 'utf8');
    for (const id of SECURITY_RULE_IDS) expect(docs).toContain(`\`${id}\``);
  });
});

it('describes findings readably', () => {
  expect(describe_(lint(main('server_tokens on;')))[0]).toMatch(/^3:15 \[sec-server-tokens\]/);
});
