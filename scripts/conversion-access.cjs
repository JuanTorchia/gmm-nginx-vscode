const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { CADDY_IMAGE, CADDY_UPSTREAM, NGINX_IMAGE, NGINX_UPSTREAM, TRAEFIK_IMAGE } = require('./conversion-behavior.cjs');

const execFile = promisify(childProcess.execFile);

/** Sends the numbered request files in batches from inside the container and prints one status line for each. */
const CLIENT = `
request() { (cat "/configs/requests/$1"; sleep "$2") | nc 127.0.0.1 80 2>/dev/null | head -n 1 > "/tmp/status-$1"; }
# Traefik answers 404 until it has loaded the routes.
for try in $(seq 50); do request 0 0.1; grep -q -v ' 404 ' /tmp/status-0 && break; sleep 0.1; done
[ -s /tmp/status-0 ] || { cat /tmp/log >&2; exit 1; }
total=$(ls /configs/requests | wc -l)
index=0
pids=
while [ $index -lt $total ]; do
  request $index 0.4 & pids="$pids $!"
  index=$((index + 1))
  if [ $((index % 40)) = 0 ]; then wait $pids; pids=; fi
done
# Without arguments 'wait' would wait for the server too.
[ -z "$pids" ] || wait $pids
index=0
while [ $index -lt $total ]; do
  # Proxies answer 499 or 502 when they notice that nc closed its side first.
  case "$(cat /tmp/status-$index)" in ''|*' 499 '*|*' 502 '*) request $index 2 ;; esac
  echo "$(cat /tmp/status-$index)"
  index=$((index + 1))
done
cat /tmp/log >&2
`;

const PATHS = [
  '/open/ok', '/', '/a', '/private', '/private/s.txt', '/private/open/s.txt', '/private.html', '//private/s.txt', '/%70rivate/s.txt', '/open/../private/s.txt',
  '/PRIVATE/s.txt', '/OPEN/s.txt', '/open/s.txt', '/open/.env', '/open/sub/s.txt', '/.git/config', '/.well-known/x', '/old/s.txt', '/old/x', '/x.php', '/api/s.txt', '/api/private/s.txt',
];

const proxy = 'proxy_pass http://127.0.0.1:9000;';
const login = 'auth_basic "Private area"; auth_basic_user_file /configs/users;';
const BOB = { headers: ['Authorization: Basic Ym9iOnNlY3JldA=='] };
const BOTH = ['caddy', 'traefik'];

const BOT = { headers: ['User-Agent: BadBot'] };
const IS_BOT = 'map $http_user_agent $is_bot { default 0; ~*bot 1; }\n';

/**
 * No converted config may answer a request nginx rejects. `loose` names the targets that may also reject
 * requests nginx answers, because they cannot express a restriction and deny instead; every other case must agree.
 */
