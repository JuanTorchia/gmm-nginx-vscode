#!/usr/bin/env node
// Regenerates test/fixtures/nginx-source-arity.json: the argument count each
// directive accepts according to its ngx_command_t flags in the nginx source.
// test/catalog/sourceArity.test.ts compares it with the catalog built from the
// docs, which are sometimes narrower than nginx itself (`stub_status on;`).
// Also writes server/src/data/unique-directives.json: the directives whose
// handler refuses a second occurrence in the same block ("is duplicate").
// Run with `npm run source-arity:generate`.
//
//   --source <dir>   use an extracted nginx source tree instead of downloading
//   --check          fail if the latest nginx release differs from the committed file

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DOWNLOADS = 'https://nginx.org/download/';
const OUTPUT = path.resolve(__dirname, '..', 'test', 'fixtures', 'nginx-source-arity.json');
const UNIQUE_OUTPUT = path.resolve(__dirname, '..', 'server', 'src', 'data', 'unique-directives.json');

// Argument masks from src/core/ngx_conf_file.h.
const ARG_COUNTS = {
  NGX_CONF_NOARGS: [0],
  NGX_CONF_TAKE1: [1],
  NGX_CONF_TAKE2: [2],
  NGX_CONF_TAKE3: [3],
  NGX_CONF_TAKE4: [4],
  NGX_CONF_TAKE5: [5],
  NGX_CONF_TAKE6: [6],
  NGX_CONF_TAKE7: [7],
  NGX_CONF_TAKE12: [1, 2],
  NGX_CONF_TAKE13: [1, 3],
  NGX_CONF_TAKE23: [2, 3],
  NGX_CONF_TAKE123: [1, 2, 3],
  NGX_CONF_TAKE1234: [1, 2, 3, 4],
  NGX_CONF_FLAG: [1],
};
const OPEN_ENDED = { NGX_CONF_ANY: 0, NGX_CONF_1MORE: 1, NGX_CONF_2MORE: 2 };

function parseArgs(argv) {
  const args = { source: undefined, check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') args.source = argv[++i];
    else if (argv[i] === '--check') args.check = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

/** Accepted argument range for a `|`-separated ngx_command_t type, or undefined if it has no argument mask. */
function arityFromFlags(flags) {
  const counts = [];
  let open;
  for (const flag of flags.split('|').map((part) => part.trim())) {
    if (flag in ARG_COUNTS) counts.push(...ARG_COUNTS[flag]);
    if (flag in OPEN_ENDED) open = Math.min(open ?? Infinity, OPEN_ENDED[flag]);
  }
  if (open !== undefined) return { min: Math.min(open, ...counts), max: null };
  if (counts.length === 0) return undefined;
  return { min: Math.min(...counts), max: Math.max(...counts) };
}

function familyFor(relativeFile) {
  const top = relativeFile.split('/')[1];
  return top === 'http' || top === 'stream' || top === 'mail' ? top : 'main';
}

/** Directives declared in one C file, with the module whose command table holds them. */
function parseSourceFile(source, relativeFile) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const moduleByTable = new Map();
  for (const match of text.matchAll(/ngx_module_t\s+(\w+)\s*=\s*\{\s*NGX_MODULE_V1\s*,\s*&?\w+\s*,\s*(\w+)\s*,/g)) {
    moduleByTable.set(match[2], match[1]);
  }
  const directives = [];
  for (const table of text.matchAll(/ngx_command_t\s+(\w+)\[\]\s*=\s*\{([\s\S]*?)ngx_null_command/g)) {
    const module = moduleByTable.get(table[1]);
    if (!module) continue;
    for (const command of table[2].matchAll(/\{\s*ngx_string\("([^"]+)"\)\s*,\s*([^,]+),\s*(\w+)/g)) {
      const arity = arityFromFlags(command[2]);
      if (!arity) continue;
      directives.push({ name: command[1], module, family: familyFor(relativeFile), ...arity, block: /NGX_CONF_BLOCK/.test(command[2]), handler: command[3] });
    }
  }
  return directives;
}

/** Every `char *handler(ngx_conf_t *cf, ngx_command_t *cmd, void *conf)` in a C file, as [name, body]. */
function parseHandlers(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/^(\w+)\(ngx_conf_t \*cf,\s*ngx_command_t \*cmd,\s*void \*conf\)\n\{\n([\s\S]*?)\n\}\n/gm)].map((match) => [match[1], match[2]]);
}

/**
 * True when a handler always refuses a second call: it has a single "is duplicate"
 * outside any loop. Others only refuse some values (`proxy_redirect off`, the same
 * zone in `limit_req`). A handler that hands over to another one behaves like it.
 */
function refusesDuplicates(handler, handlers) {
  const body = handlers.get(handler);
  if (body === undefined) return false;
  const [before, ...rest] = body.split('"is duplicate"');
  if (rest.length > 0) return rest.length === 1 && !/\bfor \(/.test(before);
  const delegate = /\b(ngx_\w+_slot)\(cf, cmd, conf\)/.exec(body);
  return delegate !== null && delegate[1] !== handler && refusesDuplicates(delegate[1], handlers);
}

/** Names of each family whose every ngx_command_t refuses a second occurrence. */
function uniqueDirectives(commands, handlers) {
  const unique = {};
  for (const family of ['main', 'http', 'stream', 'mail']) {
    const own = commands.filter((command) => command.family === family);
    const repeatable = new Set(own.filter((command) => !refusesDuplicates(command.handler, handlers)).map((command) => command.name));
    unique[family] = [...new Set(own.map((command) => command.name))].filter((name) => !repeatable.has(name)).sort();
  }
  return unique;
}

function collect(sourceRoot) {
  const directives = [];
  const handlers = new Map();
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.name.endsWith('.c')) {
        const source = fs.readFileSync(full, 'utf8');
        directives.push(...parseSourceFile(source, path.relative(sourceRoot, full).split(path.sep).join('/')));
        for (const [name, body] of parseHandlers(source)) handlers.set(name, body);
      }
    }
  };
  visit(path.join(sourceRoot, 'src'));
  directives.sort((a, b) => a.name.localeCompare(b.name) || a.module.localeCompare(b.module));
  return {
    arity: directives.map(({ name, module, family, min, max, block }) => ({ name, module, family, min, max, block })),
    unique: uniqueDirectives(directives, handlers),
  };
}

