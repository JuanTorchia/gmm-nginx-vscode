import * as net from 'net';
import {
  CodeAction,
  CodeActionKind,
  CompletionItem,
  CompletionItemKind,
  Diagnostic,
  DiagnosticSeverity,
  Hover,
  InsertTextFormat,
  MarkupKind,
  Position,
  Range,
} from 'vscode-languageserver/node';
import { findIngressAnnotation, getIngressCatalog, IngressAnnotationDefinition } from './catalog';
import { annotationAt, IngressAnnotationUse, IngressYamlDocument } from './scanner';

export const INGRESS_SOURCE = 'nginx-ingress';

export const INGRESS_RULE_IDS: readonly string[] = [
  'ingress-nginx-retired',
  'ingress-nginx-deprecated-annotation',
  'ingress-nginx-unknown-annotation',
  'ingress-nginx-risky-snippet',
  'ingress-nginx-invalid-value',
];

const RISKY = new Set(['configuration-snippet', 'server-snippet', 'auth-snippet', 'stream-snippet']);
const DEPRECATED = new Map<string, string>([
  ['nginx.ingress.kubernetes.io/secure-backends', 'Use nginx.ingress.kubernetes.io/backend-protocol: "HTTPS" instead.'],
  ['nginx.ingress.kubernetes.io/whitelist-source-range', 'Use the inclusive alias nginx.ingress.kubernetes.io/allowlist-source-range instead.'],
  ['nginx.ingress.kubernetes.io/blacklist-source-range', 'Use nginx.ingress.kubernetes.io/denylist-source-range instead.'],
]);

export function validateIngressYaml(document: IngressYamlDocument): Diagnostic[] {
  if (document.ingresses.length === 0) return [];
  const diagnostics: Diagnostic[] = [{
    range: document.ingresses[0].markerRange,
    severity: DiagnosticSeverity.Information,
    source: INGRESS_SOURCE,
    code: 'ingress-nginx-retired',
    message: 'ingress-nginx was retired in March 2026 and no longer receives security fixes. Plan migration to Gateway API, Traefik, or F5 NGINX Ingress.',
  }];

  for (const annotation of document.annotations) {
    const suffix = annotation.name.slice(annotation.name.indexOf('/') + 1);
    const deprecated = DEPRECATED.get(annotation.name);
    if (deprecated) {
      diagnostics.push({
        range: annotation.keyRange,
        severity: DiagnosticSeverity.Warning,
        source: INGRESS_SOURCE,
        code: 'ingress-nginx-deprecated-annotation',
        message: `Deprecated ingress-nginx annotation. ${deprecated}`,
      });
    }
    const definition = findIngressAnnotation(annotation.name);
    if (!definition && !deprecated) {
      const suggestion = nearestAnnotation(annotation.name);
      diagnostics.push({
        range: annotation.keyRange,
        severity: DiagnosticSeverity.Warning,
        source: INGRESS_SOURCE,
        code: 'ingress-nginx-unknown-annotation',
        message: `Unknown ingress-nginx annotation.${suggestion ? ` Did you mean ${suggestion}?` : ''}`,
      });
    }
    if (RISKY.has(suffix)) {
      diagnostics.push({
        range: annotation.keyRange,
        severity: DiagnosticSeverity.Warning,
        source: INGRESS_SOURCE,
        code: 'ingress-nginx-risky-snippet',
        message: 'High-risk arbitrary NGINX snippet: it has no portable equivalent and snippet annotations were a source of CVE-2021-25742. Redesign and verify manually.',
      });
    }
    if (definition) {
      const issue = invalidValue(annotation, definition);
      if (issue) diagnostics.push({
        range: annotation.valueRange,
        severity: DiagnosticSeverity.Warning,
        source: INGRESS_SOURCE,
        code: 'ingress-nginx-invalid-value',
        message: issue,
      });
    }
  }
  return diagnostics;
}

export function provideIngressHover(document: IngressYamlDocument, position: Position): Hover | null {
  const use = annotationAt(document, position);
  if (!use) return null;
  const definition = findIngressAnnotation(use.name);
  if (!definition) return {
    range: use.keyRange,
    contents: { kind: MarkupKind.Markdown, value: `Unknown ingress-nginx annotation \`${use.name}\`.` },
  };
  const migration = definition.migration;
  return {
    range: use.keyRange,
    contents: {
      kind: MarkupKind.Markdown,
      value: [
        `### \`${definition.name}\``,
        '',
        `**Value:** \`${definition.type}\` · [official documentation](${definition.docsUrl})`,
        '',
        definition.documentation,
        '',
        '**Migration**',
        '',
        `- Gateway API (${migration.gatewayApi.portability}): ${migration.gatewayApi.equivalent}`,
        `- Traefik (${migration.traefik.portability}): ${migration.traefik.equivalent}`,
        `- F5 NGINX Ingress (${migration.f5.portability}): ${migration.f5.equivalent}`,
        `- HAProxy Kubernetes Ingress (${migration.haproxy.portability}): ${migration.haproxy.equivalent}`,
      ].join('\n'),
    },
  };
}

