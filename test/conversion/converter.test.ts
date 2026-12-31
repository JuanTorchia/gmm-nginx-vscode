import * as fs from 'node:fs';
import * as path from 'node:path';
import { CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK, convertNginx } from '../../server/src/conversion/converter';
import { validateTraefikDynamicConfig } from '../../server/src/conversion/traefikValidator';
import { parseNginx } from '../../server/src/parser/parser';

const FIXTURES = path.join(__dirname, '..', 'fixtures');

function convert(text: string, target: typeof CONVERT_TO_CADDY | typeof CONVERT_TO_TRAEFIK, line?: number): string {
  return convertNginx(text, parseNginx(text, 'file:///nginx.conf'), target, line === undefined ? undefined : { line, character: 2 }).content;
}

describe('proxy config converter', () => {
  it('maps the documented subset and preserves every unsupported directive as a TODO', () => {
    const source = `
limit_req_zone $binary_remote_addr zone=api:10m rate=12r/s;
upstream app {
  least_conn;
  server 10.0.0.1:8080 max_fails=2 fail_timeout=10s;
  server 10.0.0.2:8080 backup;
  health_check uri=/health interval=5s timeout=2s;
}
server {
  listen 443 ssl;
  server_name app.example.com;
  ssl_certificate /cert.pem;
  ssl_certificate_key /key.pem;
  gzip on;
  client_max_body_size 25m;
  add_header X-Frame-Options DENY always;
  location = /old { return 301 https://app.example.com/new; }
  location ~ ^/api/(.*)$ {
    proxy_pass http://app;
    proxy_set_header X-Cluster primary;
    limit_req zone=api burst=20 nodelay;
    auth_basic "Private";
    auth_basic_user_file /etc/nginx/.htpasswd;
    rewrite ^/api/(.*)$ /v2/$1 last;
    proxy_cache cache;
  }
}`;
    const caddy = convert(source, CONVERT_TO_CADDY);
    expect(caddy).toContain('reverse_proxy 10.0.0.1:8080');
    expect(caddy).not.toContain('reverse_proxy 10.0.0.1:8080 10.0.0.2:8080');
    expect(caddy).toContain('backup upstream server omitted');
    expect(caddy).toContain('lb_policy least_conn');
    expect(caddy).toContain('health_uri /health');
    expect(caddy).toContain('request_body');
    expect(caddy).toContain('TODO not mapped: proxy_cache cache;');
    const traefik = convert(source, CONVERT_TO_TRAEFIK);
    expect(traefik).toContain('usersFile: "/etc/nginx/.htpasswd"');
    expect(traefik).toContain('average: 12');
    expect(traefik).toContain('maxRequestBodyBytes: 26214400');
    expect(traefik).toContain('not mapped: proxy_cache cache;');
    expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
  });

  it('converts only the server under the cursor and falls back to the whole file outside a server', () => {
    const source = 'server {\n server_name one.test;\n}\nserver {\n server_name two.test;\n}\n';
    expect(convert(source, CONVERT_TO_CADDY, 1)).toContain('one.test');
    expect(convert(source, CONVERT_TO_CADDY, 1)).not.toContain('two.test');
    const whole = convert(source, CONVERT_TO_CADDY, 5);
    expect(whole).toContain('one.test');
    expect(whole).toContain('two.test');
  });

  it('writes regex backslashes once in the Caddyfile', () => {
    const caddy = convert('server {\n  location ~ \\.php$ { return 403; }\n}', CONVERT_TO_CADDY);
    expect(caddy).toContain('path_regexp s1l1 `\\.php$`');
    expect(caddy).not.toContain('\\\\.php');
  });

  it('escapes only double quotes inside a quoted Caddyfile token', () => {
    const caddy = convert('server {\n  location = /a { return 200 \'say "hi"\'; }\n}', CONVERT_TO_CADDY);
    expect(caddy).toContain('respond "say \\"hi\\"" 200');
  });

  it('keeps nginx location precedence when a regex location competes with a prefix', () => {
    const caddy = convert(
      'server {\n  location / { return 200 root; }\n  location /app/ { return 200 app; }\n  location ~ \\.php$ { return 403; }\n  location = /x { return 204; }\n}',
      CONVERT_TO_CADDY
    );
    const order = ['route {', 'handle @s1l4 {', 'handle @s1l3 {', 'handle @s1l2 {', 'handle {'].map((line) => caddy.indexOf(line));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('redirects to a path instead of reading it as a Caddy matcher, with the original status', () => {
    const caddy = convert('server {\n  location = /a { return 302 /new; }\n  location = /b { return 308 https://b.test/; }\n}', CONVERT_TO_CADDY);
    expect(caddy).toContain('redir * /new 302');
    expect(caddy).toContain('redir * https://b.test/ 308');
  });

  it('gives every Traefik middleware type its own entry, because Traefik rejects mixed ones', () => {
    const traefik = convert('server {\n  add_header X-A b;\n  gzip on;\n  client_max_body_size 1m;\n  location / { proxy_pass http://127.0.0.1:1; }\n}', CONVERT_TO_TRAEFIK);
    expect(traefik).toContain('middlewares:\n        - "nginx-1-1-compress"\n        - "nginx-1-1-buffering"\n        - "nginx-1-1-headers"');
    expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
    expect(validateTraefikDynamicConfig('http:\n  middlewares:\n    a:\n      compress: {}\n      headers: {}\n')).toEqual(['Middleware “a” must have exactly one type.']);
  });

  it('resolves the captures of a regex location in a Caddy return', () => {
    const caddy = convert(
      'server {\n  location ~ ^/old/(\\d+)/(.*)$ { return 301 /new/$2/${1}; }\n  location ~ ^/u/(?<id>.+)$ { return 302 https://b.test/$id; }\n}',
      CONVERT_TO_CADDY
    );
    expect(caddy).toContain('redir * /new/{re.s1l1.2}/{re.s1l1.1} 301');
    expect(caddy).toContain('redir * https://b.test/{re.s1l2.id} 302');
  });

  it.each(['/new/$1', 'https://$server_name$request_uri'])('leaves a redirect to %s as a TODO when Caddy cannot resolve a variable', (target) => {
    const caddy = convert(`server {\n  location /a { return 301 ${target}; }\n}`, CONVERT_TO_CADDY);
    expect(caddy).not.toContain('redir ');
    expect(caddy).toContain('TODO redirect uses a variable or capture that was not resolved: location /a');
  });

  describe('proxy_pass with a / URI', () => {
    const source = 'server {\n  location /api/ {\n    proxy_pass http://127.0.0.1:3000/;\n    proxy_set_header X-Original-URI $request_uri;\n    add_header X-A b;\n  }\n}';

    it('strips the location prefix in Caddy and keeps $request_uri as the original URI', () => {
      const caddy = convert(source, CONVERT_TO_CADDY);
      expect(caddy).toContain('handle_path /api/* {');
      expect(caddy).toContain('header_up X-Original-URI {http.request.orig_uri}');
    });

    it('strips the location prefix in Traefik with its own middleware', () => {
      const traefik = convert(source, CONVERT_TO_TRAEFIK);
      expect(traefik).toContain('nginx-1-1-stripPrefix:\n      stripPrefix:\n        prefixes:\n          - "/api"');
      expect(traefik).toContain('middlewares:\n        - "nginx-1-1-headers"\n        - "nginx-1-1-stripPrefix"');
      expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
    });

    it.each([CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK] as const)('leaves the path alone without a URI or at the root (%s)', (target) => {
      const text = 'server {\n  location /a/ { proxy_pass http://127.0.0.1:1; }\n  location / { proxy_pass http://127.0.0.1:2/; }\n}';
      expect(convert(text, target)).not.toMatch(/handle_path|stripPrefix|TODO/);
    });

    it.each([CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK] as const)('leaves a TODO when the location also rewrites (%s)', (target) => {
      const rewritten = convert('server {\n  location /api/ {\n    rewrite ^/api/v1/(.*)$ /$1 break;\n    proxy_pass http://127.0.0.1:1/;\n  }\n}', target);
      expect(rewritten).not.toMatch(/handle_path|stripPrefix/);
      expect(rewritten).toContain('TODO verify proxy_pass URI replacement (/)');
    });

    it.each([CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK] as const)('strips a prefix without a trailing slash and flags the double slash nginx sends (%s)', (target) => {
      const result = convert('server {\n  location /api { proxy_pass http://127.0.0.1:1/; }\n}', target);
      expect(result).toMatch(/handle_path \/api\*|stripPrefix/);
      expect(result).toContain('TODO nginx sends //path upstream because the location has no trailing slash');
    });
  });

  describe('Unix sockets', () => {
    const active = (text: string): string => text.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    const direct = (url: string): string => `server {\n  location /api/ {\n    proxy_pass ${url};\n  }\n}`;
    const upstream = (servers: string, scheme = 'http'): string => `upstream app {\n${servers}\n}\nserver {\n  location / {\n    proxy_pass ${scheme}://app;\n  }\n}`;

    it.each([
      ['http://unix:/run/app.sock', 'handle /api/* {\n    reverse_proxy unix//run/app.sock {\n'],
      ['http://unix:/run/app.sock:', 'handle /api/* {\n    reverse_proxy unix//run/app.sock {\n'],
      ['http://unix:/run/app.sock:/', 'handle_path /api/* {\n    reverse_proxy unix//run/app.sock {\n'],
      ['"http://unix:/run/my app.sock"', 'reverse_proxy "unix//run/my app.sock" {\n'],
    ])('keeps the path of %s in Caddy', (url, expected) => {
      const caddy = convert(direct(url), CONVERT_TO_CADDY);
      expect(caddy).toContain(expected);
      expect(caddy).not.toContain('TODO');
    });

    it('leaves a TODO only for the URI after the socket path', () => {
      const caddy = convert(direct('http://unix:/run/app.sock:/v2/'), CONVERT_TO_CADDY);
      expect(caddy).toContain('reverse_proxy unix//run/app.sock {\n');
      expect(caddy).toContain('TODO verify proxy_pass URI replacement (/v2/)');
    });

    it('converts the sockets of an upstream in Caddy', () => {
      expect(convert(upstream('  server unix:/run/a.sock fail_timeout=0;\n  server 10.0.0.1:80;'), CONVERT_TO_CADDY)).toContain('reverse_proxy unix//run/a.sock 10.0.0.1:80 {');
    });

    it('checks the certificate of a TLS socket against the name nginx uses', () => {
      const tls = (name: string): string => `transport http {\n        tls\n        tls_server_name ${name}\n      }`;
      expect(convert(direct('https://unix:/run/app.sock'), CONVERT_TO_CADDY)).toContain(`reverse_proxy unix//run/app.sock {\n      ${tls('localhost')}`);
      const mixed = convert(upstream('  server unix:/run/a.sock;\n  server 10.0.0.1:8443;', 'https'), CONVERT_TO_CADDY);
      expect(mixed).toContain(`reverse_proxy unix//run/a.sock 10.0.0.1:8443 {\n      ${tls('app')}`);
    });

    it.each([
      ['a socket', direct('http://unix:/run/app.sock')],
      ['a socket with a URI', direct('http://unix:/run/app.sock:/')],
      ['an upstream of sockets', upstream('  server unix:/run/a.sock;\n  server unix:/run/b.sock;')],
    ])('denies the route of %s in Traefik', (_, source) => {
      const traefik = convert(source, CONVERT_TO_TRAEFIK);
      expect(active(traefik)).not.toMatch(/unix|services:|url:|stripPrefix/);
      expect(traefik).toContain('service: "noop@internal"\n      middlewares:\n        - "nginx-deny"');
      expect(traefik).toContain('TODO Traefik cannot proxy to a Unix socket; access is denied instead: proxy_pass');
      expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
    });

    it('keeps the network servers of a mixed upstream in Traefik', () => {
      const traefik = convert(upstream('  server unix:/run/a.sock;\n  server 10.0.0.1:80;'), CONVERT_TO_TRAEFIK);
      expect(active(traefik).match(/url: .*/g)).toEqual(['url: "http://10.0.0.1:80"']);
      expect(active(traefik)).not.toContain('nginx-deny');
      expect(traefik).toContain('TODO Traefik cannot proxy to a Unix socket; upstream server omitted: server unix:/run/a.sock;');
    });
  });

  describe('requests nothing converted answers', () => {
    const PROXY = 'proxy_pass http://127.0.0.1:1;';

    it.each([
      ['try_files', 'try_files $uri $uri/ /index.html;'],
      ['alias', 'alias /srv/assets/;'],
      ['fastcgi_pass', 'fastcgi_pass unix:/run/php.sock;'],
      ['a proxy to a variable', 'proxy_pass http://$backend;'],
      ['a redirect to a variable', 'return 301 https://$server_name$request_uri;'],
    ])('responds 501 in Caddy for a location with only %s', (_, directive) => {
      const caddy = convert(`server {\n  location /a/ {\n    ${directive}\n  }\n  location / { ${PROXY} }\n}`, CONVERT_TO_CADDY);
      expect(caddy).toContain('handle /a/* {\n    respond 501\n  }');
      expect(caddy).toContain('TODO nothing converted answers this location; it responds 501: location /a/ {');
      expect(caddy).toContain(`: ${directive}`);
      expect(caddy.match(/respond 501$/gm)).toHaveLength(1);
    });

    it('responds 501 in a location with access rules', () => {
      const caddy = convert('server {\n  location / { allow 10.0.0.0/8; deny all; try_files $uri =404; }\n}', CONVERT_TO_CADDY);
      expect(caddy).toMatch(/respond 403\s+\}\s+handle \{\s+respond 501/);
    });

    it('responds to the paths outside the locations', () => {
      const source = (root: string): string => `${root}\nserver {\n  location /api/ { ${PROXY} }\n  location ~ ^/x { ${PROXY} }\n}`;
      expect(convert(source(''), CONVERT_TO_CADDY)).toMatch(/handle \{\s+respond 404\s+\}/);
      const files = convert(source('root /srv;'), CONVERT_TO_CADDY);
      expect(files).toMatch(/handle \{\s+respond 501\s+\}/);
      expect(files).toContain('TODO not mapped; paths without a converted location respond 501: root /srv;');
    });

    it('does not reach the locations of a server whose redirect is not converted', () => {
      const caddy = convert(`server {\n  return 301 https://$server_name$request_uri;\n  location / { ${PROXY} }\n}`, CONVERT_TO_CADDY);
      expect(caddy.indexOf('respond 501')).toBeGreaterThan(0);
      expect(caddy.indexOf('respond 501')).toBeLessThan(caddy.indexOf('reverse_proxy'));
    });
  });

  describe('conditional redirects of the server', () => {
    const certbot = 'server {\n  if ($host = a.test) {\n    return 301 https://$host$request_uri;\n  }\n  server_name a.test;\n  return 404;\n}';

    it('keeps the redirect Certbot adds', () => {
      const caddy = convert(certbot, CONVERT_TO_CADDY);
      expect(caddy).toMatch(/@(\w+) expression `\{http\.request\.host\}\.matches\("\(\?i\)\^a\\\\\.test\$"\)`\n +redir @\1 https:\/\/\{host\}\{uri\} 301\n +respond 404/);
      expect(caddy).not.toContain('TODO');
      const traefik = convert(certbot, CONVERT_TO_TRAEFIK);
      expect(traefik).toContain('nginx-1-redirect-2:\n      redirectScheme:\n        scheme: "https"');
      expect(traefik).toContain('priority: 200000');
      expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
    });

    it('does not redirect what an earlier condition rejects', () => {
      const source = 'server {\n  if ($http_x_key = bad) { return 403; }\n  if ($host = a.test) { return 302 https://b.test/; }\n  location / { proxy_pass http://127.0.0.1:1; }\n}';
      const caddy = convert(source, CONVERT_TO_CADDY);
      expect(caddy.indexOf('respond @s1denied1 403')).toBeLessThan(caddy.indexOf('redir @'));
      expect(convert(source, CONVERT_TO_TRAEFIK)).toContain('HostRegexp(`(?i)^a\\\\.test$`) && !HeaderRegexp(`X-Key`, `^bad$`)');
    });

    it.each([CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK] as const)('leaves a condition it cannot test as a TODO (%s)', (target) => {
      const result = convert('server {\n  if ($moved) { return 301 https://b.test/; }\n  location / { proxy_pass http://127.0.0.1:1; }\n}', target);
      expect(result).not.toMatch(/redir |redirectRegex/);
      expect(result).toContain('TODO not mapped: if ($moved)');
    });
  });

  describe('inherited headers', () => {
    const PROXY = 'proxy_pass http://app:8080;';
    const targets = [CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK] as const;
    const line = (target: string, name: string, value: string): string => target === CONVERT_TO_CADDY ? `${name} ${value}\n` : `${name}: "${value}"\n`;

    it.each(targets)('converts the headers of http, in a block or around the server (%s)', (target) => {
      const body = `add_header X-Frame-Options DENY always;\nproxy_set_header X-Secret s;\nserver {\n  location / { ${PROXY} }\n}`;
      for (const source of [body, `http {\n${body}\n}`]) {
        const result = convert(source, target);
        expect(result).toContain(line(target, 'X-Frame-Options', 'DENY'));
        expect(result).toContain(line(target, 'X-Secret', 's'));
        expect(result).not.toContain('TODO');
      }
    });

    it.each(targets)('inherits headers only where nginx does (%s)', (target) => {
      const source = `add_header X-Http h;\nserver {\n  add_header X-Server s;\n  proxy_set_header X-Up s;\n  location / { ${PROXY} }\n  location /own { add_header X-Own o; proxy_set_header X-Up2 o; ${PROXY} }\n}`;
      const result = convert(source, target);
      expect(result).not.toContain('X-Http');
      for (const [name, value] of [['X-Server', 's'], ['X-Up', 's'], ['X-Own', 'o'], ['X-Up2', 'o']]) {
        expect(result.split(line(target, name, value))).toHaveLength(2);
      }
      if (target === CONVERT_TO_CADDY) expect(result.indexOf('header X-Server')).toBeGreaterThan(result.indexOf('handle /*'));
    });

    it.each(targets)('leaves the rest of http that changes answers as a TODO (%s)', (target) => {
      const source = `http {\n  include /etc/nginx/mime.types;\n  include headers.conf;\n  sendfile on;\n  add_header X-Id $request_id;\n  error_page 404 /404.html;\n  server {\n    location / { ${PROXY} }\n  }\n}`;
      expect(convert(source, target).match(/# TODO not mapped: .*/g)).toEqual(
        ['include headers.conf;', 'add_header X-Id $request_id;', 'error_page 404 /404.html;'].map((text) => `# TODO not mapped: ${text}`));
    });

    it.each(targets)('sends the Host nginx sends (%s)', (target) => {
      const server = (directives: string, url = 'http://app:8080'): string => convert(`server {\n  ${directives}\n  location / { proxy_pass ${url}; }\n}`, target);
      expect(server('')).toContain(line(target, 'Host', 'app:8080'));
      expect(server('', 'http://app:80')).toContain(line(target, 'Host', 'app'));
      expect(server('', 'https://app:443/')).toContain(line(target, 'Host', 'app'));
      expect(server('proxy_set_header Host $proxy_host;')).toContain(line(target, 'Host', 'app:8080'));
      expect(server('proxy_set_header Host fixed.test;')).toContain(line(target, 'Host', 'fixed.test'));
      for (const variable of ['$host', '$http_host']) {
        const kept = server(`proxy_set_header Host ${variable};`);
        expect(kept).not.toMatch(/TODO|Host:? "?app/);
      }
    });

    it('lets Caddy add the client address to X-Forwarded-For', () => {
      const caddy = convert(`server {\n  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n  location / { ${PROXY} }\n}`, CONVERT_TO_CADDY);
      expect(caddy).not.toMatch(/X-Forwarded-For|TODO/);
    });
  });

  describe('regexes that RE2 cannot compile', () => {
    it.each(['/\\.(?!well-known)', '(?<=/a)b', '^/(a)/\\1$', '^/a++b', '(?>a)b'])('leaves location ~ %s as a TODO', (pattern) => {
      const source = `server {\n  location ~ "${pattern}" { return 204; }\n  location / { proxy_pass http://127.0.0.1:1; }\n}`;
      for (const target of [CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK] as const) {
        const code = convert(source, target).split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
        expect(code).not.toMatch(/path_regexp|PathRegexp/);
        expect(convert(source, target)).toContain('TODO regex uses lookaround, backreferences or other syntax RE2 does not support: location ~');
      }
    });

    it('denies every path a location with access rules may match', () => {
      const source = 'server {\n  location ~ /\\.(?!well-known) { deny all; }\n  location ~ "^/(a)/\\1$" { deny all; }\n  location / { proxy_pass http://127.0.0.1:1; }\n}';
      const caddy = convert(source, CONVERT_TO_CADDY);
      expect(caddy).toContain('@s1l1 path_regexp s1l1 `/\\.`');
      expect(caddy).toMatch(/handle \{\s+respond 403\s+\}\s+handle \{\s+reverse_proxy/);
      expect(caddy).toContain('access is denied to every path it may match: location ~ /\\.(?!well-known)');
      const traefik = convert(source, CONVERT_TO_TRAEFIK);
      expect(traefik).toContain('rule: "PathRegexp(`/\\\\.`)"');
      expect(traefik).toContain('- "nginx-deny"');
    });

    it('leaves a rewrite with lookahead as a TODO', () => {
      const source = 'server {\n  rewrite ^/(?!static)(.*)$ /app/$1 last;\n}';
      expect(convert(source, CONVERT_TO_CADDY)).not.toContain('path_regexp');
      expect(convert(source, CONVERT_TO_TRAEFIK)).not.toContain('replacePathRegex');
      expect(convert(source, CONVERT_TO_CADDY)).toContain('TODO regex uses lookaround');
    });

    it.each(['^/(?:a|b)/(?<id>[^/]+)$', '/[(?!]x', '\\(\\?!', '^/a\\++$'])('still converts the RE2-compatible location ~ %s', (pattern) => {
      const source = `server {\n  location ~ '${pattern}' { return 403; }\n}`;
      expect(convert(source, CONVERT_TO_CADDY)).toContain('path_regexp');
      expect(convert(source, CONVERT_TO_TRAEFIK)).toContain('PathRegexp');
    });
  });

  describe('access rules', () => {
    const PROXY = 'proxy_pass http://127.0.0.1:1;';
    const code = (text: string): string => text.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');

    it('converts allow and deny before the proxy', () => {
      const source = `server {\n  server_name a.test;\n  location /private { allow 10.0.0.0/8; deny all; ${PROXY} }\n}`;
      const caddy = convert(source, CONVERT_TO_CADDY);
      expect(caddy).toContain('expression `!remote_ip("10.0.0.0/8")`');
      expect(caddy.indexOf('respond 403')).toBeLessThan(caddy.indexOf('reverse_proxy'));
      const traefik = convert(source, CONVERT_TO_TRAEFIK);
      expect(traefik).toContain('rule: "(Host(`a.test`)) && PathPrefix(`/private`) && !ClientIP(`10.0.0.0/8`)"');
      expect(traefik).toContain('priority: 20017');
      expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
    });

    it.each([
      ['auth_request', `server {\n  auth_request /auth;\n  location /private { ${PROXY} }\n}`],
      ['auth_jwt', `server {\n  location /private { auth_jwt realm; ${PROXY} }\n}`],
      ['a client certificate', `server {\n  ssl_verify_client on;\n  location / { ${PROXY} }\n}`],
      ['rules of the http block', `http {\n  deny all;\n  server {\n    location / { ${PROXY} }\n  }\n}`],
      ['a replaced client address', `server {\n  set_real_ip_from 10.0.0.1;\n  location / { allow 10.0.0.2; deny all; ${PROXY} }\n}`],
      ['an unknown condition', `server {\n  if ($blocked) { return 403; }\n  location / { ${PROXY} }\n}`],
      ['a return of the server', `server {\n  return 403;\n  location / { ${PROXY} }\n}`],
      ['an internal location', `server {\n  location / { internal; ${PROXY} }\n}`],
      ['a password file that is not set', `server {\n  location / { auth_basic x; ${PROXY} }\n}`],
    ])('denies access for %s', (_, source) => {
      expect(code(convert(source, CONVERT_TO_CADDY))).toMatch(/^ +respond 40[34]$/m);
      const traefik = convert(source, CONVERT_TO_TRAEFIK);
      expect(traefik).toContain('      middlewares:\n        - "nginx-deny"');
      expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
    });

    it('denies a password-protected location in Caddy and keeps the password in Traefik', () => {
      const source = `server {\n  auth_basic "A b";\n  auth_basic_user_file /etc/users;\n  location / { ${PROXY} }\n  location /open { auth_basic off; ${PROXY} }\n}`;
      const caddy = convert(source, CONVERT_TO_CADDY);
      expect(caddy).toMatch(/handle \{\s+respond 403\s+reverse_proxy/);
      expect(caddy).toContain('Caddy basic_auth needs inline bcrypt/argon2 hashes and cannot read a password file; access is denied instead: auth_basic "A b";');
      const traefik = convert(source, CONVERT_TO_TRAEFIK);
      expect(traefik.match(/usersFile: "\/etc\/users"/g)).toHaveLength(1);
      expect(traefik).toContain('nginx-1-1-basicAuth');
      expect(traefik).not.toContain('nginx-deny');
    });

    it('limits methods', () => {
      const source = `server {\n  location / { limit_except GET { deny all; } ${PROXY} }\n}`;
      expect(convert(source, CONVERT_TO_CADDY)).toContain('expression `!{http.request.method}.matches("^(?:GET|HEAD)$")`');
      expect(convert(source, CONVERT_TO_TRAEFIK)).toContain('!(Method(`GET`) || Method(`HEAD`))');
    });

    it('converts an if that rejects requests and treats a missing header as empty', () => {
      const source = `server {\n  if ($http_x_key = "") { return 401; }\n  location / { ${PROXY} }\n}`;
      const caddy = convert(source, CONVERT_TO_CADDY);
      expect(caddy).toContain('expression `{http.request.header.X-Key}.matches("^$")`');
      expect(caddy).toContain('respond @s1denied1 401');
      expect(convert(source, CONVERT_TO_TRAEFIK)).toContain('(HeaderRegexp(`X-Key`, `^$`) || !HeaderRegexp(`X-Key`, `.*`))');
    });

    it('checks the location a rewrite leads to', () => {
      const source = `server {\n  location /private { deny all; }\n  location /old { rewrite ^/old/(.*)$ /private/$1 last; ${PROXY} }\n  location /new { rewrite ^ /index last; ${PROXY} }\n}`;
      expect(convert(source, CONVERT_TO_CADDY)).toContain('{http.request.uri.path} != {http.request.orig_uri.path} && (path_regexp("^/private"))');
      const traefik = convert(source, CONVERT_TO_TRAEFIK);
      expect(traefik).toContain('PathPrefix(`/old`) && PathRegexp(`^/old/(.*)$`)');
      expect(traefik).toContain('replacement: "/index"');
      expect(traefik).toContain('TODO the access rules of the rewritten path cannot be checked; access is denied instead');
    });

    describe('predicate locations', () => {
      const TODO = 'TODO the variable of a predicate location is not evaluated; access is denied to every path it may match: location $is_bot {';
      const map = 'map $http_user_agent $is_bot { default 0; ~*bot 1; }\n';

      it.each([
        ['return 403;', 403],
        ['return 404;', 404],
        ['deny all;', 403],
        [PROXY, 403],
        ['return 302 /login;', 403],
      ])('denies the paths a location with %s may match', (rule, status) => {
        const source = `${map}server {\n  location $is_bot {\n    ${rule}\n  }\n  location / { ${PROXY} }\n  location = /exact { ${PROXY} }\n  location ~ \\.txt$ { ${PROXY} }\n}`;
        const caddy = convert(source, CONVERT_TO_CADDY);
        expect(caddy).toContain(TODO);
        const active = code(caddy);
        expect(active).not.toMatch(/is_bot|redir/);
        const denied = active.indexOf(`    handle {\n      respond ${status}\n`);
        expect(denied).toBeGreaterThan(active.indexOf('handle @s1l3'));
        expect(denied).toBeGreaterThan(active.indexOf('handle @s1l4'));
        expect(active.indexOf('handle {')).toBe(denied + 4);

        const traefik = convert(source, CONVERT_TO_TRAEFIK);
        expect(traefik).toContain(TODO);
        expect(code(traefik)).not.toContain('is_bot');
        expect(validateTraefikDynamicConfig(traefik)).toEqual([]);
        const router = (index: number): string => new RegExp(`^    nginx-1-${index}:\\n(?:      .*\\n)+`, 'm').exec(traefik)![0];
        const priority = (index: number): number => Number(/priority: (\d+)/.exec(router(index))![1]);
        expect(router(1)).toMatch(/rule: "PathPrefix\(`\/`\)"[^]*middlewares:\n +- "nginx-deny"/);
        expect(priority(1)).toBeGreaterThan(priority(2));
        expect(priority(1)).toBeLessThan(priority(3));
        expect(priority(1)).toBeLessThan(priority(4));
      });

      it('denies the location around a nested one', () => {
        const source = `${map}server {\n  location / { ${PROXY} }\n  location /app {\n    ${PROXY}\n    location $is_bot {\n      deny all;\n    }\n  }\n}`;
        const caddy = convert(source, CONVERT_TO_CADDY);
        expect(caddy).toContain(TODO);
        expect(code(caddy)).toMatch(/@s1l2 path_regexp s1l2 "\^\/app"\n +handle @s1l2 \{\n +respond 403/);
        const traefik = convert(source, CONVERT_TO_TRAEFIK);
        expect(traefik).toContain(TODO);
        expect(traefik).toMatch(/PathPrefix\(`\/app`\)"[^]*?- "nginx-deny"/);
      });
    });

    it('leaves a server without access rules as it was', () => {
      const source = `server {\n  allow all;\n  location / { ${PROXY} }\n  location /app { ${PROXY} }\n}`;
      expect(convert(source, CONVERT_TO_CADDY)).toContain('handle /app* {');
      expect(code(convert(source, CONVERT_TO_CADDY))).not.toMatch(/route|respond/);
      expect(convert(source, CONVERT_TO_TRAEFIK)).not.toContain('nginx-deny');
    });
  });

  it.each(realConfigFiles())('produces valid Traefik YAML for %s', (relative) => {
    const source = fs.readFileSync(path.join(FIXTURES, relative), 'utf8');
    const document = parseNginx(source, `file:///${relative}`);
    if (![...walk(document.directives)].some((directive) => directive.name === 'server' && directive.block)) return;
    const result = convertNginx(source, document, CONVERT_TO_TRAEFIK);
    expect(validateTraefikDynamicConfig(result.content)).toEqual([]);
  });

  it.each(realConfigFiles())('produces a balanced Caddyfile for %s', (relative) => {
    const source = fs.readFileSync(path.join(FIXTURES, relative), 'utf8');
    const document = parseNginx(source, `file:///${relative}`);
    const servers = [...walk(document.directives)].filter((directive) => directive.name === 'server' && directive.block);
    if (servers.length === 0) return;
    const result = convertNginx(source, document, CONVERT_TO_CADDY);
    const code = result.content.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');
    expect(code.split('{').length).toBe(code.split('}').length);
  });
});

function realConfigFiles(): string[] {
  const result: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory() && entry.name !== 'ingress' && entry.name !== 'certs') visit(absolute);
      else if (entry.isFile() && !entry.name.endsWith('.json') && !entry.name.endsWith('.pem')) result.push(path.relative(FIXTURES, absolute));
    }
  };
  visit(FIXTURES);
  return result;
}

function* walk(directives: readonly import('../../server/src/parser/ast').Directive[]): Generator<import('../../server/src/parser/ast').Directive> {
  for (const directive of directives) {
    yield directive;
    if (directive.block) yield* walk(directive.block.children);
  }
}
