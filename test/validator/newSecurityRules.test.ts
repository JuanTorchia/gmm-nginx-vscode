import { Diagnostic, DiagnosticSeverity, DiagnosticTag } from 'vscode-languageserver-types';
import { DEFAULT_LINT_OPTIONS, LintOptions } from '../../server/src/validation/rules/shared';
import { codes, lint, lintFixture } from '../helpers/lint';
import { ADVISORIES, fixedVersionsText, isAffected, parseVersion } from '../../server/src/validation/cve/advisories';
import { versionFromOutput } from '../../server/src/nginxVersion';

const main = (body: string): string => `events {}\nhttp {\n${body}\n}\n`;
const server = (body: string): string => main(`server { listen 80; ${body} }`);
const only = (prefix: string, text: string, options: Partial<LintOptions> = {}): string[] =>
  codes(lint(text, options)).filter((code) => code.startsWith(prefix));
const messageOf = (d: Diagnostic): string => (typeof d.message === 'string' ? d.message : d.message.value);
const cve = (version: string): Partial<LintOptions> => ({ cve: { enabled: true, version } });

describe('sec-autoindex', () => {
  it('reports autoindex on for a whole server', () => {
    expect(only('sec-autoindex', server('autoindex on;'))).toEqual(['sec-autoindex']);
  });
  it('accepts a download location and off', () => {
    expect(only('sec-autoindex', server('autoindex off; location /pub/ { autoindex on; }'))).toEqual([]);
  });
});

describe('sec-cors-credentials', () => {
  it('reports a reflected origin with credentials', () => {
    const text = server('location /api/ { add_header Access-Control-Allow-Origin $http_origin; add_header Access-Control-Allow-Credentials true; }');
    const [d] = lint(text).filter((x) => x.code === 'sec-cors-credentials');
    expect(d).toMatchObject({ severity: DiagnosticSeverity.Warning });
    expect(messageOf(d!)).toContain('$http_origin');
  });
  it('reports * with credentials', () => {
    expect(only('sec-cors', server("add_header Access-Control-Allow-Origin '*'; add_header Access-Control-Allow-Credentials 'true';"))).toEqual(['sec-cors-credentials']);
  });
  it('accepts origins from a map or without credentials', () => {
    expect(only('sec-cors', server('add_header Access-Control-Allow-Origin $cors_origin; add_header Access-Control-Allow-Credentials true;'))).toEqual([]);
    expect(only('sec-cors', server('add_header Access-Control-Allow-Origin *;'))).toEqual([]);
  });
});

describe('sec-https-downgrade', () => {
  it('reports an HTTPS-only server redirecting to http://', () => {
    expect(only('sec-https', main('server { listen 443 ssl; return 301 http://example.com$request_uri; }'))).toEqual(['sec-https-downgrade']);
    expect(only('sec-https', main('server { listen 443 ssl; location /old { rewrite ^ http://example.com/new permanent; } }'))).toEqual(['sec-https-downgrade']);
  });
  it('accepts https targets and mixed servers', () => {
    expect(only('sec-https', main('server { listen 443 ssl; return 301 https://example.com$request_uri; }'))).toEqual([]);
    expect(only('sec-https', main('server { listen 80; listen 443 ssl; return 301 http://example.com; }'))).toEqual([]);
  });
});

describe('sec-stale-dns', () => {
  it('reports a host name resolved only at startup', () => {
    expect(only('sec-stale', server('location / { proxy_pass http://api.example.com:8080/; }'))).toEqual(['sec-stale-dns']);
  });
  it('accepts IPs, upstreams, single labels and variables', () => {
    for (const target of ['http://10.0.0.1:8080', 'http://[::1]:8080', 'http://backend', 'http://$api', 'http://app.internal']) {
      const text = main(`upstream app.internal { server 10.0.0.2; } server { listen 80; location / { proxy_pass ${target}; } }`);
      expect(only('sec-stale', text)).toEqual([]);
    }
  });
});

describe('sec-redos', () => {
  it('checks location, if, rewrite and map regexes', () => {
    expect(only('sec-redos', server('location ~ ^/(a+)+$ { return 404; }'))).toEqual(['sec-redos']);
    expect(only('sec-redos', server('if ($http_user_agent ~* "(\\w|\\d)*bot") { return 403; }'))).toEqual(['sec-redos']);
    expect(only('sec-redos', server('rewrite ^/(.*a)+x$ /y last;'))).toEqual(['sec-redos']);
    expect(only('sec-redos', main('map $uri $m { ~^/(\\d+\\s?)+$ 1; default 0; }'))).toEqual(['sec-redos']);
  });
  it('stays quiet on common patterns', () => {
    expect(only('sec-redos', server('location ~ \\.php$ { return 404; } location ~* ^/(images|css)/.+\\.(png|css)$ { expires 30d; }'))).toEqual([]);
  });
});

