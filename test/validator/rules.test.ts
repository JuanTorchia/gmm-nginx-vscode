import * as path from 'path';
import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { provideQuickFixes } from '../../server/src/codeactions/quickFixProvider';
import { codes, fixturePath, lint, lintFixture } from '../helpers/lint';

const main = (body: string): string => `events {}\nhttp {\n${body}\n}\n`;

describe('unknown directives', () => {
  it('warns about a misspelled directive', () => {
    const [d] = lint(main('server { lisen 80; }'));
    expect(d).toMatchObject({ code: 'unknown-directive', severity: DiagnosticSeverity.Warning });
    expect(d!.message).toContain('"lisen"');
  });

  it('honors the switch, the ignore list and third-party modules', () => {
    expect(lint(main('server { lisen 80; }'), { unknownDirectives: false })).toEqual([]);
    expect(lint(main('server { lisen 80; }'), { ignoredDirectives: ['lisen'] })).toEqual([]);
    expect(lint(main('server { more_set_headers "A: b"; brotli on; }'))).toEqual([]);
  });

  it('does not check the inside of an unknown block', () => {
    expect(codes(lint(main('custom_block { whatever 1 2 3; }')))).toEqual(['unknown-directive']);
  });
});

describe('context', () => {
  it('rejects a directive outside its context', () => {
    const [d] = lint(main('proxy_pass http://a;'));
    expect(d).toMatchObject({ code: 'not-allowed-here', severity: DiagnosticSeverity.Error });
    expect(d!.message).toContain('Allowed in: http location, http if in location, http limit_except');
  });

  it('rejects http directives in stream and main-only directives in http', () => {
    expect(codes(lint('events {}\nstream { server { listen 1; root /x; } }'))).toEqual(['not-allowed-here']);
    expect(codes(lint(main('worker_processes 2;')))).toEqual(['not-allowed-here']);
  });

  it('accepts directives in if blocks', () => {
    expect(lint(main('server { location / { if ($a) { set $b 1; return 404; } } }'))).toEqual([]);
  });

  it('skips context checks at the top level of include fragments', () => {
    expect(lint('ssl_protocols TLSv1.3;\nlocation / { root /x; }')).toEqual([]);
  });
});

describe('arguments and blocks', () => {
  it('reports too few and too many arguments', () => {
    expect(codes(lint(main('server { listen; }')))).toEqual(['argument-count']);
    const [d] = lint(main('server { root /a /b; }'));
    expect(d!.message).toBe('Invalid number of arguments in "root" directive: got 2, expected 1. Syntax: root path;');
  });

  it('reports a missing ; that merges two directives', () => {
    expect(codes(lint(main('server { root /var/www\n index index.html; }')))).toEqual(['argument-count']);
  });

  it('reports a block directive written without braces and vice versa', () => {
    expect(codes(lint(main('server;')))).toEqual(['missing-block']);
    expect(codes(lint(main('server { listen 80 { } }')))).toEqual(['unexpected-block']);
  });

  it('distinguishes upstream server from virtual server', () => {
    expect(lint(main('upstream u { server 10.0.0.1:80 weight=5 max_fails=3 fail_timeout=10s backup; } server { location / { proxy_pass http://u; } }'))).toEqual([]);
  });
});

describe('proxy_pass scheme', () => {
  it('requires http:// or https:// in http', () => {
    const [d] = lint(main('server { location / { proxy_pass backend:8080; } }'));
    expect(d).toMatchObject({ code: 'proxy-pass-scheme' });
    expect(d!.range.start.character).toBeGreaterThan(30);
  });

  it('accepts schemes and variables, and bare addresses in stream', () => {
    expect(lint(main('server { location / { proxy_pass HTTPS://a; } location /b { proxy_pass $up; } }'))).toEqual([]);
    expect(lint('events {}\nstream { server { listen 1; proxy_pass 10.0.0.1:5432; } }')).toEqual([]);
  });
});

