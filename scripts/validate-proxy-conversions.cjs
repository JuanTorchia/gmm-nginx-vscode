const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const { checkAccess } = require('./conversion-access.cjs');
const { checkBehavior } = require('./conversion-behavior.cjs');
const { parseNginx, walkDirectives } = require('../server/out/parser/parser.js');
const { CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK, convertNginx } = require('../server/out/conversion/converter.js');
const { validateTraefikDynamicConfig } = require('../server/out/conversion/traefikValidator.js');

const ROOT = path.join(__dirname, '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const CADDY_IMAGE = 'caddy:2.11.9'; // Matches gmm-caddy-vscode's generated v2.11.9 catalog.

async function main() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-nginx-converter-'));
  const sources = new Map();
  let converted = 0;
  try {
    for (const file of fixtureFiles(FIXTURES)) {
      const text = fs.readFileSync(file, 'utf8');
      const document = parseNginx(text, `file://${file}`);
      if (![...walkDirectives(document.directives)].some((directive) => directive.name === 'server' && directive.block)) continue;
      converted += 1;
      const relative = path.relative(FIXTURES, file);
      const caddy = convertNginx(text, document, CONVERT_TO_CADDY).content;
      const caddyName = `${String(converted).padStart(3, '0')}.caddy`;
      // `caddy validate` loads certificates, and the fixtures name files that only exist on the original server.
      fs.writeFileSync(path.join(temporary, caddyName), caddy.replace(/^( *tls) (?:"[^"]*"|\S+) (?:"[^"]*"|\S+)$/gm, '$1 internal'), { mode: 0o600 });
      sources.set(caddyName, relative);
      const traefik = convertNginx(text, document, CONVERT_TO_TRAEFIK).content;
      const problems = validateTraefikDynamicConfig(traefik);
      if (problems.length > 0) throw new Error(`${relative}: Traefik validation failed:\n${problems.join('\n')}`);
    }
    validateCaddyfiles(temporary, sources);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  console.log(`Validated Caddy and Traefik output for ${converted} nginx corpus files.`);
  const convert = (text, target) => convertNginx(text, parseNginx(text, 'file:///nginx.conf'), target === 'caddy' ? CONVERT_TO_CADDY : CONVERT_TO_TRAEFIK).content;
  checkBehavior(convert);
  await checkAccess(convert);
}

function validateCaddyfiles(directory, sources) {
  const local = childProcess.spawnSync('caddy', ['version'], { encoding: 'utf8' }).status === 0;
  const configs = local ? directory : '/configs';
  // One process tree validates every file: a container per Caddyfile dominates the run time.
  const script = `for file in ${configs}/*.caddy; do caddy validate --config "$file" --adapter caddyfile >"$0" 2>&1 || { echo "== $file"; tail -n 3 "$0"; }; done`;
  const log = local ? path.join(directory, 'validate.log') : '/tmp/validate.log';
  const result = local
    ? childProcess.spawnSync('sh', ['-c', script, log], { encoding: 'utf8', env: { ...process.env, XDG_DATA_HOME: directory, XDG_CONFIG_HOME: directory } })
    : childProcess.spawnSync('docker', ['run', '--rm', '--network', 'none', '-v', `${directory}:/configs:ro`, CADDY_IMAGE, 'sh', '-c', script, log], { encoding: 'utf8' });
  if (result.error) throw new Error(`Could not run Caddy validation: ${result.error.message}`);
  if (result.status !== 0 || result.stdout) {
    const output = (result.stdout || result.stderr).replace(/\d+\.caddy/g, (name) => `${name} (${sources.get(name)})`);
    throw new Error(`caddy validate failed:\n${output}`);
  }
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

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
