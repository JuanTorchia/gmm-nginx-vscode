const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const CORPUS = path.join(ROOT, 'test', 'corpus');
const MANIFEST = path.join(CORPUS, 'manifest.json');
const SERVER = path.join(ROOT, 'server', 'out', 'server.js');
const STARTUP_BUDGET_MS = 1000;
const LARGE_FILE_BUDGET_MS = 1000;
const DIAGNOSTIC_TIMEOUT_MS = 30000;

async function main() {
  if (!fs.existsSync(MANIFEST)) throw new Error('Corpus is missing; run npm run corpus:fetch first.');
  if (!fs.existsSync(SERVER)) throw new Error('Language server bundle is missing; run npm run build:server first.');
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  if (manifest.files.length < 50 || manifest.files.length > 200) throw new Error(`Unexpected corpus size: ${manifest.files.length}`);

  const startedAt = performance.now();
  const client = new LspClient(childProcess.spawn(process.execPath, [SERVER, '--stdio'], {
    cwd: ROOT,
    env: { ...process.env, NO_COLOR: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  }));
  await client.request('initialize', {
    processId: process.pid,
    rootUri: pathToFileURL(CORPUS).href,
    workspaceFolders: [{ uri: pathToFileURL(CORPUS).href, name: 'nginx-corpus' }],
    capabilities: {},
  });
  const startupMs = performance.now() - startedAt;
  if (startupMs >= STARTUP_BUDGET_MS) throw new Error(`Language server startup took ${startupMs.toFixed(0)} ms (budget ${STARTUP_BUDGET_MS} ms)`);
  client.notify('initialized', {});

  const waiting = new Set();
  const diagnostics = new Map();
  client.onDiagnostics = (params) => {
    diagnostics.set(params.uri, params.diagnostics);
    waiting.delete(params.uri);
  };
  for (const file of manifest.files) {
    const absolute = path.join(CORPUS, 'files', file.relative);
    const uri = pathToFileURL(absolute).href;
    waiting.add(uri);
    client.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: file.kind === 'yaml' ? 'yaml' : 'nginx', version: 1, text: fs.readFileSync(absolute, 'utf8') },
    });
  }
  await waitUntil(() => waiting.size === 0, DIAGNOSTIC_TIMEOUT_MS, () => `${waiting.size} corpus documents never received diagnostics`);

  const syntaxErrors = [];
  const diagnosticDetails = [];
  const diagnosticsByCode = new Map();
  let diagnosticCount = 0;
  for (const [uri, items] of diagnostics) {
    diagnosticCount += items.length;
    for (const item of items) {
      const code = String(typeof item.code === 'object' ? item.code.value : item.code);
      diagnosticsByCode.set(code, (diagnosticsByCode.get(code) ?? 0) + 1);
      diagnosticDetails.push(`${path.relative(path.join(CORPUS, 'files'), fileURLToPath(uri))}:${item.range.start.line + 1} ${code}: ${item.message}`);
      if (code === 'syntax') {
        syntaxErrors.push(`${uri}: ${item.message}`);
      }
    }
  }
  if (syntaxErrors.length > 0) throw new Error(`Valid corpus files produced syntax diagnostics:\n${syntaxErrors.slice(0, 20).join('\n')}`);

  const largeUri = pathToFileURL(path.join(CORPUS, 'large-5001.conf')).href;
  const largeText = `events {}\nhttp {\n${'  # representative large-file padding\n'.repeat(4998)}}\n`;
  const largeStartedAt = performance.now();
  const largeDiagnostics = client.waitForDiagnostics(largeUri, DIAGNOSTIC_TIMEOUT_MS);
  client.notify('textDocument/didOpen', {
    textDocument: { uri: largeUri, languageId: 'nginx', version: 1, text: largeText },
  });
  await largeDiagnostics;
  const largeMs = performance.now() - largeStartedAt;
  if (largeMs >= LARGE_FILE_BUDGET_MS) throw new Error(`5,001+ line diagnostics took ${largeMs.toFixed(0)} ms (budget ${LARGE_FILE_BUDGET_MS} ms)`);

  await client.request('shutdown', null);
  client.notify('exit');
  await client.close();
  const summary = [...diagnosticsByCode].sort((a, b) => a[0].localeCompare(b[0])).map(([code, count]) => `${code}=${count}`).join(', ');
  console.log(`Corpus: ${manifest.files.length} files, ${diagnosticCount} expected lint findings (${summary || 'none'}); startup ${startupMs.toFixed(0)} ms; 5,001+ lines ${largeMs.toFixed(0)} ms.`);
  if (process.env.CORPUS_VERBOSE === '1') console.log(diagnosticDetails.sort().join('\n'));
}

class LspClient {
  constructor(process) {
    this.process = process;
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';
    this.diagnosticWaiters = new Map();
    process.stdout.on('data', (chunk) => this.consume(chunk));
    process.stderr.on('data', (chunk) => { this.stderr += chunk.toString(); });
    process.on('exit', (code) => {
      if (code && this.pending.size > 0) this.failPending(new Error(`Language server exited with ${code}: ${this.stderr}`));
    });
  }

  request(method, params) {
    const id = this.nextId++;
    this.send({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  notify(method, params) {
    this.send(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params });
  }

  waitForDiagnostics(uri, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.diagnosticWaiters.delete(uri);
        reject(new Error(`Timed out waiting for diagnostics for ${uri}`));
      }, timeoutMs);
      this.diagnosticWaiters.set(uri, (params) => {
        clearTimeout(timer);
        this.diagnosticWaiters.delete(uri);
        resolve(params.diagnostics);
      });
    });
  }

  close() {
    if (this.process.exitCode !== null) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.process.kill();
        reject(new Error(`Language server did not exit: ${this.stderr}`));
      }, 5000);
      this.process.once('exit', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`Language server exited with ${code}: ${this.stderr}`));
      });
    });
  }

  send(message) {
    const body = Buffer.from(JSON.stringify(message));
    this.process.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.process.stdin.write(body);
  }

  consume(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const boundary = this.buffer.indexOf('\r\n\r\n');
      if (boundary < 0) return;
      const header = this.buffer.subarray(0, boundary).toString();
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) throw new Error(`Invalid LSP header: ${header}`);
      const length = Number(match[1]);
      const bodyStart = boundary + 4;
      if (this.buffer.length < bodyStart + length) return;
      const message = JSON.parse(this.buffer.subarray(bodyStart, bodyStart + length).toString());
      this.buffer = this.buffer.subarray(bodyStart + length);
      this.handle(message);
    }
  }

  handle(message) {
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
      return;
    }
    if (message.method === 'textDocument/publishDiagnostics') {
      this.onDiagnostics?.(message.params);
      this.diagnosticWaiters.get(message.params.uri)?.(message.params);
      return;
    }
    if (message.id !== undefined) this.send({ jsonrpc: '2.0', id: message.id, result: null });
  }

  failPending(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

async function waitUntil(predicate, timeoutMs, timeoutMessage) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(timeoutMessage());
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});
