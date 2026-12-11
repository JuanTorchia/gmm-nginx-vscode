const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { parseNginx, walkDirectives } = require('../server/out/parser/parser.js');
const { CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK, convertNginx } = require('../server/out/conversion/converter.js');
const { validateTraefikDynamicConfig } = require('../server/out/conversion/traefikValidator.js');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const CADDY_IMAGE = 'caddy:2.11.9'; // Matches gmm-caddy-vscode's generated v2.11.9 catalog.

function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-nginx-converter-'));
  let converted = 0;
  try {
    for (const file of fixtureFiles(FIXTURES)) {
      const text = fs.readFileSync(file, 'utf8');
      const document = parseNginx(text, `file://${file}`);
      if (![...walkDirectives(document.directives)].some((directive) => directive.name === 'server' && directive.block)) continue;
      converted += 1;
      const relative = path.relative(FIXTURES, file);
      const caddy = convertNginx(text, document, CONVERT_TO_CADDY).content;
      const caddyPath = path.join(temporary, `${String(converted).padStart(3, '0')}.caddy`);
      fs.writeFileSync(caddyPath, caddy, { mode: 0o600 });
      adaptCaddy(temporary, caddyPath, relative);
      const traefik = convertNginx(text, document, CONVERT_TO_TRAEFIK).content;
      const problems = validateTraefikDynamicConfig(traefik);
      if (problems.length > 0) throw new Error(`${relative}: Traefik validation failed:\n${problems.join('\n')}`);
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log(`Validated Caddy and Traefik output for ${converted} nginx corpus files.`);
}

function adaptCaddy(directory, file, source) {
  const local = childProcess.spawnSync('caddy', ['version'], { encoding: 'utf8' });
  const result = local.status === 0
    ? childProcess.spawnSync('caddy', ['adapt', '--config', file, '--adapter', 'caddyfile', '--pretty'], { encoding: 'utf8' })
    : childProcess.spawnSync(
      'docker',
      ['run', '--rm', '--network', 'none', '-v', `${directory}:/configs:ro`, CADDY_IMAGE, 'caddy', 'adapt', '--config', `/configs/${path.basename(file)}`, '--adapter', 'caddyfile', '--pretty'],
      { encoding: 'utf8' },
    );
  if (result.error) throw new Error(`${source}: could not run Caddy validation: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${source}: caddy adapt failed:\n${result.stderr || result.stdout}`);
}

function fixtureFiles(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory() && !['certs', 'ingress'].includes(entry.name)) files.push(...fixtureFiles(absolute));
    // Jinja templates (`*.j2`) only become a config Caddy can load once Ansible renders them.
    else if (entry.isFile() && !/\.(?:json|pem|yaml|yml|j2)$/.test(entry.name)) files.push(absolute);
  }
  return files.sort();
}

main();
