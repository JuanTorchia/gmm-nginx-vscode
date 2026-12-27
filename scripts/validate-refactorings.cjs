const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL, fileURLToPath } = require('node:url');
const { NGINX_IMAGE } = require('./conversion-behavior.cjs');
const { provideRefactorings } = require('../server/out/codeactions/refactorProvider.js');
const { formatText } = require('../server/out/formatting/formatter.js');
const { PathResolver } = require('../server/out/navigation/pathResolver.js');
const { provideRename } = require('../server/out/navigation/workspaceSymbols.js');
const { parseNginx } = require('../server/out/parser/parser.js');

const MAIN = 'events {}\nhttp {\n    include conf.d/*.conf;\n}\n';
const APP = 'upstream app_v1 {\n    server 127.0.0.1:9001;\n}\nupstream app_v2 {\n    server 127.0.0.1:9002;\n}\nserver {\n    listen 9001;\n    return 200 v1;\n}\nserver {\n    listen 9002;\n    return 200 v2;\n}\n';
const site = (body) => `server {\n    listen 80;\n${body}\n}\n`;
const rename = (file, find, newName) => ({ file, find, run: (document, position, root) => provideRename(document, position, newName, { openDocuments: new Map(), workspaceRoots: [root] }) });
const refactor = (title, file, find, lines = 0) => ({
  file,
  find,
  run: (document, position, root, text) => provideRefactorings({
    document,
    text,
    range: lines ? { start: { line: position.line, character: 0 }, end: { line: position.line + lines, character: 0 } } : { start: position, end: position },
    paths: new PathResolver(fileURLToPath(document.uri), [root]),
    canCreateFiles: true,
  }).find((action) => action.title.startsWith(title))?.edit,
});
const format = (file) => ({ file, find: '', run: (document, _position, _root, text) => ({ changes: { [document.uri]: [{ range: { start: { line: 0, character: 0 }, end: endOf(text) }, newText: formatText(text, { tabSize: 2, insertSpaces: true }) }] } }) });

/** Each edit must leave a config that loads and answers every request as before. */
const CASES = [
  {
    name: 'rename an upstream used through map, set, a template and a map include',
    files: {
      'conf.d/app.conf': APP,
      'conf.d/maps.conf': 'map $arg_v $by_map {\n    default app_v1;\n    2 app_v2;\n    include tenants.map;\n}\nmap $by_set $label {\n    default other;\n    app_v1 first;\n}\n',
      'tenants.map': 'acme "app_v1";\n',
      'conf.d/site.conf': site(`    set $by_set app_v1;
    location /map { proxy_pass http://$by_map; }
    location /set { proxy_pass http://$by_set$request_uri; }
    location /uri { proxy_pass http://app_v1$request_uri; }
    location ~ ^/capture(/.*)$ { proxy_pass http://app_v1$1; }
    location /label { return 200 $label; }
    location /if { if ($by_set = app_v1) { return 200 matched; } return 200 missed; }`),
      'templates/tpl.conf.template': 'server {\n    listen 81;\n    location / { proxy_pass http://app_v1; }\n}\n',
    },
    edit: rename('conf.d/app.conf', 'app_v1', 'app_stable'),
    requests: [':80/map', ':80/map?v=2', ':80/map?v=acme', ':80/set', ':80/uri', ':80/capture/x', ':80/label', ':80/if', ':81/'],
  },
  {
    name: 'inline an include that shares its line',
    files: {
      'conf.d/site.conf': site('    location /open { return 200 open; }\n    location / { include snippets/x.conf; deny all; }'),
      'snippets/x.conf': 'default_type text/plain;\nalias /etc/nginx/snippets/; # files',
    },
    edit: refactor('Inline', 'conf.d/site.conf', 'include'),
    requests: [':80/open', ':80/x.conf'],
  },
  {
    name: 'inline an include with a multi-line string',
    files: { 'conf.d/site.conf': site('    include snippets/x.conf;'), 'snippets/x.conf': 'return 200 "a\n  b\nc";\n' },
    edit: refactor('Inline', 'conf.d/site.conf', 'include'),
    requests: [':80/'],
  },
  {
    name: 'extract the selected lines only',
    files: { 'conf.d/site.conf': site('    location / {\n        default_type text/plain;\n        return 200 "a\n            b";\n    }\n    location /x { return 204; }') },
    edit: refactor('Extract', 'conf.d/site.conf', 'default_type', 3),
    check: (files) => files['conf.d/site.conf'].includes('location /x') && files['snippets/location-4.conf'].startsWith('default_type'),
    requests: [':80/', ':80/x'],
  },
  {
    name: 'format an aligned log_format',
    files: { 'conf.d/site.conf': `log_format main '$remote_addr '\n                '$status';\n${site('  access_log /dev/null main;\n  add_header X-A "a\n   b";\n  return 200 ok;')}` },
    edit: format('conf.d/site.conf'),
    check: (files) => files['conf.d/site.conf'].startsWith("log_format main '$remote_addr '\n                '$status';\n"),
    requests: [':80/'],
  },
];