describe('unused-upstream', () => {
  it('reports an upstream no *_pass uses, faded', () => {
    const [d] = lint(main('upstream old { server 10.0.0.1; } upstream app { server 10.0.0.2; } server { listen 80; location / { proxy_pass http://app; } }'));
    expect(d).toMatchObject({ code: 'unused-upstream', severity: DiagnosticSeverity.Hint, tags: [DiagnosticTag.Unnecessary] });
  });
  it('stays quiet when other files or variables may use it', () => {
    expect(only('unused', main('upstream old { server 10.0.0.1; } include sites-enabled/*;'))).toEqual([]);
    expect(only('unused', main('upstream old { server 10.0.0.1; } server { listen 80; location / { proxy_pass http://$target; } }'))).toEqual([]);
    expect(only('unused', 'upstream old { server 10.0.0.1; }\n')).toEqual([]);
  });
});

describe('sec-cve', () => {
  const http2 = main('server { listen 443 ssl; http2 on; resolver 1.1.1.1; }');

  it('reports advisories on the directive that enables the feature', () => {
    const diagnostics = lint(http2, cve('1.24.0')).filter((d) => d.code === 'sec-cve');
    const http2Finding = diagnostics.find((d) => messageOf(d).includes('"http2"'));
    expect(http2Finding?.range.start.line).toBe(2);
    expect(diagnostics.some((d) => messageOf(d).includes('"resolver"'))).toBe(true);
    expect(diagnostics.some((d) => messageOf(d).includes('affect every config') && d.range.start.line === 0)).toBe(true);
  });

  it('is silent without a version, when off or on a fixed release', () => {
    expect(only('sec-cve', http2)).toEqual([]);
    expect(only('sec-cve', http2, { cve: { enabled: false, version: '1.24.0' } })).toEqual([]);
    expect(only('sec-cve', http2, cve('999.0.0'))).toEqual([]);
  });

  it('only lists feature advisories in fragments', () => {
    const fragment = 'server { listen 443 ssl; http2 on; }\n';
    const messages = lint(fragment, cve('1.24.0')).filter((d) => d.code === 'sec-cve').map((d) => messageOf(d));
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.some((m) => m.includes('affect every config'))).toBe(false);
  });

  it('honours the security switches', () => {
    expect(only('sec-cve', http2, { ...cve('1.24.0'), security: { ...DEFAULT_LINT_OPTIONS.security, disabledRules: ['sec-cve'] } })).toEqual([]);
  });

  it('matches versions against ranges and branch fixes', () => {
    const advisory = { title: 'x', cves: [], vulnerable: [['1.1.0', '1.27.3']], fixed: ['1.27.4', '1.26.3'] };
    expect(isAffected(parseVersion('1.26.2')!, advisory)).toBe(true);
    expect(isAffected(parseVersion('1.26.3')!, advisory)).toBe(false);
    expect(isAffected(parseVersion('1.27.4')!, advisory)).toBe(false);
    expect(isAffected(parseVersion('1.28.0')!, advisory)).toBe(false);
    expect(isAffected(parseVersion('1.0.9')!, advisory)).toBe(false);
    expect(fixedVersionsText([advisory])).toBe('1.27.4+ or 1.26.3+');
  });

  it('bundles the nginx.org advisories without Windows-only ones', () => {
    expect(ADVISORIES.length).toBeGreaterThan(60);
    expect(ADVISORIES.some((a) => a.title.includes('Windows'))).toBe(false);
  });

  it('reads the version nginx -v prints', () => {
    expect(versionFromOutput('nginx version: nginx/1.26.2 (Ubuntu)\n')).toBe('1.26.2');
    expect(versionFromOutput('nginx version: openresty/1.25.3.2\n')).toBe('1.25.3');
    expect(versionFromOutput('bash: nginx: command not found')).toBeUndefined();
  });

  it('keeps the fixtures quiet without a version', () => {
    expect(codes(lintFixture('kitchen-sink.conf', { missingCertificates: false })).filter((c) => c === 'sec-cve')).toEqual([]);
  });
});
