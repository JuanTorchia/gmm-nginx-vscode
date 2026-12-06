#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { TextDocument } = require('vscode-languageserver-textdocument');
const { scanGatewayDocument, validateGatewayDocument } = require('../server/out/gateway');

const root = process.argv[2];
if (!root) throw new Error('Usage: node scripts/check-gateway-api-examples.cjs /path/to/gateway-api');
const examples = [path.join(root, 'examples')];
const files = [];
for (const start of examples) walk(start, files);
const documents = files.map((file) => {
  const text = fs.readFileSync(file, 'utf8');
  return scanGatewayDocument(TextDocument.create(pathToFileURL(file).toString(), 'yaml', 0, text));
}).filter((document) => document.resources.length > 0);
const unresolvedExternal = new Set(['gateway-parent-not-found', 'gateway-backend-not-found']);
const allDiagnostics = documents.flatMap((document) => validateGatewayDocument(document, documents).map((diagnostic) => ({ uri: document.uri, diagnostic })));
const diagnostics = allDiagnostics.filter(({ diagnostic }) => !unresolvedExternal.has(String(diagnostic.code)));
if (diagnostics.length > 0) {
  for (const { uri, diagnostic } of diagnostics.slice(0, 100)) console.error(`${uri}:${diagnostic.range.start.line + 1} ${diagnostic.code}: ${diagnostic.message}`);
  throw new Error(`${diagnostics.length} diagnostics found in official Gateway API examples`);
}
console.log(`Validated ${documents.length} official example files with zero false positives (${allDiagnostics.length - diagnostics.length} unresolved external-reference notices expected).`);

function walk(directory, output) {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(absolute, output);
    else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) output.push(absolute);
  }
}