async function latestVersion() {
  const response = await fetch(DOWNLOADS);
  if (!response.ok) throw new Error(`GET ${DOWNLOADS} -> ${response.status}`);
  const versions = [...(await response.text()).matchAll(/nginx-(\d+)\.(\d+)\.(\d+)\.tar\.gz"/g)].map((m) => m.slice(1, 4).map(Number));
  versions.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return versions[versions.length - 1].join('.');
}

async function download(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-source-'));
  const response = await fetch(`${DOWNLOADS}nginx-${version}.tar.gz`);
  if (!response.ok) throw new Error(`GET nginx-${version}.tar.gz -> ${response.status}`);
  const tarball = path.join(dir, 'nginx.tar.gz');
  fs.writeFileSync(tarball, Buffer.from(await response.arrayBuffer()));
  execFileSync('tar', ['-xzf', tarball, '-C', dir]);
  return { dir, root: path.join(dir, `nginx-${version}`) };
}

function versionOf(sourceRoot) {
  const header = fs.readFileSync(path.join(sourceRoot, 'src', 'core', 'nginx.h'), 'utf8');
  return /#define NGINX_VERSION\s+"([^"]+)"/.exec(header)[1];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const downloaded = args.source ? undefined : await download(await latestVersion());
  const sourceRoot = args.source ?? downloaded.root;
  try {
    const { arity, unique } = collect(sourceRoot);
    const header = { source: `nginx-${versionOf(sourceRoot)}`, generator: 'scripts/generate-source-arity.cjs' };
    const outputs = [
      [OUTPUT, { ...header, directives: arity }],
      [UNIQUE_OUTPUT, { ...header, directives: unique }],
    ].map(([file, content]) => [file, JSON.stringify(content, null, 1) + '\n']);
    if (args.check) {
      const stale = outputs.filter(([file, text]) => !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text);
      for (const [file] of stale) console.error(`${path.relative(process.cwd(), file)} is out of date. Run \`npm run source-arity:generate\`, then \`npx jest test/catalog/sourceArity.test.ts\`.`);
      if (stale.length > 0) process.exit(1);
      console.log('Source arity snapshot is up to date.');
      return;
    }
    for (const [file, text] of outputs) fs.writeFileSync(file, text);
    console.log(`Wrote ${arity.length} directives from ${header.source}, ${Object.values(unique).flat().length} of them unique per block.`);
  } finally {
    if (downloaded) fs.rmSync(downloaded.dir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { arityFromFlags, parseHandlers, parseSourceFile, uniqueDirectives };
