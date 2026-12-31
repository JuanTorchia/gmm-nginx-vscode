import { ChildProcess, execFileSync, spawn } from 'child_process';
import * as path from 'path';
import { createMessageConnection, MessageConnection, StreamMessageReader, StreamMessageWriter } from 'vscode-jsonrpc/node';
import { CodeAction, Diagnostic, InitializeResult } from 'vscode-languageserver-protocol';

const ROOT = path.resolve(__dirname, '../..');
const URI = 'file:///home/someone/private-shop/nginx.conf';
const TEXT = 'events {}\nhttp {\n  server {\n    server_name intranet.corp.example;\n    location / { proxy_pas http://10.1.2.3; }\n  }\n}\n';

describe('report false positive over LSP', () => {
  let child: ChildProcess;
  let connection: MessageConnection;
  let opened: { uri: string; external?: boolean }[];

  // The released bundle, so the compiled-in extension version is covered too.
  beforeAll(() => {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build-server.cjs')], { stdio: 'pipe' });
  }, 60_000);

  afterEach(() => {
    connection.dispose();
    child.kill();
  });

  async function start(showDocument: boolean): Promise<{ commands: string[]; actions: CodeAction[] }> {
    opened = [];
    child = spawn(process.execPath, [path.join(ROOT, 'server/out/server.js'), '--stdio'], { stdio: ['pipe', 'pipe', 'inherit'] });
    connection = createMessageConnection(new StreamMessageReader(child.stdout!), new StreamMessageWriter(child.stdin!));
    const published = new Promise<Diagnostic[]>((resolve) => {
      connection.onNotification('textDocument/publishDiagnostics', (params: { diagnostics: Diagnostic[] }) => {
        if (params.diagnostics.length > 0) resolve(params.diagnostics);
      });
    });
    connection.onRequest('workspace/configuration', () => [{ version: '1.26.2' }]);
    connection.onRequest('window/showDocument', (params: { uri: string; external?: boolean }) => {
      opened.push(params);
      return { success: true };
    });
    connection.onRequest(() => null);
    connection.listen();
    const { capabilities } = await connection.sendRequest<InitializeResult>('initialize', {
      processId: process.pid,
      rootUri: null,
      capabilities: { workspace: { configuration: true }, ...(showDocument && { window: { showDocument: { support: true } } }) },
    });
    await connection.sendNotification('initialized', {});
    await connection.sendNotification('textDocument/didOpen', { textDocument: { uri: URI, languageId: 'nginx', version: 1, text: TEXT } });
    const diagnostics = await published;
    const typo = diagnostics.filter((item) => item.code === 'unknown-directive');
    const actions = await connection.sendRequest<CodeAction[]>('textDocument/codeAction', {
      textDocument: { uri: URI },
      range: typo[0].range,
      context: { diagnostics: typo, only: ['quickfix'] },
    });
    return { commands: capabilities.executeCommandProvider?.commands ?? [], actions };
  }

  it('comes after the fix and opens the form with the rule and the versions', async () => {
    const { commands, actions } = await start(true);
    expect(commands).toContain('nginx.reportFalsePositive');
    expect(actions.map((action) => [action.title, action.isPreferred])).toEqual([
      ['Replace with "proxy_pass"', true],
      ['Report false positive (unknown-directive)', undefined],
    ]);

    await connection.sendRequest('workspace/executeCommand', actions[1].command);
    expect(opened).toHaveLength(1);
    expect(opened[0].external).toBe(true);
    expect(Object.fromEntries(new URL(opened[0].uri).searchParams)).toEqual({
      template: 'false_positive.yml',
      rule: 'unknown-directive',
      'extension-version': (jest.requireActual('../../package.json') as { version: string }).version,
      'target-version': 'nginx 1.26.2',
    });

    await connection.sendRequest('workspace/executeCommand', { command: 'nginx.reportFalsePositive', arguments: [URI] });
    expect(opened).toHaveLength(1);
  }, 30_000);

  it('is not offered to clients that cannot open a browser', async () => {
    const { commands, actions } = await start(false);
    expect(commands).not.toContain('nginx.reportFalsePositive');
    expect(actions.map((action) => action.title)).toEqual(['Replace with "proxy_pass"']);
  }, 30_000);
});
