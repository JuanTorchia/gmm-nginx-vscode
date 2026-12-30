const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NGINX_IMAGE = 'nginx:1.31-alpine';
const CADDY_IMAGE = 'caddy:2.11.9';
const TRAEFIK_IMAGE = 'traefik:v3.8';

/** Answers every request with the URI, `Host` and `X-Up` the upstream received, so a lost or extra prefix or header shows up in the body. */
const NGINX_UPSTREAM = 'server { listen 9000; listen unix:/tmp/upstream.sock; location / { return 200 "$request_uri $http_host $http_x_up"; } }';
const CADDY_UPSTREAM = 'http://:9000 {\n  respond "{uri} {hostport} {header.X-Up}"\n}\nhttp://:9001 {\n  bind unix//tmp/upstream.sock\n  respond "{uri} {hostport} {header.X-Up}"\n}\n';
const TRAEFIK_UPSTREAM = `read -r method uri version
while read -r name value; do
  value=$(printf %s "$value" | tr -d '\\r')
  case "$name" in [Hh]ost:) host=$value ;; [Xx]-[Uu]p:) up=$value ;; ''|"$(printf '\\r')") break ;; esac
done
body="$uri $host $up"
printf 'HTTP/1.1 200 OK\\r\\nContent-Length: %s\\r\\nConnection: close\\r\\n\\r\\n%s' "\${#body}" "$body"`;

const CASES = [
  {
    name: 'deny',
    targets: ['caddy'],
    server: `
  location / { return 200 root; }
  location /app/ { return 200 app; }
  location ~ \\.php$ { return 403; }
  location ~* \\.(env|sql)$ { return 403; }
  location = /private.html { return 403; }`,
    requests: ['/', '/index.php', '/app/index.php', '/app/x', '/.env', '/dump.SQL', '/xphp', '/private.html'],
  },
  {
    name: 'redirect',
    targets: ['caddy', 'traefik'],
    server: '\n  return 301 https://$host$request_uri;',
    requests: ['/', '/a/b?x=1'],
  },
  {
    name: 'redirect location',
    targets: ['caddy'],
    server: `
  location = /old { return 302 /new; }
  location ~ ^/legacy/\\d+$ { return 308 https://new.test/; }
  location / { return 200 root; }`,
    requests: ['/old', '/legacy/12', '/legacy/x'],
  },
  {
    name: 'redirect with location captures',
    targets: ['caddy'],
    server: `
  location ~ ^/old/(\\d+)/(.*)$ { return 301 /new/$2/$1; }
  location ~ ^/user/(?<id>[^/]+)$ { return 302 https://new.test/u/$id; }
  location / { return 200 root; }`,
    requests: ['/old/1/a', '/old/1/a/b?x=1', '/user/ann', '/old/x'],
  },
  {
    name: 'several middleware types',
    targets: ['caddy', 'traefik'],
    server: `
  add_header X-Site a;
  gzip on;
  client_max_body_size 1m;
  location /api/ { proxy_pass http://127.0.0.1:9000/; proxy_set_header X-Up b; }
  location / { proxy_pass http://127.0.0.1:9000; }`,
    requests: ['/api/users?id=1', '/other'],
  },
  {
    name: 'proxy_pass',
    targets: ['caddy', 'traefik'],
    server: `
  location /api/ { proxy_pass http://127.0.0.1:9000/; }
  location /keep/ { proxy_pass http://127.0.0.1:9000; }
  location = /exact { proxy_pass http://127.0.0.1:9000/; }
  location / { proxy_pass http://127.0.0.1:9000/; }`,
    requests: ['/api/users?id=1', '/api/', '/keep/users', '/exact', '/other?x=1'],
  },
  {
    name: 'Unix socket',
    targets: ['caddy'],
    http: 'upstream socket { server unix:/tmp/upstream.sock fail_timeout=0; }\n',
    server: `
  location /api/ { proxy_pass http://unix:/tmp/upstream.sock:/; }
  location /named/ { proxy_pass http://socket/; }
  location / { proxy_pass http://unix:/tmp/upstream.sock; }`,
    requests: ['/api/users?id=1', '/named/users', '/other?x=1'],
  },
  {
    name: 'redirect of Certbot',
    targets: ['caddy', 'traefik'],
    server: `
  if ($host = HOST) {
    return 301 https://$host$request_uri;
  }
  return 404;`,
    requests: ['/', '/a/b?x=1'],
  },
  {
    name: 'inherited headers',
    targets: ['caddy', 'traefik'],
    server: `
  add_header X-Site server;
  proxy_set_header Host $host;
  proxy_set_header X-Up server;
  location / { proxy_pass http://127.0.0.1:9000; }
  location /own/ { add_header X-Own location; proxy_set_header X-Up location; proxy_pass http://127.0.0.1:9000; }`,
    requests: ['/', '/own/x'],
  },
  {
    name: 'static files and FastCGI',
    targets: ['caddy', 'traefik'],
    refused: true,
    server: `
  root /usr/share/nginx/html;
  location /spa/ { try_files $uri /index.html; }
  location /assets/ { alias /usr/share/nginx/html/; }
  location ~ \\.php$ { fastcgi_pass unix:/run/php.sock; }`,
    requests: ['/spa/x', '/assets/index.html', '/x.php', '/index.html'],
  },
];

