#!/usr/bin/env node
// Regenerates server/src/data/nginx-advisories.json from the nginx security
// advisories page. Run with `npm run advisories:generate`.
//
//   --check   fail if the committed list differs from nginx.org

const fs = require('node:fs');
const path = require('node:path');

const SOURCE = 'https://nginx.org/en/security_advisories.html';
const OUTPUT = path.resolve(__dirname, '..', 'server', 'src', 'data', 'nginx-advisories.json');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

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

function decode(text) {
  return text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name) => ENTITIES[name]).trim();
}

/** `1.25.0-1.25.3, 1.24.0` → [["1.25.0", "1.25.3"], ["1.24.0", "1.24.0"]]; `all` → [["0.0.0", "999.999.999"]]. */
function parseRanges(text) {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part && part !== 'none')
    .map((part) => {
      if (part === 'all') return ['0.0.0', '999.999.999'];
      const [from, to] = part.split('-').map((v) => v.trim());
      return [from, to ?? from];
    });
}

/** Entries of the page: one `<li><p>` per advisory. */
function parseAdvisories(html) {
  const advisories = [];
  for (const [, body] of html.matchAll(/<li><p>([\s\S]*?)<\/p><\/li>/g)) {
    const parts = body.split(/<br\s*\/?>/).map((part) => part.trim());
    const title = decode(stripTags(parts[0]));
    const cves = [...body.matchAll(/>(CVE-\d{4}-\d+)</g)].map((match) => match[1]);
    const field = (name) => {
      const line = parts.find((part) => part.startsWith(`${name}:`));
      return line ? decode(stripTags(line.slice(name.length + 1))) : '';
    };
    const vulnerable = field('Vulnerable');
    if (!title || !vulnerable) continue;
    const windows = /Windows/.test(title) || vulnerable.startsWith('nginx/Windows');
    advisories.push({
      title,
      cves,
      ...(windows ? { windows: true } : {}),
      vulnerable: parseRanges(vulnerable.replace(/^nginx\/Windows\s+/, '')),
      fixed: field('Not vulnerable').split(',').map((v) => v.trim().replace(/\+$/, '')).filter((v) => /^\d+\.\d+\.\d+$/.test(v)),
    });
  }
  if (advisories.length < 50) throw new Error(`Parsed only ${advisories.length} advisories from ${SOURCE}; did the page change?`);
  return advisories;
}

async function main() {
  const check = process.argv.includes('--check');
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`GET ${SOURCE} -> ${response.status}`);
  const output = `${JSON.stringify({ source: SOURCE, advisories: parseAdvisories(await response.text()) }, null, 2)}\n`;
  if (!check) {
    fs.writeFileSync(OUTPUT, output);
    console.log(`Wrote ${path.relative(process.cwd(), OUTPUT)}`);
    return;
  }
  if (fs.readFileSync(OUTPUT, 'utf8') !== output) {
    console.error('nginx.org has advisories the bundled list does not; run npm run advisories:generate');
    process.exitCode = 1;
    return;
  }
  console.log('Bundled advisories match nginx.org.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseAdvisories, parseRanges };
