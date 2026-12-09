const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const readmePath = path.join(root, 'README.md');
const readme = fs.readFileSync(readmePath, 'utf8');
const start = '<!-- settings:start -->';
const end = '<!-- settings:end -->';

const value = (input) => `\`${JSON.stringify(input)}\``;
const text = (input) => String(input).replace(/\\/g, '\\\\').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
const properties = packageJson.contributes.configuration.properties;
const rows = Object.entries(properties).map(([name, definition]) =>
  `| \`${name}\` | ${value(definition.default)} | ${text(definition.markdownDescription || definition.description || '')} |`
);
const table = [
  '| Setting | Default | Description |',
  '|---|---|---|',
  ...rows,
].join('\n');
const generated = `${start}\n${table}\n${end}`;
const next = readme.replace(new RegExp(`${start}[\\s\\S]*?${end}`), generated);
if (!readme.includes(start)) throw new Error('README settings markers are missing');

if (process.argv.includes('--check')) {
  if (next !== readme) {
    console.error('README settings table is stale. Run: npm run docs:generate');
    process.exitCode = 1;
  }
} else {
  fs.writeFileSync(readmePath, next);
}