/** Without a main nginx.conf the include would resolve against another folder, and `stream` and `mail` have no HTTP redirects, so nothing may be offered. */
const NOT_OFFERED = [
  { name: 'extract without nginx.conf', files: { 'conf.d/site.conf': site('    gzip on;\n    etag off;') }, edit: refactor('Extract', 'conf.d/site.conf', 'gzip', 2), main: null },
  { name: 'extract next to an nginx.conf that is only a server', files: { 'conf.d/site.conf': site('    gzip on;\n    etag off;') }, edit: refactor('Extract', 'conf.d/site.conf', 'gzip', 2), main: site('    return 204;') },
  { name: 'HTTPS redirect in stream', files: { 'stream.conf': 'server {\n    listen 443 ssl;\n    server_name a.test;\n    proxy_pass 127.0.0.1:9001;\n}\n' }, edit: refactor('Add HTTP to HTTPS', 'stream.conf', 'listen'), main: 'events {}\nstream {\n    include stream.conf;\n}\n' },
  { name: 'HTTPS redirect in mail', files: { 'mail.conf': 'server {\n    listen 993 ssl;\n    server_name a.test;\n    protocol imap;\n}\n' }, edit: refactor('Add HTTP to HTTPS', 'mail.conf', 'listen'), main: 'events {}\nmail {\n    include mail.conf;\n}\n' },
];

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-nginx-refactorings-'));
  try {
    const results = await Promise.all(CASES.map(async (testCase, index) => {
      const before = path.join(root, `${index}-before`);
      const after = path.join(root, `${index}-after`);
      for (const directory of [before, after]) writeFiles(directory, { 'nginx.conf': MAIN, ...testCase.files });
      const edit = editFor(testCase.edit, after);
      if (!edit) return `${testCase.name}: not offered`;
      applyEdit(edit);
      if (testCase.check && !testCase.check(readFiles(after))) return `${testCase.name}: unexpected text\n${JSON.stringify(readFiles(after), null, 2)}`;
      const [expected, actual] = await Promise.all([serve(before, testCase.requests), serve(after, testCase.requests)]);
      if (expected.includes(' 000') || expected.includes(' 502')) throw new Error(`${testCase.name}: the original config does not work:\n${expected}`);
      return expected === actual ? undefined : `${testCase.name}\n--- before\n${expected}\n--- after\n${actual}`;
    }));
    NOT_OFFERED.forEach((testCase, index) => {
      const directory = path.join(root, `not-offered-${index}`);
      writeFiles(directory, { ...testCase.files, ...(testCase.main && { 'nginx.conf': testCase.main }) });
      if (editFor(testCase.edit, directory)) results.push(`${testCase.name}: offered`);
    });
    const failures = results.filter(Boolean);
    if (failures.length > 0) throw new Error(`Edits changed what nginx does:\n${failures.join('\n\n')}`);
    console.log(`Compared nginx before and after ${CASES.length} edits.`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function writeFiles(directory, files) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(directory, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function readFiles(directory) {
  const names = fs.readdirSync(directory, { recursive: true }).filter((name) => fs.statSync(path.join(directory, name)).isFile());
  return Object.fromEntries(names.map((name) => [name.split(path.sep).join('/'), fs.readFileSync(path.join(directory, name), 'utf8')]));
}

function editFor({ file, find, run }, root) {
  const absolute = path.join(root, file);
  const text = fs.readFileSync(absolute, 'utf8');
  const before = text.slice(0, text.indexOf(find)).split('\n');
  const position = { line: before.length - 1, character: before.at(-1).length };
  return run(parseNginx(text, pathToFileURL(absolute).toString()), position, root, text);
}

function applyEdit({ changes, documentChanges }) {
  for (const change of documentChanges ?? Object.entries(changes).map(([uri, edits]) => ({ textDocument: { uri }, edits }))) {
    if (change.kind === 'create') {
      const file = fileURLToPath(change.uri);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, '', { flag: 'wx' });
      continue;
    }
    const file = fileURLToPath(change.textDocument.uri);
    let text = fs.readFileSync(file, 'utf8');
    const starts = [0, ...[...text.matchAll(/\n/g)].map((match) => match.index + 1)];
    const offset = ({ line, character }) => starts[line] + character;
    for (const { range, newText } of [...change.edits].sort((a, b) => offset(b.range.start) - offset(a.range.start))) {
      text = text.slice(0, offset(range.start)) + newText + text.slice(offset(range.end));
    }
    fs.writeFileSync(file, text);
  }
}

function endOf(text) {
  const lines = text.split('\n');
  return { line: lines.length - 1, character: lines.at(-1).length };
}

/** `nginx -t`, then the status and body of every request, from a container without network access. */
function serve(directory, requests) {
  const script = [
    'rm -rf /etc/nginx/conf.d/* && cp -r /configs/. /etc/nginx/ || exit 1',
    '/docker-entrypoint.sh nginx -t >/tmp/log 2>&1 || { cat /tmp/log; exit 0; }',
    'nginx >/tmp/log 2>&1 || { cat /tmp/log; exit 0; }',
    ...requests.map((request) => `curl -s --max-time 5 -w ' %{http_code}\\n' 'http://127.0.0.1${request}'`),
  ].join('\n');
  return new Promise((resolve, reject) => {
    const args = ['run', '--rm', '--init', '--network', 'none', '-v', `${directory}:/configs:ro`, '--entrypoint', 'timeout', NGINX_IMAGE, '60', 'sh', '-c', script];
    childProcess.execFile('docker', args, { encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error && !stdout) reject(new Error(`Could not run ${NGINX_IMAGE}: ${stderr || error.message}`));
      else resolve(stdout);
    });
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