const CASES = [
  { name: 'denied location', server: `location / { ${proxy} }\nlocation /private { deny all; ${proxy} }` },
  { name: 'Unix socket', loose: ['traefik'], server: `location / { ${proxy} }\nlocation /open { proxy_pass http://unix:/tmp/upstream.sock; }\nlocation /private { deny all; proxy_pass http://unix:/tmp/upstream.sock; }` },
  { name: 'address denied', server: `location / { ${proxy} }\nlocation /private { allow 10.0.0.0/8; allow 2001:db8::/32; deny all; ${proxy} }` },
  { name: 'address allowed', server: `location / { ${proxy} }\nlocation /private { allow 10.0.0.1; allow 127.0.0.0/8; deny all; ${proxy} }\nlocation /api { deny 127.0.0.1; allow all; ${proxy} }` },
  { name: 'rules of the server', server: `allow 10.0.0.0/8;\ndeny all;\nlocation / { ${proxy} }\nlocation /open { allow all; ${proxy} }` },
  { name: 'rules of a server without other locations', server: `deny all;\nlocation /open { allow all; ${proxy} }` },
  { name: 'replaced client address', loose: BOTH, server: `set_real_ip_from 127.0.0.1;\nlocation / { ${proxy} }\nlocation /private { allow 127.0.0.1; deny all; ${proxy} }`, variants: [{ headers: ['X-Real-IP: 203.0.113.9'] }] },
  { name: 'subrequest', loose: BOTH, server: `auth_request /check;\nlocation = /check { internal; return 403; }\nlocation /open { auth_request off; ${proxy} }\nlocation / { ${proxy} }` },
  { name: 'password of a location', loose: ['caddy'], server: `location / { ${proxy} }\nlocation /private { ${login} ${proxy} }`, variants: [BOB] },
  { name: 'password of the server', loose: ['caddy'], server: `${login}\nlocation / { ${proxy} }\nlocation /open { auth_basic off; ${proxy} }`, variants: [BOB] },
  { name: 'password or address', loose: BOTH, server: `location /open { ${proxy} }\nlocation /private { satisfy any; allow 127.0.0.1; deny all; ${login} ${proxy} }\nlocation / { satisfy any; allow 10.0.0.1; deny all; ${login} ${proxy} }`, variants: [BOB] },
  { name: 'password and address', loose: ['caddy'], server: `location /open { ${proxy} }\nlocation / { deny 127.0.0.1; ${login} ${proxy} }`, variants: [BOB] },
  { name: 'limited methods', server: `location / { ${proxy} }\nlocation /private { limit_except GET { deny all; } ${proxy} }`, variants: [{ method: 'POST' }, { method: 'HEAD' }] },
  { name: 'internal location', server: `location / { ${proxy} }\nlocation /private { internal; ${proxy} }` },
  { name: 'condition of the server', server: `if ($http_x_key != "s") { return 403; }\nlocation / { ${proxy} }\nlocation /private { ${proxy} }`, variants: [{ headers: ['X-Key: s'] }, { headers: ['X-Key: other'] }] },
  { name: 'conditions of a location', loose: ['traefik'], server: `location / { ${proxy} }\nlocation /private {\nif ($request_method !~ ^(GET|HEAD)$) { return 405; }\nif ($http_user_agent ~* "bad|^$") { return 403; }\nif ($args ~ evil) { return 403; }\n${proxy}\n}`, variants: [{ method: 'POST' }, { headers: ['User-Agent: BadBot'] }, { headers: ['User-Agent: ok'] }] },
  { name: 'condition before a redirect', server: `location /open { ${proxy} }\nlocation / {\nif ($http_x_key != "s") { return 403; }\nreturn 302 /open/;\n}`, variants: [{ headers: ['X-Key: s'] }] },
  { name: 'redirect between conditions', server: `if ($http_x_key = bad) { return 403; }\nif ($http_x_go = 1) { return 301 https://new.test/; }\nif ($http_x_key = late) { return 403; }\nlocation / { ${proxy} }\nlocation /private { deny all; ${proxy} }`, variants: [{ headers: ['X-Go: 1'] }, { headers: ['X-Go: 1', 'X-Key: bad'] }, { headers: ['X-Go: 1', 'X-Key: late'] }, { headers: ['X-Key: late'] }] },
  { name: 'condition on the host', server: `if ($host != $server_name) { return 444; }\nlocation / { ${proxy} }` },
  { name: 'unknown condition', loose: BOTH, server: `set $block 0;\nif ($uri ~ private) { set $block 1; }\nif ($block = 1) { return 403; }\nlocation / { ${proxy} }` },
  { name: 'return of the server', server: `return 403;\nlocation / { ${proxy} }` },
  { name: 'rejected locations', server: `location / { return 403; }\nlocation /open { ${proxy} }\nlocation = /a { ${proxy} }\nlocation = /private.html { return 404; }` },
  { name: 'regex location', server: `location / { ${proxy} }\nlocation ~ /\\.git { deny all; }\nlocation ~* \\.PHP$ { deny all; }\nlocation /private { deny all; }\nlocation ~ \\.txt$ { ${proxy} }` },
  { name: 'regex location with lookahead', loose: BOTH, server: `location / { ${proxy} }\nlocation ~ /\\.(?!well-known) { deny all; }` },
  ...['return 403;', 'deny all;'].map((rule) => ({ name: `predicate location with ${rule}`, loose: BOTH, http: IS_BOT, server: `location $is_bot { ${rule} }\nlocation / { ${proxy} }\nlocation = /a { ${proxy} }\nlocation ^~ /open { ${proxy} }\nlocation ~ \\.txt$ { ${proxy} }`, variants: [BOT] })),
  { name: 'predicate location with a proxy', loose: BOTH, http: IS_BOT, server: `location / { ${proxy} }\nlocation /private { deny all; }\nlocation $is_bot { allow 127.0.0.1; deny all; ${proxy} }`, variants: [BOT] },
  { name: 'nested predicate location', loose: BOTH, http: IS_BOT, server: `location / { ${proxy} }\nlocation /private {\n${proxy}\nlocation $is_bot { deny all; }\n}`, variants: [BOT] },
  { name: 'longer prefix below ^~', server: `location / { ${proxy} }\nlocation ^~ /private { ${proxy} }\nlocation /private/open { deny all; }\nlocation ~ \\.env$ { deny all; }` },
  { name: 'nested locations', server: `location / { ${proxy} }\nlocation /open {\n${proxy}\nlocation ~ \\.env$ { deny all; }\nlocation /open/sub { return 403; }\n}` },
  { name: 'rewrite to a denied location', loose: ['traefik'], server: `location / { ${proxy} }\nlocation /private { deny all; }\nlocation /old {\nrewrite ^/old/(.*\\.txt)$ /private/$1 last;\nrewrite ^/old/(.*)$ /open/$1 last;\n${proxy}\n}` },
  { name: 'rewrite of the server', loose: ['traefik'], server: `rewrite ^/old/(.*)$ /private/$1 last;\nlocation / { ${proxy} }\nlocation /private { deny all; }` },
  { name: 'rewrite to an open location', server: `location / { ${proxy} }\nlocation /private { deny all; }\nlocation /old { rewrite ^ /open/ok last; ${proxy} }\nlocation /api { rewrite ^/api/s /private/s.txt last; ${proxy} }` },
  { name: 'rewrite with lookahead', loose: BOTH, server: `location / { ${proxy} }\nlocation /private { deny all; }\nlocation /old { rewrite ^/old/(?!x)(.*)$ /private/$1 last; ${proxy} }` },
  { name: 'stripped prefix', server: `location / { ${proxy} }\nlocation /api/ { proxy_pass http://127.0.0.1:9000/; }\nlocation /api/private/ { deny all; proxy_pass http://127.0.0.1:9000/; }` },
];

