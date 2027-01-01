#!/usr/bin/env node

// Bundles the language server. The extension version is compiled in, because the
// bundle also runs without a package.json next to it.
const esbuild = require('esbuild');
const path = require('node:path');
const { version } = require('../package.json');

const watch = process.argv.includes('--watch');

const options = {
  absWorkingDir: path.resolve(__dirname, '..'),
  entryPoints: ['server/src/server.ts'],
  outfile: 'server/out/server.js',
  bundle: true,
  format: 'cjs',
  platform: 'node',
  minify: !watch,
  sourcemap: watch,
  define: { EXTENSION_VERSION: JSON.stringify(version) },
  logLevel: 'info',
};

async function main() {
  if (watch) await (await esbuild.context(options)).watch();
  else await esbuild.build(options);
}

main().catch(() => process.exit(1));