export function provideIngressCompletions(document: IngressYamlDocument, position: Position, linePrefix: string): CompletionItem[] {
  if (document.ingresses.length === 0) return [];
  const start = linePrefix.length - linePrefix.trimStart().length;
  const typed = linePrefix.trim().replace(/^['"]/, '');
  const prefix = 'nginx.ingress.kubernetes.io/';
  if ((!prefix.startsWith(typed) && !typed.startsWith(prefix)) || [...typed].some((character) => !'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-/'.includes(character))) return [];
  const range = Range.create(position.line, start, position.line, position.character);
  return getIngressCatalog().annotations.map((definition) => ({
    label: definition.name,
    kind: CompletionItemKind.Property,
    detail: `ingress-nginx · ${definition.type}`,
    documentation: { kind: MarkupKind.Markdown, value: `${definition.documentation}\n\nGateway API: ${definition.migration.gatewayApi.equivalent}` },
    textEdit: { range, newText: `${definition.name}: "\${1}"` },
    insertTextFormat: InsertTextFormat.Snippet,
  }));
}

export function provideIngressCodeActions(document: IngressYamlDocument, range: Range): CodeAction[] {
  const annotation = document.annotations.find((candidate) => rangesOverlap(candidate.keyRange, range) || rangesOverlap(candidate.valueRange, range));
  if (!annotation) return [];
  return [{
    title: 'Open ingress-nginx migration mapping',
    kind: CodeActionKind.QuickFix,
    command: { title: 'Open migration mapping', command: 'nginx.openIngressMigrationGuide', arguments: [annotation.name] },
  }];
}

function invalidValue(use: IngressAnnotationUse, definition: IngressAnnotationDefinition): string | undefined {
  if (/^\{\{/.test(use.rawValue) || /^[|>][+-]?$/.test(use.rawValue)) return undefined;
  if (!/^['"]/.test(use.rawValue) && isYamlNonStringScalar(use.rawValue)) {
    return 'Kubernetes annotation values must be YAML strings; quote this value.';
  }
  const type = definition.type.toLowerCase();
  const value = use.value;
  if ((type.includes('true') && type.includes('false')) || type.includes('bool')) {
    if (!/^(true|false)$/i.test(value)) return `Expected "true" or "false", got ${JSON.stringify(value)}.`;
  } else if (type === 'number') {
    if (!/^\d+$/.test(value)) return `Expected a non-negative integer, got ${JSON.stringify(value)}.`;
  } else if (type === '[]int') {
    if (!value.split(',').every((part) => /^\d+$/.test(part.trim()))) return 'Expected a comma-separated list of integer HTTP status codes.';
  } else if (type === 'cidr') {
    if (!value.split(',').every(validCidr)) return 'Expected a comma-separated list of IP addresses or CIDR ranges.';
  } else {
    const choices = [...type.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    if (choices.length > 0 && !choices.includes(value)) return `Expected one of ${choices.map((choice) => `"${choice}"`).join(', ')}.`;
  }
  const suffix = definition.name.slice(definition.name.indexOf('/') + 1);
  if (suffix === 'backend-protocol' && !/^(HTTP|HTTPS|AUTO_HTTP|GRPC|GRPCS|FCGI)$/i.test(value)) {
    return 'Expected HTTP, HTTPS, AUTO_HTTP, GRPC, GRPCS, or FCGI.';
  }
  if (suffix === 'proxy-http-version' && !/^(1\.0|1\.1)$/.test(value)) return 'Expected "1.0" or "1.1".';
  if (suffix === 'affinity' && value !== 'cookie') return 'ingress-nginx supports only "cookie" affinity.';
  if (suffix === 'canary-weight' && (!/^\d+$/.test(value) || Number(value) > 100)) return 'Expected an integer from 0 through 100.';
  if (suffix === 'proxy-body-size' && !/^(?:0|\d+[kKmMgG]?)$/.test(value)) return 'Expected an NGINX size such as "1m", "512k", or "0".';
  return undefined;
}

function isYamlNonStringScalar(value: string): boolean {
  if (/^(true|false)$/i.test(value)) return true;
  if (value.trim().length === 0) return false;
  const numeric = Number(value);
  return Number.isFinite(numeric) && /^[-+]?\d/.test(value);
}

function validCidr(candidate: string): boolean {
  const [address, prefix, extra] = candidate.trim().split('/');
  const version = net.isIP(address);
  if (!version || extra !== undefined) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  return Number(prefix) <= (version === 4 ? 32 : 128);
}

function nearestAnnotation(name: string): string | undefined {
  let best: { name: string; distance: number } | undefined;
  for (const candidate of getIngressCatalog().annotations) {
    const distance = levenshtein(name, candidate.name);
    if (!best || distance < best.distance) best = { name: candidate.name, distance };
  }
  return best && best.distance <= 5 ? best.name : undefined;
}

function levenshtein(left: string, right: string): number {
  const row = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= right.length; j++) {
      const saved = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (left[i - 1] === right[j - 1] ? 0 : 1));
      previous = saved;
    }
  }
  return row[right.length];
}

function rangesOverlap(left: Range, right: Range): boolean {
  if (left.start.line !== right.start.line) return left.start.line <= right.end.line && right.start.line <= left.end.line;
  return left.start.character <= right.end.character && right.start.character <= left.end.character;
}

