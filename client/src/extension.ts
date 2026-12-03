import * as path from 'path';
import { commands, ExtensionContext, window } from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { filterCertViewLenses, isCertViewInstalled, OPEN_IN_CERTVIEW_COMMAND, openInCertView } from './certView';
import { restartLanguageServer, startLanguageServer } from './languageServerLifecycle';
import { createStartOnce, startWhenNginxAppears } from './lazyLanguageServer';

let client: LanguageClient | undefined;

export function activate(context: ExtensionContext): void {
  const lsClient = createLanguageClient(context);
  client = lsClient;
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
    commands.registerCommand(OPEN_IN_CERTVIEW_COMMAND, openInCertView)
  );
  startWhenNginxAppears(context, () => void server.start());
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}

function createLanguageClient(context: ExtensionContext): LanguageClient {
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
    ],
    outputChannelName: 'NGINX',
    // Certificate hovers link to "Open in CertView"; no other command can run from server markdown.
    markdown: { isTrusted: { enabledCommands: [OPEN_IN_CERTVIEW_COMMAND] } },
    traceOutputChannel: window.createOutputChannel('NGINX (Trace)', { log: true }),
    middleware: {
      provideCodeLenses: async (document, token, next) => {
        const lenses = await next(document, token);
        return lenses ? filterCertViewLenses(lenses, isCertViewInstalled()) : lenses;
      },
    },
  };
  return new LanguageClient('nginx', 'NGINX Language Server', serverOptions, clientOptions);
}
