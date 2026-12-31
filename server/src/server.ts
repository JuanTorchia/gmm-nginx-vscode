import {
  CodeAction,
  CodeActionKind,
  CodeActionParams,
  CodeLens,
  CompletionItem,
  createConnection,
  DocumentHighlight,
  DocumentHighlightKind,
  DidChangeConfigurationNotification,
  DocumentLink,
  DocumentSymbol,
  FoldingRange,
  Hover,
  InitializeParams,
  InlayHint,
  SignatureHelp,
  InitializeResult,
  Location,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  TextEdit,
  WorkspaceEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getCatalog } from './catalog/catalog';
import { falsePositiveIssueUrl, provideFalsePositiveReports, REPORT_FALSE_POSITIVE_COMMAND } from './codeactions/falsePositiveReport';
import { provideQuickFixes } from './codeactions/quickFixProvider';
import { provideRefactorings } from './codeactions/refactorProvider';
import { provideInlayHints, provideSignatureHelp } from './hints/parameters';
import { CertificateLoader } from './certificates/certificateLoader';
import { provideCertificateLenses } from './codelens/certificateLens';
import { provideCompletions } from './completion/completionProvider';
import { DocumentPipeline } from './documentPipeline';
import { DocumentState } from './documentState';
import { provideFoldingRanges } from './folding/foldingProvider';
import { formatEdits } from './formatting/formatter';
import { isJinjaTemplate, parseNginx } from './parser/parser';
import { provideCertificateHover } from './hover/certificateHover';
import { provideHover } from './hover/hoverProvider';
import { provideIngressCodeActions, provideIngressCompletions, provideIngressHover } from './ingress/providers';
import { createIngressMigrationReport } from './ingress/report';
import { provideGatewayCompletions, provideGatewayHover } from './gateway';
import { loadGatewayWorkspace } from './gateway/workspace';
import { CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK, ConversionRequest, convertNginx } from './conversion/converter';
import { provideDefinition } from './navigation/definitionProvider';
import { provideDocumentLinks } from './navigation/documentLinkProvider';
import { createPathResolver, uriToPath } from './navigation/pathResolver';
import { resolveNginxVersion } from './nginxVersion';
import { DEFAULT_SETTINGS, parseServerSettings, ServerSettings } from './settings';
import { provideSymbols } from './symbols/symbolsProvider';
import { ContextResolver } from './catalog/context';
import { looksLikeNginx } from './validation/nginxShape';
import { symbolAt, symbolOccurrences } from './navigation/symbols';
import { prepareRename, provideReferences, provideRename, provideVariableDefinition, SymbolSearch } from './navigation/workspaceSymbols';

/** Replaced by scripts/build-server.cjs. */
declare const EXTENSION_VERSION: string;

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments<TextDocument>(TextDocument);
const documentState = new DocumentState();
const astCache = documentState.astCache;

let settings: ServerSettings = DEFAULT_SETTINGS;
let hasConfigurationCapability = false;
let canCreateFiles = false;
let canOpenBrowser = false;
let workspaceRoots: readonly string[] = [];

const pipeline = new DocumentPipeline(connection, documentState, () => ({ settings, workspaceRoots }));

connection.onInitialize((params: InitializeParams): InitializeResult => {
  hasConfigurationCapability = Boolean(params.capabilities.workspace?.configuration);
  canCreateFiles = params.capabilities.workspace?.workspaceEdit?.resourceOperations?.includes('create') ?? false;
  canOpenBrowser = params.capabilities.window?.showDocument?.support ?? false;
  workspaceRoots = (params.workspaceFolders ?? [])
    .map((folder) => uriToPath(folder.uri))
    .filter((root): root is string => root !== undefined);

  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { resolveProvider: false, triggerCharacters: [' ', '$', '@', '/', '.'] },
      hoverProvider: true,
      documentFormattingProvider: true,
      documentSymbolProvider: true,
      definitionProvider: true,
      referencesProvider: true,
      renameProvider: { prepareProvider: true },
      documentHighlightProvider: true,
      documentLinkProvider: { resolveProvider: false },
      foldingRangeProvider: true,
      codeLensProvider: { resolveProvider: false },
      codeActionProvider: {
        codeActionKinds: [CodeActionKind.QuickFix, CodeActionKind.RefactorRewrite, CodeActionKind.RefactorExtract, CodeActionKind.RefactorInline],
      },
      inlayHintProvider: true,
      signatureHelpProvider: { triggerCharacters: [' '] },
      executeCommandProvider: { commands: [CONVERT_TO_CADDY, CONVERT_TO_TRAEFIK, ...(canOpenBrowser ? [REPORT_FALSE_POSITIVE_COMMAND] : [])] },
    },
  };
});