/** Serve each case with nginx and with every converted config, and compare status, added headers, Location and body. */
function checkBehavior(convert) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-nginx-behavior-'));
  const failures = [];
  let compared = 0;
  try {
    CASES.forEach((testCase, index) => {
      testCase.host = `case${index}.test`;
      testCase.source = `${testCase.http ?? ''}server {\n  listen 80;\n  server_name ${testCase.host};${testCase.server.replaceAll('HOST', testCase.host)}\n}\n`;
    });
    const nginx = `events {}\nhttp {\n${NGINX_UPSTREAM}\n${CASES.map((testCase) => testCase.source).join('')}}\n`;
    const expected = serve(directory, 'nginx.conf', nginx, NGINX_IMAGE, 'nginx -c /configs/nginx.conf', CASES);

    const compare = (target, actual) => {
      for (const [key, response] of Object.entries(actual)) {
        compared += 1;
        const refused = CASES.some((testCase) => testCase.refused && key.startsWith(`${testCase.host}/`));
        // What is not converted must fail instead of answering with an empty 200.
        if (refused ? Number(response.split(' ')[0]) < 400 : response !== expected[key]) failures.push(`${target} ${key}\n  nginx:     ${expected[key]}\n  converted: ${response}`);
      }
    };
    const caddyCases = CASES.filter((testCase) => testCase.targets.includes('caddy'));
    const caddy = CADDY_UPSTREAM + caddyCases.map((testCase) => convert(testCase.source, 'caddy')).join('\n');
    compare('caddy', serve(directory, 'Caddyfile', caddy, CADDY_IMAGE, 'caddy run --config /configs/Caddyfile', caddyCases));

    const traefikCases = CASES.filter((testCase) => testCase.targets.includes('traefik'));
    // One conversion of all servers keeps the generated router names unique.
    const traefik = convert(traefikCases.map((testCase) => testCase.source).join(''), 'traefik');
    fs.writeFileSync(path.join(directory, 'upstream.sh'), TRAEFIK_UPSTREAM);
    compare('traefik', serve(directory, 'dynamic.yml', traefik, TRAEFIK_IMAGE,
      'nc -lk -p 9000 -e sh /configs/upstream.sh & traefik --entrypoints.web.address=:80 --providers.file.filename=/configs/dynamic.yml', traefikCases));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  if (failures.length > 0) throw new Error(`Converted configs behave differently:\n${failures.join('\n')}`);
  console.log(`Compared ${compared} live responses of converted configs with nginx.`);
}

/** Run one server without network access and return `{ "<host><path>": "status location body" }`. */
function serve(directory, file, config, image, command, cases) {
  fs.writeFileSync(path.join(directory, file), config);
  const requests = cases.flatMap(({ host, requests: paths }) => paths.map((uri) => ({ host, uri })));
  const send = ({ host, uri }) => `printf '%s\\r\\n' 'GET ${uri} HTTP/1.1' 'Host: ${host}' 'Connection: close' ''`;
  const script = [
    `(${command}) >/tmp/log 2>&1 &`,
    // Ready once the first case stops answering with a connection error or Traefik's 404 for routes not loaded yet.
    `for i in $(seq 50); do ${send(requests[0])} | nc 127.0.0.1 80 2>/dev/null | grep -q '^HTTP/1.1 [^4]' && break; sleep 0.2; done`,
    // Proxies drop a request when the client closes its side early, so hold it open. The staggered start and the long
    // hold leave room for the upstream's `nc`, whose tiny accept queue makes concurrent connections retry after 1 s.
    ...requests.map((request, index) => `(${send(request)}; sleep 5) | nc 127.0.0.1 80 >/tmp/response-${index} &\npids="$pids $!"; sleep 0.05`),
    'wait $pids',
    ...requests.map((_, index) => `cat /tmp/response-${index}; echo; echo ---end---`),
    'cat /tmp/log >&2',
  ].join('\n');
  const result = childProcess.spawnSync(
    'docker',
    ['run', '--rm', '--init', '--network', 'none', '-v', `${directory}:/configs:ro`, '--entrypoint', 'timeout', image, '60', 'sh', '-c', script],
    { encoding: 'utf8' },
  );
  if (result.error) throw new Error(`${image}: could not run Docker: ${result.error.message}`);
  const responses = result.stdout.replaceAll('\r', '').split('\n---end---\n').slice(0, requests.length);
  if (responses.length !== requests.length || responses.some((response) => !response.startsWith('HTTP/'))) {
    throw new Error(`${image} did not answer every request:\n${result.stderr}\n${result.stdout}`);
  }
  return Object.fromEntries(responses.map((response, index) => [`${requests[index].host}${requests[index].uri}`, summarize(response, requests[index].host)]));
}

function summarize(response, host) {
  const [head, ...rest] = response.split('\n\n');
  const status = head.split(' ')[1];
  const location = /^location: (.*)$/im.exec(head)?.[1];
  // Error and redirect pages are each server's own HTML; only a 200 body carries the handler's answer.
  const body = status === '200' ? rest.join('\n\n').trim() : '';
  const headers = [...head.matchAll(/^(x-(?:site|own): .*)$/gim)].map((match) => match[1].toLowerCase()).sort().join(' ');
  return [status, headers, location && (URL.canParse(location, `http://${host}`) ? new URL(location, `http://${host}`).href : location), body].filter(Boolean).join(' ');
}

module.exports = { CADDY_IMAGE, CADDY_UPSTREAM, NGINX_IMAGE, NGINX_UPSTREAM, TRAEFIK_IMAGE, checkBehavior };
