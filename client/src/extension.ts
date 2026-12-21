import * as path from 'path';
import { commands, env, ExtensionContext, languages, Uri, ViewColumn, window, workspace } from 'vscode';
import { DidChangeConfigurationNotification, LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { filterCertViewLenses, isCertViewInstalled, OPEN_IN_CERTVIEW_COMMAND, openInCertView } from './certView';
import { restartLanguageServer, startLanguageServer } from './languageServerLifecycle';
import { createStartOnce, startWhenNginxAppears } from './lazyLanguageServer';
import { followLog, testConfiguration } from './nginxTools';
import { openProjectLinks } from './projectLinks';
import { createRatingPrompt, SuccessfulUseListener } from './ratingPromptController';
import { untrustedConfiguration } from './workspaceTrust';

interface ConversionResult {
  readonly content: string;
  readonly language: 'caddyfile' | 'yaml';
  readonly title: string;
}

const LSP_CONVERT_TO_CADDY = 'nginx.convertServerToCaddy';
const LSP_CONVERT_TO_TRAEFIK = 'nginx.convertServerToTraefik';

let client: LanguageClient | undefined;

export function activate(context: ExtensionContext): void {
  const lsClient = createLanguageClient(context, createRatingPrompt(context));
  client = lsClient;
  const testOutput = window.createOutputChannel('NGINX: nginx -t');
  const testDiagnostics = languages.createDiagnosticCollection('nginx -t');
  const server = createStartOnce(() => startLanguageServer(lsClient, { showErrorMessage: window.showErrorMessage }));

  context.subscriptions.push(
    commands.registerCommand('nginx.restartServer', async () => {
      if (!server.hasStarted()) {
        await server.start();
        return;
      }
      await restartLanguageServer(lsClient, {
        showErrorMessage: window.showErrorMessage,
        showInformationMessage: window.showInformationMessage,
      });
    }),
    commands.registerCommand(OPEN_IN_CERTVIEW_COMMAND, openInCertView),
    commands.registerCommand('nginx.openIngressMigrationGuide', async () => {
      await env.openExternal(Uri.parse('https://github.com/JuanTorchia/gmm-nginx-vscode/blob/main/docs/ingress-nginx-migration.md'));
    }),
    commands.registerCommand('nginx.ingressMigrationReport', async () => {
      if (!(await server.start())) return;
      const report = await lsClient.sendRequest<string>('nginx/ingressMigrationReport');
      const document = await workspace.openTextDocument({ language: 'markdown', content: report });
      await window.showTextDocument(document, { preview: false });
    }),
    commands.registerCommand('nginx.convertToCaddy', () => executeConversion(LSP_CONVERT_TO_CADDY, server, lsClient)),
    commands.registerCommand('nginx.convertToTraefik', () => executeConversion(LSP_CONVERT_TO_TRAEFIK, server, lsClient)),
    testOutput,
    testDiagnostics,
    commands.registerCommand('nginx.testConfiguration', (target?: Uri) => testConfiguration(target, testOutput, testDiagnostics)),
    commands.registerCommand('nginx.followLog', followLog),
    commands.registerCommand('nginx.openProjectLinks', openProjectLinks),
    // The server pulls settings again, so the CVE check can run nginx -v once the workspace is trusted.
    workspace.onDidGrantWorkspaceTrust(() => {
      if (lsClient.isRunning()) void lsClient.sendNotification(DidChangeConfigurationNotification.type, { settings: null });
    })
  );
  startWhenNginxAppears(context, () => void server.start());
}

async function executeConversion(
  command: typeof LSP_CONVERT_TO_CADDY | typeof LSP_CONVERT_TO_TRAEFIK,
  server: { start(): Promise<boolean> },
  lsClient: LanguageClient
): Promise<void> {
  const editor = window.activeTextEditor;
  if (!editor || editor.document.languageId !== 'nginx') {
    await window.showErrorMessage('Open an nginx configuration before converting it.');
    return;
  }
  if (!(await server.start())) return;
  try {
    const result = await lsClient.sendRequest<ConversionResult>('workspace/executeCommand', {
      command,
      arguments: [{ uri: editor.document.uri.toString(), position: editor.selection.active }],
    });
    const document = await workspace.openTextDocument({ language: result.language, content: result.content });
    await window.showTextDocument(document, { viewColumn: ViewColumn.Beside, preview: false });
  } catch (error) {
    await window.showErrorMessage(error instanceof Error ? error.message : String(error));
  }
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}

function createLanguageClient(context: ExtensionContext, onSuccessfulUse: SuccessfulUseListener): LanguageClient {
  const serverModule = context.asAbsolutePath(path.join('server', 'out', 'server.js'));
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ['--nolazy', '--inspect=6010'] },
    },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'nginx' },
      { scheme: 'untitled', language: 'nginx' },
      { scheme: 'file', language: 'yaml' },
      { scheme: 'untitled', language: 'yaml' },
      { scheme: 'file', language: 'helm' },
      { scheme: 'untitled', language: 'helm' },
    ],
    outputChannelName: 'NGINX',
    // Certificate hovers link to "Open in CertView"; no other command can run from server markdown.
    markdown: { isTrusted: { enabledCommands: [OPEN_IN_CERTVIEW_COMMAND] } },
    traceOutputChannel: window.createOutputChannel('NGINX (Trace)', { log: true }),
    middleware: {
      handleDiagnostics: (uri, diagnostics, next) => {
        next(uri, diagnostics);
        if (workspace.textDocuments.some((document) => document.languageId === 'nginx' && document.uri.toString() === uri.toString())) {
          onSuccessfulUse();
        }
      },
      provideCodeLenses: async (document, token, next) => {
        const lenses = await next(document, token);
        return lenses ? filterCertViewLenses(lenses, isCertViewInstalled()) : lenses;
      },
      workspace: {
        configuration: async (params, token, next) => {
          const result = await next(params, token);
          return workspace.isTrusted || !Array.isArray(result) ? result : untrustedConfiguration(params, result);
        },
      },
    },
  };
  return new LanguageClient('nginx', 'NGINX Language Server', serverOptions, clientOptions);
}