connection.onInitialized(() => {
  if (hasConfigurationCapability) {
    void connection.client.register(DidChangeConfigurationNotification.type, undefined);
  }
  for (const gateway of loadGatewayWorkspace(workspaceRoots)) documentState.gatewayCache.set(gateway.uri, gateway);
  void refreshSettings().then(() => documents.all().forEach((doc) => pipeline.revalidate(doc)));
});

connection.onDidChangeConfiguration(() => {
  void refreshSettings().then(() => documents.all().forEach((doc) => pipeline.revalidate(doc)));
});

documents.onDidOpen((event) => refreshDocument(event.document));
documents.onDidChangeContent((event) => refreshDocument(event.document));
documents.onDidClose((event) => {
  documentState.release(event.document.uri);
  void connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
});

connection.onShutdown(() => documentState.releaseAll());
connection.onExit(() => documentState.releaseAll());

connection.onCompletion((params): CompletionItem[] => {
  const doc = documents.get(params.textDocument.uri);
  const gateway = documentState.gatewayCache.get(params.textDocument.uri);
  if (doc && gateway) return settings.completionEnabled ? provideGatewayCompletions(gateway, doc, params.position) : [];
  const ingress = documentState.ingressCache.get(params.textDocument.uri);
  if (doc && ingress) {
    const lineStart = doc.offsetAt({ line: params.position.line, character: 0 });
    return settings.completionEnabled
      ? provideIngressCompletions(ingress, params.position, doc.getText().slice(lineStart, doc.offsetAt(params.position)))
      : [];
  }
  const ast = astCache.get(params.textDocument.uri);
  if (!settings.completionEnabled || !doc || !ast) return [];
  const lineStart = doc.offsetAt({ line: params.position.line, character: 0 });
  const linePrefix = doc.getText().slice(lineStart, doc.offsetAt(params.position));
  return provideCompletions(ast, getCatalog(), params.position, linePrefix);
});

connection.onHover((params): Hover | null => {
  const doc = documents.get(params.textDocument.uri);
  const gateway = documentState.gatewayCache.get(params.textDocument.uri);
  if (doc && gateway) return provideGatewayHover(gateway, doc, params.position);
  const ingress = documentState.ingressCache.get(params.textDocument.uri);
  if (ingress) return provideIngressHover(ingress, params.position);
  const ast = astCache.get(params.textDocument.uri);
  if (!ast) return null;
  const paths = createPathResolver(params.textDocument.uri, workspaceRoots);
  const certificate = paths ? provideCertificateHover(ast, params.position, new CertificateLoader(paths, settings.lint.certificates)) : null;
  return certificate ?? provideHover(ast, getCatalog(), params.position);
});

connection.onDocumentSymbol((params): DocumentSymbol[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast ? provideSymbols(ast) : [];
});

connection.onFoldingRanges((params): FoldingRange[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast ? provideFoldingRanges(ast) : [];
});

const symbolSearch = (): SymbolSearch => ({ openDocuments: astCache, workspaceRoots });

connection.onDefinition((params): Location[] => {
  const ast = astCache.get(params.textDocument.uri);
  if (!ast) return [];
  const variable = provideVariableDefinition(ast, params.position, symbolSearch());
  if (variable.length > 0) return variable;
  return provideDefinition(ast, params.position, {
    paths: createPathResolver(params.textDocument.uri, workspaceRoots),
    workspaceRoots,
  });
});

connection.onReferences((params): Location[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast ? provideReferences(ast, params.position, params.context.includeDeclaration, symbolSearch()) : [];
});

connection.onPrepareRename((params) => {
  const ast = astCache.get(params.textDocument.uri);
  return (ast && prepareRename(ast, params.position, symbolSearch())) ?? null;
});

connection.onRenameRequest((params): WorkspaceEdit | null => {
  const ast = astCache.get(params.textDocument.uri);
  return (ast && provideRename(ast, params.position, params.newName, symbolSearch())) ?? null;
});

connection.onDocumentHighlight((params): DocumentHighlight[] => {
  const ast = astCache.get(params.textDocument.uri);
  const symbol = ast && symbolAt(ast, params.position);
  if (!ast || !symbol) return [];
  return symbolOccurrences(ast)
    .filter((o) => o.kind === symbol.kind && o.name === symbol.name)
    .map((o) => ({ range: o.range, kind: o.definition ? DocumentHighlightKind.Write : DocumentHighlightKind.Read }));
});

connection.onDocumentLinks((params): DocumentLink[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast ? provideDocumentLinks(ast, createPathResolver(params.textDocument.uri, workspaceRoots)) : [];
});

