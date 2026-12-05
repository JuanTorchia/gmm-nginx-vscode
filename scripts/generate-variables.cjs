#!/usr/bin/env node
// Regenerates server/src/data/variables.json from the nginx documentation
// (https://nginx.org/en/docs/varindex.html and the module pages it links to).
// Run with `npm run variables:generate`.
//
//   --cache <dir>  reuse downloaded pages (shared with generate-catalog.cjs)
//   --check        fail if the committed file differs from nginx.org

const fs = require('node:fs');
const path = require('node:path');
const { fetchPage, htmlToMarkdown, familyFor, DOCS_BASE } = require('./generate-catalog.cjs');

const OUTPUT = path.resolve(__dirname, '..', 'server', 'src', 'data', 'variables.json');

function parseArgs(argv) {
  const args = { cache: undefined, check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cache') args.cache = argv[++i];
    else if (argv[i] === '--check') args.check = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

/** The `<dd>` that documents `id` in a module page. */
function describe(html, id, moduleUrl) {
  const start = html.indexOf(`<dt id="${id}">`);
  if (start === -1) return '';
  const dd = html.indexOf('<dd>', start);
  const end = html.indexOf('</dd>', dd);
  return dd === -1 || end === -1 ? '' : htmlToMarkdown(html.slice(dd + 4, end), moduleUrl);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const index = await fetchPage('varindex.html', args.cache);
  const entries = [...index.matchAll(/<a href="([a-z0-9_/]+\.html)#(var_[a-z0-9_]+)">\$([a-z0-9_]+)<\/a>/g)];
  const pages = new Map();
  const variables = [];
  for (const [, modulePath, id, name] of entries) {
    if (!pages.has(modulePath)) pages.set(modulePath, await fetchPage(modulePath, args.cache));
    const url = `${DOCS_BASE}${modulePath}#${id}`;
    const { family, moduleName } = familyFor(modulePath);
    variables.push({
      name,
      ...(name.endsWith('_') ? { prefix: true } : {}),
      module: moduleName,
      family,
      url,
      description: describe(pages.get(modulePath), id, `${DOCS_BASE}${modulePath}`),
    });
  }
  variables.sort((a, b) => a.name.localeCompare(b.name) || a.module.localeCompare(b.module));
  if (variables.length < 200) throw new Error(`Parsed only ${variables.length} variables; did varindex.html change?`);
  const output = `${JSON.stringify({ source: `${DOCS_BASE}varindex.html`, generator: 'scripts/generate-variables.cjs', variables }, null, 1)}\n`;
  if (args.check) {
    if ((fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, 'utf8') : '') !== output) {
      console.error('server/src/data/variables.json is out of date. Run `npm run variables:generate`.');
      process.exitCode = 1;
      return;
    }
    console.log('Variable catalog is up to date.');
    return;
  }
  fs.writeFileSync(OUTPUT, output);
  console.log(`Wrote ${variables.length} variables to ${path.relative(process.cwd(), OUTPUT)}.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