/** Serve every case with nginx and both converted configs, and fail when a converted config is more permissive. */
async function checkAccess(convert) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-nginx-access-'));
  fs.chmodSync(directory, 0o755); // The nginx workers read the password file as another user.
  try {
    fs.writeFileSync(path.join(directory, 'users'), 'bob:{SHA}5en6G6MezRroT3XKqkdPOmY/BfQ=\n');
    const cases = CASES.map((testCase, index) => ({
      loose: [],
      ...testCase,
      host: `case${index}.test`,
      source: `${testCase.http ?? ''}server {\nlisten 80;\nserver_name case${index}.test;\n${testCase.server}\n}\n`,
    }));
    const nginx = `events {}\nhttp {\n${NGINX_UPSTREAM}\n${cases.map((testCase) => testCase.source).join('')}}\n`;
    const caddy = CADDY_UPSTREAM + cases.map((testCase) => convert(testCase.source, 'caddy')).join('\n');
    // Each server is converted on its own: a real_ip module in one of them must not affect the others.
    fs.mkdirSync(path.join(directory, 'traefik'));
    cases.forEach((testCase, index) => fs.writeFileSync(path.join(directory, 'traefik', `case${index}.yml`),
      convert(testCase.source, 'traefik').replace(/"nginx-(?=1-|deny)|^( +)nginx-(?=1-|deny)/gm, (match) => match.replace('nginx-', `c${index}-`))));
    // Traefik cannot answer by itself, so its upstream redirects: only an error status counts as rejected.
    fs.writeFileSync(path.join(directory, 'traefik', 'upstream.yml'), TRAEFIK_UPSTREAM);
    const requests = cases.flatMap((testCase) =>
      [{}, ...(testCase.variants ?? [])].flatMap((variant) => PATHS.map((uri) => ({ ...variant, uri, host: testCase.host, testCase }))));
    fs.mkdirSync(path.join(directory, 'requests'));
    requests.forEach(({ method = 'GET', uri, host, headers = [] }, index) =>
      fs.writeFileSync(path.join(directory, 'requests', String(index)), [`${method} ${uri} HTTP/1.1`, `Host: ${host}`, 'Connection: close', ...headers, '', ''].join('\r\n')));
    fs.writeFileSync(path.join(directory, 'client.sh'), CLIENT);

    const [expected, ...actual] = await Promise.all([
      serve(directory, 'nginx.conf', nginx, NGINX_IMAGE, 'nginx -g "daemon off;" -c /configs/nginx.conf', requests.length),
      serve(directory, 'Caddyfile', caddy, CADDY_IMAGE, 'caddy run --config /configs/Caddyfile', requests.length),
      serve(directory, 'unused', '', TRAEFIK_IMAGE,
        'traefik --entrypoints.web.address=:80 --entrypoints.upstream.address=:9000 --providers.file.directory=/configs/traefik', requests.length),
    ]);
    const failures = [];
    BOTH.forEach((target, targetIndex) => requests.forEach(({ testCase, method = 'GET', uri, headers = [] }, index) => {
      const [source, converted] = [expected[index], actual[targetIndex][index]];
      const problem = source >= 400 && converted < 400 ? 'opens' : source < 400 && converted >= 400 && !testCase.loose.includes(target) ? 'blocks' : undefined;
      if (problem) failures.push(`${target} ${problem} "${testCase.name}": ${method} ${uri} ${headers.join(', ')} (nginx ${source}, converted ${converted})`);
    }));
    if (failures.length > 0) throw new Error(`Converted configs change who has access:\n${failures.join('\n')}`);
    console.log(`Compared access to ${requests.length} requests with nginx in the converted Caddy and Traefik configs.`);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const TRAEFIK_UPSTREAM = `
http:
  routers:
    upstream:
      rule: PathPrefix(\`/\`)
      entryPoints: [upstream]
      service: noop@internal
      middlewares: [upstream]
  middlewares:
    upstream:
      redirectRegex:
        regex: .*
        replacement: http://upstream.test/
`;

/** Run one server without network access and return the status of every request, in order. */
async function serve(directory, file, config, image, command, count) {
  fs.writeFileSync(path.join(directory, file), config);
  const { stdout, stderr } = await execFile('docker', [
    'run', '--rm', '--init', '--network', 'none', '-v', `${directory}:/configs:ro`, '--entrypoint', 'timeout', image, '120',
    'sh', '-c', `(${command}) >/tmp/log 2>&1 &\n. /configs/client.sh`,
  ], { maxBuffer: 64 * 1024 * 1024 });
  const statuses = stdout.trimEnd().split('\n').map((line) => Number(/^HTTP\/1\.1 (\d{3})/.exec(line)?.[1]));
  if (statuses.length !== count || statuses.some(Number.isNaN)) throw new Error(`${image} did not answer every request:\n${stderr.slice(-4000)}`);
  return statuses;
}

module.exports = { checkAccess };