describe('structure', () => {
  it('asks to quote a regular expression with a {n,m} quantifier', () => {
    const text = main('server { location ~ ^/a{2,3}$ { return 200; } }');
    const diagnostics = lint(text);
    expect(diagnostics.map((d) => [d.code, d.message])).toEqual([
      ['syntax', 'Regular expression "^/a{2,3}$" contains "{" or "}": enclose it in quotes ("^/a{2,3}$"), otherwise nginx reads the brace as a block.'],
    ]);
    expect(diagnostics[0]!.range).toEqual({ start: { line: 2, character: 20 }, end: { line: 2, character: 29 } });
    const [action] = provideQuickFixes('file:///a.conf', diagnostics);
    expect(action).toMatchObject({ title: 'Enclose the regular expression in quotes', kind: 'quickfix' });
    expect(action!.edit!.changes!['file:///a.conf']).toEqual([{ range: diagnostics[0]!.range, newText: '"^/a{2,3}$"' }]);
  });

  it('quotes regex quantifiers in rewrite and server_name, with single quotes when needed', () => {
    const text = main('server { server_name ~^www\\d{1,}\\.example\\.com$; rewrite ^/(\\w{3})/"x" /$1 last; }');
    const fixes = provideQuickFixes('file:///a.conf', lint(text)).map((a) => a.edit!.changes!['file:///a.conf']![0]!.newText);
    expect(fixes).toEqual(['"~^www\\d{1,}\\.example\\.com$"', `'^/(\\w{3})/"x"'`]);
  });

  it('accepts a quoted regular expression with braces', () => {
    expect(lint(main('server { location ~ "^/a{2,3}$" { return 200; } }'))).toEqual([]);
  });

  it('reports unclosed blocks as errors', () => {
    expect(codes(lint('events {}\nhttp {\n server {\n listen 80;\n}\n'))).toEqual(['syntax']);
  });

  it('still validates configs dominated by a large map', () => {
    const entries = Array.from({ length: 50 }, (_, i) => `    /old/${i} /new/${i};`).join('\n');
    expect(codes(lint(main(`map $uri $target {\n${entries}\n}\nserver { lisen 80; }`)))).toEqual(['unknown-directive']);
  });

  it('stays silent on files that are not nginx', () => {
    expect(lint('<VirtualHost *:80>\n  ServerName example.com\n  DocumentRoot /var/www\n</VirtualHost>\n')).toEqual([]);
    expect(lint('protocols = imap lmtp\nmail_location = maildir:~/Maildir\nservice imap {\n  process_limit = 1024\n}\n')).toEqual([]);
  });
});

describe('missing certificates', () => {
  const sslServer = (cert: string): string =>
    main(`server { listen 443 ssl; add_header Strict-Transport-Security "max-age=63072000" always; ssl_certificate ${cert}; }`);
  const file = path.join(fixturePath('certs'), 'site.conf');

  it('reports a certificate that cannot be found as information', () => {
    const [d] = lint(sslServer('/etc/nginx/ssl/missing.pem'), {}, file);
    expect(d).toMatchObject({ code: 'missing-certificate', severity: DiagnosticSeverity.Information });
  });

  it('finds certificates next to the config and production paths in the workspace', () => {
    expect(lint(sslServer('ssl/example.pem'), {}, file)).toEqual([]);
    expect(lint(sslServer('/etc/nginx/ssl/example.pem'), {}, file)).toEqual([]);
  });

  it('ignores variables, inline data, untitled files and the switch', () => {
    expect(lint(sslServer('$ssl_server_name.pem'), {}, file)).toEqual([]);
    expect(lint(sslServer('data:$cert'), {}, file)).toEqual([]);
    expect(lint(sslServer('/nope.pem'))).toEqual([]);
    expect(lint(sslServer('/nope.pem'), { missingCertificates: false }, file)).toEqual([]);
  });

  it('reports letsencrypt paths of the debian fixture only when enabled', () => {
    expect(codes(lintFixture('debian/sites-available/app.example.com'))).toEqual(['missing-certificate', 'missing-certificate']);
  });
});
