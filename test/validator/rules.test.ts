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

  it('suggests and fixes a unique close directive name', () => {
    const text = main('server { location / { proxy_pas http://backend; # keep\n } }');
    const [diagnostic] = lint(text);
    expect(diagnostic).toMatchObject({
      code: 'unknown-directive',
      severity: DiagnosticSeverity.Warning,
      message: expect.stringContaining('Did you mean "proxy_pass"?'),
      data: {
        title: 'Replace with "proxy_pass"',
        newText: 'proxy_pass',
        range: diagnostic!.range,
      },
    });

    const [fix] = provideQuickFixes('file:///nginx.conf', [diagnostic!]);
    expect(fix).toMatchObject({ title: 'Replace with "proxy_pass"', kind: 'quickfix', isPreferred: true });
    expect(fix!.edit!.changes!['file:///nginx.conf']).toEqual([{ range: diagnostic!.range, newText: 'proxy_pass' }]);
  });

  it('recognizes a transposed pair as one typo', () => {
    const [diagnostic] = lint(main('server { location / { porxy_pass http://backend; } }'));
    expect(diagnostic).toMatchObject({
      code: 'unknown-directive',
      message: expect.stringContaining('Did you mean "proxy_pass"?'),
      data: { newText: 'proxy_pass' },
    });
  });

  it('does not suggest a directive that is valid only in another context', () => {
    const [diagnostic] = lint(main('proxy_pas http://backend;'));
    expect(diagnostic).toMatchObject({ code: 'unknown-directive' });
    expect(diagnostic!.message).not.toContain('Did you mean');
    expect(diagnostic!.data).toBeUndefined();
  });

  it('does not guess when the closest valid names are tied', () => {
    const [diagnostic] = lint(main('server { location / { gnzip_buffers 8 4k; } }'));
    expect(diagnostic).toMatchObject({ code: 'unknown-directive' });
    expect(diagnostic!.message).not.toContain('Did you mean');
    expect(diagnostic!.data).toBeUndefined();
  });

  it('keeps ignored, custom and third-party directives free of suggestions', () => {
    expect(lint(main('server { location / { proxy_pas http://backend; } }'), { ignoredDirectives: ['proxy_pas'] })).toEqual([]);
    for (const name of ['company_gateway', 'content_by_lua_bloc']) {
      const [diagnostic] = lint(main(`server { location / { ${name} value; } }`));
      if (diagnostic) {
        expect(diagnostic.message).not.toContain('Did you mean');
        expect(diagnostic.data).toBeUndefined();
      }
    }
  });

  it('replaces only the name in envsubst and Jinja templates', () => {
    for (const [file, argument] of [
      ['site.conf.template', 'http://${UPSTREAM}'],
      ['site.conf.j2', 'http://{{ upstream }}'],
    ]) {
      const text = main(`server { location / { proxy_pas ${argument}; # keep\n } }`);
      const [diagnostic] = lint(text, {}, fixturePath(file));
      expect(diagnostic).toMatchObject({ data: { range: diagnostic!.range, newText: 'proxy_pass' } });
      const line = text.split('\n')[diagnostic!.range.start.line]!;
      expect(line.slice(diagnostic!.range.start.character, diagnostic!.range.end.character)).toBe('proxy_pas');
      expect(line).toContain(`${argument}; # keep`);
    }
  });

  it('uses the stream and mail catalogs independently', () => {
    const [stream] = lint('events {}\nstream { server { listen 443; ssl_prered on; } }');
    expect(stream).toMatchObject({ message: expect.stringContaining('Did you mean "ssl_preread"?'), data: { newText: 'ssl_preread' } });

    const [mail] = lint('events {}\nmail { server { listen 143; protcol imap; } }');
    expect(mail).toMatchObject({ message: expect.stringContaining('Did you mean "protocol"?'), data: { newText: 'protocol' } });
  });

  it('filters candidates by the configured nginx version and module edition', () => {
    const recentTypo = main('server { location / { add_header_inheri merge; } }');
    const [oldVersion] = lint(recentTypo, { nginxVersion: '1.26.2' });
    expect(oldVersion!.message).not.toContain('Did you mean');
    expect(oldVersion!.data).toBeUndefined();

    const [currentVersion] = lint(recentTypo, { nginxVersion: '1.29.3' });
    expect(currentVersion).toMatchObject({ data: { newText: 'add_header_inherit' } });

    const [plusOnly] = lint(main('server { location / { auth_jw off; } }'));
    expect(plusOnly!.message).not.toContain('Did you mean');
    expect(plusOnly!.data).toBeUndefined();
  });

  it('does not suggest a distant name or a short token', () => {
    for (const name of ['elephant_directive', 'rooot']) {
      const [diagnostic] = lint(main(`server { location / { ${name} value; } }`));
      expect(diagnostic).toMatchObject({ code: 'unknown-directive' });
      expect(diagnostic!.message).not.toContain('Did you mean');
      expect(diagnostic!.data).toBeUndefined();
    }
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
    expect(lint(main('server { location / { if ($arg_a) { set $b 1; return 404; } } }'))).toEqual([]);
  });

  it('skips context checks at the top level of include fragments', () => {
    expect(lint('ssl_protocols TLSv1.3;\nlocation / { root /x; }')).toEqual([]);
  });

  it('validates OpenResty *_by_lua_block directives in valid and invalid contexts', () => {
    const valid = [
      'events {}',
      'http {',
      '  init_by_lua_block { _G.x = 1 }',
      '  init_worker_by_lua_block { ngx.log(ngx.INFO, "w") }',
      '  exit_worker_by_lua_block { ngx.log(ngx.INFO, "e") }',
      '  ssl_session_fetch_by_lua_block { ngx.log(ngx.DEBUG, "f") }',
      '  ssl_session_store_by_lua_block { ngx.log(ngx.DEBUG, "s") }',
      '  upstream app {',
      '    server 127.0.0.1:8080;',
      '    balancer_by_lua_block { ngx.log(ngx.DEBUG, "b") }',
      '  }',
      '  server {',
      '    listen 80 default_server;',
      '    server_rewrite_by_lua_block { ngx.ctx.s = 1 }',
      '    ssl_client_hello_by_lua_block { ngx.log(ngx.DEBUG, "ch") }',
      '    ssl_certificate_by_lua_block { ngx.log(ngx.DEBUG, "cert") }',
      '    if ($arg_x) { set_by_lua_block $v { return "1" } }',
      '    location / {',
      '      set_by_lua_block $res { return ngx.var.arg_a }',
      '      rewrite_by_lua_block { ngx.ctx.r = 1 }',
      '      access_by_lua_block { ngx.ctx.a = 1 }',
      '      precontent_by_lua_block { ngx.ctx.p = 1 }',
      '      header_filter_by_lua_block { ngx.header["X-A"] = ngx.var.res }',
      '      body_filter_by_lua_block { ngx.arg[1] = ngx.arg[1] }',
      '      log_by_lua_block { ngx.log(ngx.INFO, ngx.status) }',
      '      proxy_ssl_certificate_by_lua_block { ngx.log(ngx.DEBUG, "pc") }',
      '      proxy_ssl_verify_by_lua_block { ngx.log(ngx.DEBUG, "pv") }',
      '      proxy_pass http://app;',
      '    }',
      '    location /direct {',
      '      if ($arg_ok) { content_by_lua_block { ngx.say("ok") } }',
      '      return 200;',
      '    }',
      '  }',
      '}',
      'stream {',
      '  init_by_lua_block { _G.s = 1 }',
      '  init_worker_by_lua_block { ngx.log(ngx.INFO, "sw") }',
      '  upstream tcp_up {',
      '    server 127.0.0.1:5432;',
      '    balancer_by_lua_block { ngx.log(ngx.DEBUG, "sb") }',
      '  }',
      '  server {',
      '    listen 15432;',
      '    ssl_client_hello_by_lua_block { ngx.log(ngx.DEBUG, "sch") }',
      '    ssl_certificate_by_lua_block { ngx.log(ngx.DEBUG, "scert") }',
      '    preread_by_lua_block { ngx.ctx.pr = 1 }',
      '    log_by_lua_block { ngx.log(ngx.INFO, "sl") }',
      '    proxy_pass tcp_up;',
      '  }',
      '  server {',
      '    listen 15433;',
      '    content_by_lua_block { ngx.say("tcp") }',
      '  }',
      '}',
    ].join('\n');
    expect(lint(valid, { security: { enabled: false, disabledRules: [] } })).toEqual([]);

    expect(codes(lint(main('content_by_lua_block { ngx.say(1) }')))).toEqual(['not-allowed-here']);
    expect(codes(lint(main('preread_by_lua_block { ngx.log(ngx.INFO, 1) }')))).toEqual(['not-allowed-here']);
    expect(codes(lint(main('server { init_by_lua_block { _G.a = 1 } }')))).toEqual(['not-allowed-here']);
    expect(codes(lint(main('server { balancer_by_lua_block { _G.a = 1 } }')))).toEqual(['not-allowed-here']);
    expect(codes(lint(main('server { location / { set_by_lua_block { return 1 } } }')))).toEqual(['argument-count']);
    expect(codes(lint(main('server { location / { content_by_lua_block extra { ngx.say(1) } } }')))).toEqual(['argument-count']);
    expect(codes(lint(main('server { location / { content_by_lua_block; } }')))).toEqual(['missing-block']);
    expect(codes(lint('events {}\nstream { server { listen 1; set_by_lua_block $a { return 1 } } }'))).toEqual(['not-allowed-here']);
  });

  it('ignores nginx-like keywords inside Lua while still diagnosing nginx directives after the block', () => {
    const config = [
      'events {}',
      'http {',
      '  server {',
      '    listen 80 default_server;',
      '    location / {',
      '      content_by_lua_block {',
      '        -- looks like nginx security/TLS/unknown directives',
      '        local fake = [[',
      '          server_tokens on;',
      '          autoindex on;',
      '          ssl_protocols SSLv3;',
      '          proxy_pass http://$http_host;',
      '          lisen 80;',
      '        ]]',
      '        ngx.say(fake)',
      '      }',
      '      proxy_pass backend:8080;',
      '      lisen 80;',
      '    }',
      '  }',
      '}',
    ].join('\n');
    const diagnostics = lint(config, { tls: { enabled: true, profile: 'intermediate', disabledRules: [] } });
    expect(diagnostics.map((d) => [d.code, d.range.start.line, d.range.start.character])).toEqual([
      ['unknown-directive', 17, 6],
      ['proxy-pass-scheme', 16, 17],
    ]);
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

  it('accepts argument counts nginx accepts but nginx.org does not document', () => {
    expect(lint(main('server { location = /status { stub_status on; } location = /s { stub_status; } }'))).toEqual([]);
    expect(lint(main('geoip_country /usr/share/GeoIP/GeoIP.dat utf8; geoip_city /usr/share/GeoIP/GeoLiteCity.dat utf8;'))).toEqual([]);
    expect(lint(main('server { location / { tunnel_bind 192.0.2.1 transparent; } }'))).toEqual([]);
  });

  it('counts a quoted perl handler as one argument', () => {
    expect(lint(main(`perl_modules perl/lib; perl_require Minify.pm; perl_set $upper 'sub { my $r = shift; return uc $r->uri; }';\nserver { location / { perl Minify::handler; } location /x { perl 'sub { return 200; }'; } }`))).toEqual([]);
  });

  it('accepts the legacy proxy switch in mail blocks', () => {
    expect(lint('events {}\nmail {\n  proxy on;\n  server { listen 143; protocol imap; proxy on; }\n}\n')).toEqual([]);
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
    expect(lint(main('server { location / { proxy_pass HTTPS://a; } location /b { set $up http://b; proxy_pass $up; } }'))).toEqual([]);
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
