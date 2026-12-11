import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { provideQuickFixes } from '../../server/src/codeactions/quickFixProvider';
import { readReferencedFile } from '../../server/src/navigation/workspaceFiles';
import { DEFAULT_LINT_OPTIONS, LintOptions, QuickFix, TLS_RULE_IDS, TlsLintOptions } from '../../server/src/validation/rules/shared';
import { codes, describe_, fixturePath, lint, lintFixture } from '../helpers/lint';

const main = (body: string): string => `events {}\nhttp {\n${body}\n}\n`;
const tls = (overrides: Partial<TlsLintOptions>): Partial<LintOptions> => ({ tls: { ...DEFAULT_LINT_OPTIONS.tls, ...overrides } });
const modern = tls({ profile: 'modern' });
const HSTS = 'add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;';
const tlsServer = (body: string): string => main(`server { listen 443 ssl; ${body} }`);
const only = (diagnostics: Diagnostic[], code: string): Diagnostic[] => diagnostics.filter((d) => d.code === code);

describe('Mozilla generator output is clean under its own profile', () => {
  it.each([
    ['mozilla/intermediate.conf', 'intermediate'],
    ['mozilla/intermediate-nginx-1.22.conf', 'intermediate'],
    ['mozilla/modern.conf', 'modern'],
  ] as const)('%s', (fixture, profile) => {
    expect(describe_(lintFixture(fixture, { missingCertificates: false, ...tls({ profile }) }))).toEqual([]);
  });

  it('flags only the protocols of an intermediate config under modern', () => {
    expect(codes(lintFixture('mozilla/intermediate.conf', { missingCertificates: false, ...modern }))).toEqual(['tls-protocol-not-in-profile']);
  });

  it('reports the TLS defaults of the Debian package', () => {
    expect(codes(lintFixture('debian/nginx.conf'))).toEqual(['tls-weak-protocol', 'tls-prefer-server-ciphers']);
  });
});

describe('protocols', () => {
  it('warns about deprecated protocols with a quick fix to the profile', () => {
    const [d] = lint(main('ssl_protocols TLSv1 TLSv1.1 TLSv1.2;'));
    expect(d).toMatchObject({ code: 'tls-weak-protocol', severity: DiagnosticSeverity.Warning });
    expect(d!.message).toBe('TLSv1 and TLSv1.1 are deprecated (RFC 8996). The Mozilla intermediate profile (guideline 6.0) allows TLSv1.2 TLSv1.3.');
    const fix = d!.data as QuickFix;
    expect(fix.newText).toBe('TLSv1.2 TLSv1.3');
    expect(fix.range).toEqual({ start: { line: 2, character: 14 }, end: { line: 2, character: 35 } });
  });

  it('reports protocols outside the profile as information', () => {
    const diagnostics = lint(main('ssl_protocols TLSv1.2 TLSv1.3;'), modern);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ code: 'tls-protocol-not-in-profile', severity: DiagnosticSeverity.Information });
    expect((diagnostics[0].data as QuickFix).newText).toBe('TLSv1.3');
  });

  it('checks stream and include fragments too', () => {
    expect(codes(lint('events {}\nstream { ssl_protocols SSLv3 TLSv1.2; }'))).toEqual(['tls-weak-protocol']);
    expect(codes(lint('ssl_protocols TLSv1.1 TLSv1.2;'))).toEqual(['tls-weak-protocol']);
  });

  it('leaves client-side protocols alone', () => {
    expect(lint(main('server { location / { proxy_pass https://a; proxy_ssl_protocols TLSv1 TLSv1.2; } }'))).toEqual([]);
  });
});