connection.onCodeLens((params): CodeLens[] => {
  const ast = astCache.get(params.textDocument.uri);
  if (!ast || !settings.certViewCodeLens) return [];
  const paths = createPathResolver(params.textDocument.uri, workspaceRoots);
  return provideCertificateLenses(ast, paths, paths && new CertificateLoader(paths, settings.lint.certificates));
});

connection.onCodeAction((params): CodeAction[] => {
  const only = params.context.only;
  const reports = canOpenBrowser ? provideFalsePositiveReports(params.context.diagnostics) : [];
  return [...provideFixesAndRefactorings(params), ...reports].filter((action) => !only || only.some((kind) => action.kind?.startsWith(kind)));
});

function provideFixesAndRefactorings(params: CodeActionParams): CodeAction[] {
  const ingress = documentState.ingressCache.get(params.textDocument.uri);
  if (ingress) return provideIngressCodeActions(ingress, params.range);
  const quickFixes = provideQuickFixes(params.textDocument.uri, params.context.diagnostics);
  const ast = astCache.get(params.textDocument.uri);
  const doc = documents.get(params.textDocument.uri);
  if (!ast || !doc) return quickFixes;
  const refactorings = provideRefactorings({
    document: ast,
    text: doc.getText(),
    range: params.range,
    paths: createPathResolver(params.textDocument.uri, workspaceRoots),
    canCreateFiles,
  });
  return [...quickFixes, ...refactorings];
}

connection.languages.inlayHint.on((params): InlayHint[] => {
  const ast = astCache.get(params.textDocument.uri);
  return ast && settings.parameterNameHints ? provideInlayHints(ast, getCatalog(), params.range) : [];
});

connection.onSignatureHelp((params): SignatureHelp | null => {
  const ast = astCache.get(params.textDocument.uri);
  const doc = documents.get(params.textDocument.uri);
  if (!ast || !doc) return null;
  const lineStart = doc.offsetAt({ line: params.position.line, character: 0 });
  return provideSignatureHelp(ast, getCatalog(), params.position, doc.getText().slice(lineStart, doc.offsetAt(params.position)));
});

connection.onDocumentFormatting((params): TextEdit[] => {
  const doc = documents.get(params.textDocument.uri);
  if (doc && (documentState.ingressCache.has(params.textDocument.uri) || documentState.gatewayCache.has(params.textDocument.uri))) return [];
  if (!doc) return [];
  const ast = astCache.get(doc.uri) ?? parseNginx(doc.getText(), doc.uri);
  if (!looksLikeNginx(ast, getCatalog(), new ContextResolver(getCatalog(), ast))) return [];
  return formatEdits(doc.getText(), { ...params.options, alignValues: settings.alignValues, jinja: isJinjaTemplate(doc.uri) });
});

connection.onRequest('nginx/ingressMigrationReport', (): string => createIngressMigrationReport(workspaceRoots, documents.all()));

connection.onExecuteCommand(async (params) => {
  if (params.command === REPORT_FALSE_POSITIVE_COMMAND) {
    const uri = falsePositiveIssueUrl(params.arguments?.[0], { extension: EXTENSION_VERSION, nginx: settings.lint.nginxVersion });
    if (uri) await connection.window.showDocument({ uri, external: true });
    return null;
  }
  if (params.command !== CONVERT_TO_CADDY && params.command !== CONVERT_TO_TRAEFIK) return null;
  const request = params.arguments?.[0] as ConversionRequest | undefined;
  if (!request || typeof request.uri !== 'string') throw new Error('The conversion command needs an nginx document URI.');
  const document = documents.get(request.uri);
  const ast = astCache.get(request.uri);
  if (!document || !ast) throw new Error('Open the nginx configuration before converting it.');
  return convertNginx(document.getText(), ast, params.command, request.position);
});

async function refreshSettings(): Promise<void> {
  if (!hasConfigurationCapability) return;
  try {
    const parsed = parseServerSettings(await connection.workspace.getConfiguration('nginx'));
    const version = parsed.lint.cve.enabled || parsed.nginxVersion
      ? await resolveNginxVersion(parsed.nginxVersion, parsed.nginxExecutable)
      : undefined;
    settings = { ...parsed, lint: { ...parsed.lint, ...(version ? { nginxVersion: version } : {}), cve: { ...parsed.lint.cve, version } } };
  } catch {
    connection.console.error('Failed to read nginx settings, using defaults.');
  }
}

function refreshDocument(document: TextDocument): void {
  pipeline.refresh(document);
  for (const open of documents.all()) {
    if (open.uri !== document.uri && documentState.gatewayCache.has(open.uri)) pipeline.revalidate(open);
  }
}

documents.listen(connection);
connection.listen();
