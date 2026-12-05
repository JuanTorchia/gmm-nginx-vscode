#!/usr/bin/env node
// Regenerates server/src/data/directives.json from the official nginx
// documentation (https://nginx.org/en/docs/dirindex.html and every module
// page it links to). Run with `npm run catalog:generate`.
//
//   --cache <dir>   keep downloaded pages in <dir> and reuse them on later runs
//   --check         fail if the generated catalog differs from the committed one

const fs = require('node:fs');
const path = require('node:path');

const DOCS_BASE = 'https://nginx.org/en/docs/';
const OUTPUT = path.resolve(__dirname, '..', 'server', 'src', 'data', 'directives.json');
const MAX_DESCRIPTION_CHARS = 1400;
// Only whole-module or whole-directive notes; parameter-level notes do not make a directive Plus-only.
const COMMERCIAL_MODULE = /This module is available as part of our\s+commercial subscription/;
const COMMERCIAL_DIRECTIVE = /This directive is available as part of our\s+commercial subscription/;

// Root-level module pages that belong to the http family even though they do
// not live under http/.
const ROOT_HTTP_MODULES = new Set(['ngx_otel_module']);

function parseArgs(argv) {
  const args = { cache: undefined, check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cache') args.cache = argv[++i];
    else if (argv[i] === '--check') args.check = true;
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

async function fetchPage(relative, cacheDir) {
  const cacheFile = cacheDir ? path.join(cacheDir, relative.replace(/[\\/]/g, '__')) : undefined;
  if (cacheFile && fs.existsSync(cacheFile)) return fs.readFileSync(cacheFile, 'utf8');
  const response = await fetch(DOCS_BASE + relative);
  if (!response.ok) throw new Error(`GET ${DOCS_BASE + relative} -> ${response.status}`);
  const body = await response.text();
  if (cacheFile) {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, body);
  }
  return body;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–' };

/** Removes every tag, repeating until none is left (`<<b>a>` must not leave `<a>` behind). */
function stripTags(html) {
  let previous;
  let text = html;
  do {
    previous = text;
    text = text.replace(/<[^<>]*>/g, '');
  } while (text !== previous);
  // A lone ">" is text (`openssl rand 80 > key`); only a left-over "<" could start a tag.
  return text.replace(/</g, '');
}

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return String.fromCodePoint(code);
    }
    return ENTITIES[entity.toLowerCase()] ?? match;
  });
}

function htmlToText(html) {
  return decodeEntities(stripTags(html.replace(/<br\s*\/?>/gi, '\n'))).replace(/[ \t]+/g, ' ').trim();
}

/** Converts a fragment of nginx doc HTML into compact Markdown. */
function htmlToMarkdown(html, moduleUrl) {
  let text = html
    .replace(/<blockquote class="example"><pre>([\s\S]*?)<\/pre><\/blockquote>/gi, (_, code) =>
      `\n\n\`\`\`nginx\n${decodeEntities(stripTags(code)).replace(/^\n+|\n+$/g, '')}\n\`\`\`\n\n`)
    .replace(/<a href="([^"]+)">([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const absolute = new URL(href, moduleUrl).toString();
      return `[${stripTags(label)}](${absolute})`;
    })
    .replace(/<code>([\s\S]*?)<\/code>/gi, (_, code) => `\`${stripTags(code)}\``)
    .replace(/<li>/gi, '\n- ')
    .replace(/<\/p>|<p>/gi, '\n\n');
  text = decodeEntities(stripTags(text));
  const blocks = [];
  for (const block of text.split(/\n{2,}/)) {
    const trimmed = block.startsWith('```') ? block.trim() : block.replace(/[ \t]*\n[ \t]*/g, ' ').replace(/ - /g, '\n- ').trim();
    if (trimmed) blocks.push(trimmed);
  }
  let result = '';
  for (const block of blocks) {
    if (result.length + block.length > MAX_DESCRIPTION_CHARS && result.length > 0) break;
    result += (result ? '\n\n' : '') + block;
  }
  return result;
}

function familyFor(modulePath) {
  const [dir, file] = modulePath.includes('/') ? modulePath.split('/') : ['', modulePath];
  const moduleName = file.replace(/\.html$/, '');
  if (dir === 'http' || ROOT_HTTP_MODULES.has(moduleName)) return { family: 'http', moduleName };
  if (dir === 'stream') return { family: 'stream', moduleName };
  if (dir === 'mail') return { family: 'mail', moduleName };
  return { family: 'main', moduleName };
}