describe('ciphers', () => {
  it('names each weak cipher and why', () => {
    const diagnostics = lint(main('ssl_ciphers RC4-SHA:DES-CBC3-SHA:EXP-RC4-MD5:NULL-SHA:ECDHE-RSA-AES128-SHA:!aNULL:-MD5;'));
    const [weak] = only(diagnostics, 'tls-weak-cipher');
    expect(weak.severity).toBe(DiagnosticSeverity.Warning);
    expect(weak.message).toBe(
      'Weak ciphers enabled: RC4-SHA (RC4), DES-CBC3-SHA (3DES/DES), EXP-RC4-MD5 (EXPORT), NULL-SHA (NULL (no encryption or no authentication)), ECDHE-RSA-AES128-SHA (CBC with SHA-1).'
    );
    expect(only(diagnostics, 'tls-cipher-not-in-profile')).toEqual([]);
  });

  it('flags keywords that pull in weak suites and lists the rest as outside the profile', () => {
    const diagnostics = lint(main("ssl_ciphers 'HIGH:MEDIUM:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-SHA256:!aNULL';"));
    expect(codes(diagnostics)).toEqual(['tls-weak-cipher', 'tls-cipher-not-in-profile']);
    expect(diagnostics[1].message).toContain('Not in the Mozilla intermediate profile (guideline 6.0): HIGH, ECDHE-RSA-AES128-SHA256.');
  });

  it('does not compare TLS 1.2 ciphers with the TLS 1.3-only modern profile', () => {
    expect(lint(main('ssl_ciphers ECDHE-RSA-AES128-SHA256;'), modern)).toEqual([]);
    expect(codes(lint(main('ssl_ciphers AES128-SHA;'), modern))).toEqual(['tls-weak-cipher']);
  });

  it('checks TLS 1.3 ciphersuites set with ssl_conf_command', () => {
    const [d] = lint(main('ssl_conf_command Ciphersuites TLS_AES_128_CCM_8_SHA256:TLS_AES_256_GCM_SHA384;'));
    expect(d).toMatchObject({ code: 'tls-cipher-not-in-profile' });
    expect(d!.message).toContain('TLS_AES_128_CCM_8_SHA256');
    expect(lint(main('ssl_conf_command Options PrioritizeChaCha;'))).toEqual([]);
  });
});

describe('ssl_prefer_server_ciphers', () => {
  it('suggests the client order of the profile', () => {
    const [d] = lint(main('ssl_prefer_server_ciphers on;'));
    expect(d).toMatchObject({ code: 'tls-prefer-server-ciphers', severity: DiagnosticSeverity.Information });
    expect(d!.data).toMatchObject({ newText: 'off' });
    expect(lint(main('ssl_prefer_server_ciphers off;'))).toEqual([]);
  });
});

describe('HSTS', () => {
  it('reports an HTTPS server without Strict-Transport-Security', () => {
    const [d] = lint(tlsServer('add_header X-Frame-Options DENY;'));
    expect(d).toMatchObject({ code: 'tls-hsts-missing', severity: DiagnosticSeverity.Information });
    expect(d!.range.start).toEqual({ line: 2, character: 0 });
  });

  it('accepts HSTS set in the server, inherited from http or set with more_set_headers', () => {
    expect(lint(tlsServer(HSTS))).toEqual([]);
    expect(lint(main(`${HSTS}\nserver { listen 443 ssl; }`))).toEqual([]);
    expect(lint(tlsServer("more_set_headers 'Strict-Transport-Security: max-age=63072000';"))).toEqual([]);
  });

  it('follows add_header inheritance: a server with its own headers drops the http ones', () => {
    expect(codes(lint(main(`${HSTS}\nserver { listen 443 ssl; add_header X-A b; }`)))).toEqual(['tls-hsts-missing']);
  });

  it('reports a location whose add_header drops the server HSTS header', () => {
    const [d] = lint(tlsServer(`${HSTS} location /a { location /a/b { add_header Cache-Control no-store; } } location /c { add_header X-B c; ${HSTS} }`));
    expect(d!.message).toContain('add_header in this location replaces the inherited headers');
    expect(lint(tlsServer(`${HSTS} location /a { add_header X-B c; include hsts.conf; }`))).toEqual([]);
  });

  it('ignores plain HTTP servers, includes and servers of a fragment', () => {
    expect(lint(main('server { listen 80; }'))).toEqual([]);
    expect(lint(tlsServer('include snippets/hsts.conf;'))).toEqual([]);
    expect(lint(main('server { listen 443 ssl default_server; ssl_reject_handshake on; }'))).toEqual([]);
    expect(lint('server { listen 443 ssl; server_name a; }')).toEqual([]);
    expect(lint(main('include headers.conf;\nserver { listen 443 ssl; }'))).toEqual([]);
    expect(codes(lint('server { listen 443 quic; add_header X-A b; }'))).toEqual(['tls-hsts-missing']);
  });

  it('reports a short max-age with a fix for the number', () => {
    const text = main('add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;');
    const [d] = lint(text);
    expect(d).toMatchObject({ code: 'tls-hsts-short-max-age' });
    const fix = d!.data as QuickFix;
    const line = text.split('\n')[2];
    expect(line.slice(fix.range.start.character, fix.range.end.character)).toBe('31536000');
    expect(fix.newText).toBe('63072000');
  });
});

