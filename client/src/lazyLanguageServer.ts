import { Disposable, ExtensionContext, workspace } from 'vscode';

const NGINX_LANGUAGE_ID = 'nginx';

interface DocumentLike {
  readonly languageId: string;
  getText?(): string;
}

/** VS Code calls the lazy start needs, injectable for unit tests. */
export interface DocumentEventsApi {
  textDocuments(): readonly DocumentLike[];
  onDidOpenTextDocument(listener: (doc: DocumentLike) => void): Disposable;
  onDidChangeTextDocument(listener: (event: { document: DocumentLike }) => void): Disposable;
}

const vscodeApi: DocumentEventsApi = {
  textDocuments: () => workspace.textDocuments,
  onDidOpenTextDocument: (listener) => workspace.onDidOpenTextDocument(listener),
  onDidChangeTextDocument: (listener) => workspace.onDidChangeTextDocument(listener),
};

/** A start action that runs at most once, however many callers request it. */
export interface StartOnce {
  start(): Promise<boolean>;
  hasStarted(): boolean;
}

/**
 * Wrap a start action so repeated calls share the first attempt.
 * @param start Action that starts the language server and resolves to its success.
 */
export function createStartOnce(start: () => Promise<boolean>): StartOnce {
  let attempt: Promise<boolean> | undefined;
  return {
    start: () => (attempt ??= start()),
    hasStarted: () => attempt !== undefined,
  };
}

/**
 * Call `start` once the first nginx document is open. VS Code re-fires the open
 * event when a document's language changes, so detected files also trigger it.
 * @param context Extension context that owns the listener.
 * @param start Called at most once.
 * @param api VS Code calls; replaced in tests.
 */
export function startWhenNginxAppears(
  context: ExtensionContext,
  start: () => void,
  api: DocumentEventsApi = vscodeApi
): void {
  if (api.textDocuments().some(isRelevant)) {
    start();
    return;
  }
  const listeners: Disposable[] = [];
  const startIfRelevant = (doc: DocumentLike): void => {
    if (!isRelevant(doc)) return;
    for (const listener of listeners) listener.dispose();
    start();
  };
  listeners.push(api.onDidOpenTextDocument(startIfRelevant));
  listeners.push(api.onDidChangeTextDocument((event) => startIfRelevant(event.document)));
  context.subscriptions.push(...listeners);
}

function isRelevant(doc: DocumentLike): boolean {
  if (doc.languageId === NGINX_LANGUAGE_ID) return true;
  if (doc.languageId !== 'yaml' && doc.languageId !== 'helm') return false;
  const text = doc.getText?.() ?? '';
  return text.includes('nginx.ingress.kubernetes.io/')
    || (/apiVersion\s*:\s*["']?gateway\.networking\.k8s\.io\/(?:v1|v1beta1)\b/i.test(text)
      && /kind\s*:\s*["']?(?:GatewayClass|Gateway|HTTPRoute|GRPCRoute|TLSRoute|ReferenceGrant|BackendTLSPolicy)\b/i.test(text))
    || (/^\s*kind:\s*Ingress\s*$/m.test(text) && /(?:ingressClassName|kubernetes\.io\/ingress\.class)\s*:\s*["']?nginx\b/im.test(text));
}
