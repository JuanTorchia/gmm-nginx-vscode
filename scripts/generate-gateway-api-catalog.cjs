#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parseAllDocuments } = require('yaml');

const RELEASE = 'v1.7.0';
const SOURCE = `https://github.com/kubernetes-sigs/gateway-api/releases/download/${RELEASE}/experimental-install.yaml`;
const OUTPUT = path.join(__dirname, '..', 'server', 'src', 'data', 'gateway-api-schema.json');
const KINDS = new Set(['GatewayClass', 'Gateway', 'HTTPRoute', 'GRPCRoute', 'TLSRoute', 'ReferenceGrant', 'BackendTLSPolicy']);
const VERSIONS = new Set(['v1', 'v1beta1']);

function simplify(schema) {
  if (!schema || typeof schema !== 'object') return {};
  const result = {};
  for (const key of ['type', 'description', 'format', 'default']) if (schema[key] !== undefined) result[key] = schema[key];
  if (Array.isArray(schema.enum)) result.enum = schema.enum;
  if (Array.isArray(schema.required)) result.required = schema.required;
  if (schema.properties) result.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, simplify(value)]));
  if (schema.items) result.items = simplify(schema.items);
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') result.additionalProperties = simplify(schema.additionalProperties);
  return result;
}

async function main() {
  const response = await fetch(SOURCE);
  if (!response.ok) throw new Error(`Gateway API download failed: ${response.status} ${response.statusText}`);
  const source = await response.text();
  const resources = {};
  for (const document of parseAllDocuments(source)) {
    const crd = document.toJS();
    const kind = crd?.spec?.names?.kind;
    if (!KINDS.has(kind)) continue;
    resources[kind] = {};
    for (const version of crd.spec.versions ?? []) {
      if (!VERSIONS.has(version.name)) continue;
      resources[kind][version.name] = simplify(version.schema?.openAPIV3Schema);
    }
  }
  const catalog = {
    release: RELEASE,
    source: SOURCE,
    sourceSha256: crypto.createHash('sha256').update(source).digest('hex'),
    generatedAt: 'reproducible-from-release-asset',
    resources,
  };
  const rendered = `${JSON.stringify(catalog, null, 2)}\n`;
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(OUTPUT) || fs.readFileSync(OUTPUT, 'utf8') !== rendered) {
      throw new Error(`${path.relative(process.cwd(), OUTPUT)} is stale; run npm run gateway:generate`);
    }
    return;
  }
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, rendered);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
