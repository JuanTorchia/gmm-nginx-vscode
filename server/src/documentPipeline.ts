import { Connection } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getCatalog } from './catalog/catalog';
import { MAX_VALIDATION_LINE_COUNT, shouldSkipValidationForLineCount } from './documentSizePolicy';
import { DocumentState } from './documentState';
import { scanIngressYaml } from './ingress/scanner';
import { validateIngressYaml } from './ingress/providers';
import { isGatewayYaml, scanGatewayDocument, validateGatewayDocument } from './gateway';
import { createPathResolver } from './navigation/pathResolver';
import { parseNginx } from './parser/parser';
import { ServerSettings } from './settings';
import { validate } from './validation/validator';

const VALIDATION_DEBOUNCE_MS = 300;

/** Live server context read by the pipeline at the moment each step runs. */
export interface PipelineContext {
  readonly settings: ServerSettings;
  /** Absolute paths of the open workspace folders, for file-reference checks. */
  readonly workspaceRoots: readonly string[];
}

/**
 * Parses documents into the AST cache and publishes debounced diagnostics,
 * skipping validation for oversized documents.
 */
export class DocumentPipeline {
  constructor(
    private readonly connection: Connection,
    private readonly documentState: DocumentState,
    private readonly getContext: () => PipelineContext
  ) {}

  /** Parse an opened or changed document and schedule its validation. */
  refresh(doc: TextDocument): void {
    if (this.handleOversizedDocument(doc)) return;
    if (isYamlLanguage(doc.languageId)) {
      this.documentState.astCache.delete(doc.uri);
      if (isGatewayYaml(doc.getText())) {
        this.documentState.ingressCache.delete(doc.uri);
        this.documentState.gatewayCache.set(doc.uri, scanGatewayDocument(doc));
      } else {
        this.documentState.gatewayCache.delete(doc.uri);
        this.documentState.ingressCache.set(doc.uri, scanIngressYaml(doc.getText(), doc.uri));
      }
    } else {
      this.documentState.ingressCache.delete(doc.uri);
      this.documentState.gatewayCache.delete(doc.uri);
      this.documentState.astCache.set(doc.uri, parseNginx(doc.getText(), doc.uri));
    }
    this.scheduleValidation(doc);
  }

  /** Re-validate an already parsed document, e.g. after a settings change. */
  revalidate(doc: TextDocument): void {
    if (this.handleOversizedDocument(doc)) return;
    this.scheduleValidation(doc);
  }

  private scheduleValidation(doc: TextDocument): void {
    this.documentState.scheduleValidation(doc.uri, VALIDATION_DEBOUNCE_MS, () => this.validateDocument(doc));
  }

  private validateDocument(doc: TextDocument): void {
    const { settings, workspaceRoots } = this.getContext();
    const gateway = this.documentState.gatewayCache.get(doc.uri);
    if (gateway) {
      void this.connection.sendDiagnostics({ uri: doc.uri, diagnostics: settings.validationEnabled ? validateGatewayDocument(gateway, this.documentState.gatewayCache.values()) : [] });
      return;
    }
    const ingress = this.documentState.ingressCache.get(doc.uri);
    if (ingress) {
      void this.connection.sendDiagnostics({ uri: doc.uri, diagnostics: settings.validationEnabled ? validateIngressYaml(ingress) : [] });
      return;
    }
    const ast = this.documentState.astCache.get(doc.uri);
    if (!ast || !settings.validationEnabled) {
      this.clearDiagnostics(doc.uri);
      return;
    }
    const diagnostics = validate(ast, getCatalog(), settings.lint, createPathResolver(doc.uri, workspaceRoots));
    void this.connection.sendDiagnostics({ uri: doc.uri, diagnostics });
  }

  private handleOversizedDocument(doc: TextDocument): boolean {
    const { oversizedDocuments } = this.documentState;
    if (!shouldSkipValidationForLineCount(doc.lineCount)) {
      oversizedDocuments.markAllowed(doc.uri);
      return false;
    }
    this.documentState.astCache.delete(doc.uri);
    this.documentState.ingressCache.delete(doc.uri);
    this.documentState.gatewayCache.delete(doc.uri);
    this.documentState.clearPendingValidation(doc.uri);
    this.clearDiagnostics(doc.uri);
    if (oversizedDocuments.markSkipped(doc.uri)) {
      void this.connection.window.showInformationMessage(
        `nginx diagnostics skipped for this file because it has ${doc.lineCount} lines, above the ${MAX_VALIDATION_LINE_COUNT} line limit. Syntax highlighting remains active.`
      );
    }
    return true;
  }

  private clearDiagnostics(uri: string): void {
    void this.connection.sendDiagnostics({ uri, diagnostics: [] });
  }
}

function isYamlLanguage(languageId: string): boolean {
  return languageId === 'yaml' || languageId === 'helm';
}
