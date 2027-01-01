#!/usr/bin/env node
// Runs `nginx -t` over test/helpers/structure-cases.cjs and compares the
// verdict with the diagnostics: a config nginx refuses must be reported for the same
// reason, and one it accepts must have no diagnostic of these rules. Needs Docker.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NGINX_IMAGE } = require('./conversion-behavior.cjs');
const CASES = require('../test/helpers/structure-cases.cjs');
const { getCatalog } = require('../server/out/catalog/catalog.js');
const { parseNginx } = require('../server/out/parser/parser.js');
const { validate } = require('../server/out/validation/validator.js');
const { DEFAULT_LINT_OPTIONS } = require('../server/out/validation/rules/shared.js');

const RULES = new Set(CASES.flatMap(({ code }) => code ?? []));

function nginxVerdicts() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gmm-nginx-diagnostics-'));
  try {
    fs.chmodSync(directory, 0o755);
    CASES.forEach(({ config }, index) => fs.writeFileSync(path.join(directory, `${index}.conf`), config));
    const script = `i=0; while [ $i -lt ${CASES.length} ]; do echo "@@"; nginx -t -c /configs/$i.conf 2>&1; i=$((i+1)); done`;
    const output = childProcess.execFileSync('docker', ['run', '--rm', '--network', 'none', '-v', `${directory}:/configs:ro`, '--entrypoint', 'sh', NGINX_IMAGE, '-c', script], { encoding: 'utf8' });
    return output.split('@@\n').slice(1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

const problems = [];
nginxVerdicts().forEach((output, index) => {
  const { name, config, code, error } = CASES[index];
  const label = `${code ?? 'accepted'}: ${name}`;
  const agrees = error ? output.split('\n').some((line) => line.includes('[emerg]') && line.includes(error)) : output.includes('test is successful');
  if (!agrees) problems.push(`${label}: nginx -t should ${error ? `print "${error}"` : 'accept it'}, but printed:\n${output}`);
  const found = validate(parseNginx(config, 'untitled:case.conf'), getCatalog(), DEFAULT_LINT_OPTIONS).map((d) => String(d.code)).filter((found) => RULES.has(found));
  if (found.join() !== (code ?? '')) problems.push(`${label}: reported ${found.join(', ') || 'nothing'}`);
});
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Diagnostics agree with nginx -t in ${CASES.length} configs, ${CASES.filter(({ error }) => error).length} of them rejected.`);