function cell(tableHtml, header) {
  const match = new RegExp(`<th>\\s*${header}:\\s*</th>\\s*<td>([\\s\\S]*?)</td>`, 'i').exec(tableHtml);
  return match ? match[1] : undefined;
}

/** Extracts every directive block from a module page. */
function parseModulePage(html, modulePath) {
  const { family, moduleName } = familyFor(modulePath);
  const moduleUrl = DOCS_BASE + modulePath;
  const plusModule = COMMERCIAL_MODULE.test(htmlToText(html.split('<div class="directive">')[0] ?? ''));
  const directives = [];
  const anchor = /<a name="([^"]+)"><\/a><div class="directive">([\s\S]*?)<\/div>/g;
  const matches = [...html.matchAll(anchor)];
  matches.forEach((match, index) => {
    const [, name, tableHtml] = match;
    const bodyStart = match.index + match[0].length;
    const bodyEnd = findBodyEnd(html, bodyStart, matches[index + 1]?.index);
    const bodyHtml = html.slice(bodyStart, bodyEnd);

    const syntax = (cell(tableHtml, 'Syntax') ?? '')
      .split(/<br\s*\/?>/i)
      .map((line) => htmlToText(line).replace(/\s+/g, ' ').replace(/\s+;$/, ';'))
      .filter(Boolean);
    const defaultHtml = cell(tableHtml, 'Default') ?? '';
    // Several defaults come as consecutive <pre> blocks.
    const defaults = defaultHtml
      .split(/<\/pre>|<br\s*\/?>/i)
      .map((part) => htmlToText(part).replace(/\s+/g, ' ').trim())
      .filter((value) => value && value !== '—');
    const contexts = htmlToText(cell(tableHtml, 'Context') ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const sinceMatch = /appeared in version\s+([0-9.]+[0-9])/i.exec(htmlToText(tableHtml));
    const entry = {
      name,
      module: moduleName,
      family,
      syntax,
      default: defaults,
      contexts,
      url: `${moduleUrl}#${name}`,
      description: htmlToMarkdown(bodyHtml, moduleUrl),
    };
    if (sinceMatch) entry.since = sinceMatch[1];
    if (plusModule || COMMERCIAL_DIRECTIVE.test(htmlToText(bodyHtml))) entry.commercial = true;
    directives.push(entry);
  });
  return directives;
}

/** The description ends at the next directive or the next section heading. */
function findBodyEnd(html, start, nextDirective) {
  const limit = nextDirective ?? html.length;
  const heading = html.slice(start, limit).search(/<a name="[^"]+"><\/a><center><h4>|<\/div>\s*<div id="menu">/);
  return heading === -1 ? limit : start + heading;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const index = await fetchPage('dirindex.html', args.cache);
  const modulePaths = [...new Set(
    [...index.matchAll(/<a href="([a-z0-9_/]+\.html)#[a-z0-9_]+">/g)].map((match) => match[1])
  )].sort();

  const directives = [];
  for (const modulePath of modulePaths) {
    const html = await fetchPage(modulePath, args.cache);
    directives.push(...parseModulePage(html, modulePath));
  }
  directives.sort((a, b) => a.name.localeCompare(b.name) || a.module.localeCompare(b.module));

  const catalog = {
    source: DOCS_BASE + 'dirindex.html',
    generator: 'scripts/generate-catalog.cjs',
    directives,
  };
  const output = JSON.stringify(catalog, null, 1) + '\n';

  if (args.check) {
    const current = fs.existsSync(OUTPUT) ? fs.readFileSync(OUTPUT, 'utf8') : '';
    if (current !== output) {
      console.error('server/src/data/directives.json is out of date. Run `npm run catalog:generate`.');
      process.exit(1);
    }
    console.log('Directive catalog is up to date.');
    return;
  }
  fs.writeFileSync(OUTPUT, output);
  const names = new Set(directives.map((directive) => directive.name));
  console.log(`Wrote ${directives.length} entries (${names.size} directive names, ${modulePaths.length} modules) to ${path.relative(process.cwd(), OUTPUT)}.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { parseModulePage, htmlToMarkdown, fetchPage, familyFor, DOCS_BASE };