describe('OCSP stapling', () => {
  it('warns when stapling has no resolver', () => {
    const [d] = lint(tlsServer(`${HSTS} ssl_stapling on;`));
    expect(d).toMatchObject({ code: 'tls-ocsp-no-resolver', severity: DiagnosticSeverity.Warning });
  });

  it('accepts a resolver at any enclosing level or in every server, a stapling file or an IP responder', () => {
    expect(lint(main(`resolver 127.0.0.1;\nserver { listen 443 ssl; ${HSTS} ssl_stapling on; }`))).toEqual([]);
    expect(lint(main(`ssl_stapling on;\nserver { listen 443 ssl; ${HSTS} resolver 1.1.1.1; }`))).toEqual([]);
    expect(lint(tlsServer(`${HSTS} ssl_stapling on; ssl_stapling_file /x.der;`))).toEqual([]);
    expect(lint(tlsServer(`${HSTS} ssl_stapling on; ssl_stapling_responder http://[2001:db8::1]:8080/;`))).toEqual([]);
    expect(codes(lint(tlsServer(`${HSTS} ssl_stapling on; ssl_stapling_responder http://ocsp.example.com/;`)))).toEqual(['tls-ocsp-no-resolver']);
  });

  it('stays silent when the resolver may come from elsewhere', () => {
    expect(lint(main(`include resolver.conf;\nserver { listen 443 ssl; ${HSTS} ssl_stapling on; }`))).toEqual([]);
    expect(lint('server { listen 443 ssl; ssl_stapling on; }')).toEqual([]);
    expect(lint(main('ssl_stapling off;'))).toEqual([]);
  });
});

