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
