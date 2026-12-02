import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver-types';
import { Catalog } from '../../catalog/catalog';
import { ContextResolver } from '../../catalog/context';
import { NginxDocument } from '../../parser/ast';
import { PathResolver } from '../../navigation/pathResolver';

export const DIAGNOSTIC_SOURCE = 'nginx';

/** Per-rule switches, read from `nginx.validate.*`. */
export interface LintOptions {
  readonly unknownDirectives: boolean;
  readonly ignoredDirectives: readonly string[];
  readonly missingCertificates: boolean;
}

export const DEFAULT_LINT_OPTIONS: LintOptions = {
  unknownDirectives: true,
  ignoredDirectives: [],
  missingCertificates: true,
};

export interface RuleContext {
  readonly document: NginxDocument;
  readonly catalog: Catalog;
  readonly contexts: ContextResolver;
  readonly options: LintOptions;
  /** Undefined for documents that are not on disk. */
  readonly paths?: PathResolver;
}

/** A validation rule: inspects the whole document and reports diagnostics. */
export type Rule = (context: RuleContext) => Diagnostic[];

/** Stable diagnostic codes, used by tests and quick fixes. */
export const Codes = {
  syntax: 'syntax',
  unknownDirective: 'unknown-directive',
  notAllowedHere: 'not-allowed-here',
  argumentCount: 'argument-count',
  missingBlock: 'missing-block',
  unexpectedBlock: 'unexpected-block',
  proxyPassScheme: 'proxy-pass-scheme',
  missingCertificate: 'missing-certificate',
} as const;

export function diagnostic(
  range: Range,
  message: string,
  code: string,
  severity: DiagnosticSeverity = DiagnosticSeverity.Error
): Diagnostic {
  return { range, message, code, severity, source: DIAGNOSTIC_SOURCE };
}