describe('DH parameters', () => {
  const lintAt = (body: string): Diagnostic[] => lint(main(body), {}, fixturePath('tls/nginx.conf'));

  it('reads the size from a PEM file in the workspace', () => {
    const [d] = lintAt('ssl_dhparam dh-weak.pem;');
    expect(d).toMatchObject({ code: 'tls-weak-dhparam', severity: DiagnosticSeverity.Warning });
    expect(d!.message).toContain('1024 bits');
    expect(lintAt('ssl_dhparam ffdhe2048.pem;')).toEqual([]);
    expect(lintAt('ssl_dhparam x942-2048.pem;')).toEqual([]);
  });

  it('falls back to the size in the file name', () => {
    expect(codes(lintAt('ssl_dhparam /etc/ssl/dhparam1024.pem;'))).toEqual(['tls-weak-dhparam']);
    expect(lintAt('ssl_dhparam /etc/ssl/dhparam4096.pem;')).toEqual([]);
    expect(lintAt('ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;')).toEqual([]);
  });

  it('never reads files outside the workspace', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-tls-'));
    try {
      const file = path.join(outside, 'dh.pem');
      fs.copyFileSync(fixturePath('tls/dh-weak.pem'), file);
      expect(readReferencedFile(file, [fixturePath('tls')])).toBeUndefined();
      expect(readReferencedFile(file, [outside])).toContain('DH PARAMETERS');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('session tickets', () => {
  it('reports static ticket keys', () => {
    expect(codes(lint(main('ssl_session_ticket_key current.key;')))).toEqual(['tls-session-tickets']);
    expect(lint(main('ssl_session_tickets off;'))).toEqual([]);
  });
});

describe('switches and suppression', () => {
  const weak = main('ssl_protocols TLSv1 TLSv1.2;\nssl_prefer_server_ciphers on;');

  it('turns the whole lint or single rules off', () => {
    expect(lint(weak, tls({ enabled: false }))).toEqual([]);
    expect(codes(lint(weak, tls({ disabledRules: ['tls-weak-protocol'] })))).toEqual(['tls-prefer-server-ciphers']);
  });

  it('honors disable-next-line and disable-line comments', () => {
    expect(codes(lint(main('# gmm-lint-disable-next-line tls-weak-protocol\nssl_protocols TLSv1 TLSv1.2;\nssl_prefer_server_ciphers on;')))).toEqual(['tls-prefer-server-ciphers']);
    expect(lint(main('ssl_prefer_server_ciphers on; # gmm-lint-disable-line'))).toEqual([]);
    expect(codes(lint(main('ssl_prefer_server_ciphers on; # gmm-lint-disable-line tls-weak-cipher')))).toEqual(['tls-prefer-server-ciphers']);
    expect(lint(main('# gmm-lint-disable-next-line tls-weak-protocol, tls-protocol-not-in-profile\nssl_protocols TLSv1 TLSv1.2;'), modern)).toEqual([]);
  });

  it('lists every rule ID of the shared contract', () => {
    expect(TLS_RULE_IDS).toEqual([
      'tls-weak-protocol',
      'tls-protocol-not-in-profile',
      'tls-weak-cipher',
      'tls-cipher-not-in-profile',
      'tls-hsts-missing',
      'tls-hsts-short-max-age',
      'tls-ocsp-no-resolver',
      'tls-prefer-server-ciphers',
      'tls-weak-dhparam',
      'tls-session-tickets',
    ]);
  });
});

describe('quick fixes', () => {
  it('turns diagnostic data into workspace edits', () => {
    const diagnostics = lint(main('ssl_protocols TLSv1 TLSv1.2;\nlisten 80;')).filter((d) => d.data !== undefined);
    const [action] = provideQuickFixes('file:///a.conf', diagnostics);
    expect(action).toMatchObject({ title: 'Use the intermediate profile protocols: TLSv1.2 TLSv1.3', kind: 'quickfix', isPreferred: true });
    expect(action.edit!.changes!['file:///a.conf']).toEqual([{ range: (diagnostics[0].data as QuickFix).range, newText: 'TLSv1.2 TLSv1.3' }]);
    expect(provideQuickFixes('file:///a.conf', [{ ...diagnostics[0], source: 'other' }])).toEqual([]);
  });
});

describe('envsubst templates', () => {
  it('skips placeholders whose value is only known when the container starts', () => {
    expect(describe_(lintFixture('docker/templates/default.conf.template', { missingCertificates: false }))).toEqual([]);
  });

  it('skips Jinja expressions of Ansible templates', () => {
    expect(describe_(lintFixture('ansible/roles/nginx/templates/vhost.conf.j2', { missingCertificates: false }))).toEqual([]);
  });

  it('still checks literal values in a Jinja template', () => {
    const text = main(`server { listen {{ port }} ssl; ${HSTS} ssl_protocols TLSv1 TLSv1.2; ssl_ciphers {{ ciphers }}; }`);
    expect(codes(lint(text, {}, fixturePath('ansible/site.conf.j2')))).toEqual(['tls-weak-protocol']);
  });

  it('still checks literal values in a template', () => {
    expect(codes(lint(main(`server { listen \${PORT} ssl; ${HSTS} ssl_protocols TLSv1 TLSv1.2; ssl_ciphers \${CIPHERS}; }`)))).toEqual(['tls-weak-protocol']);
  });
});
