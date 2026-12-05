import { Position, Range } from 'vscode-languageserver/node';

export const INGRESS_ANNOTATION_PREFIX = 'nginx.ingress.kubernetes.io/';

export interface IngressAnnotationUse {
  readonly name: string;
  readonly value: string;
  readonly rawValue: string;
  readonly keyRange: Range;
  readonly valueRange: Range;
  readonly line: number;
}

export interface IngressResource {
  readonly name: string;
  readonly namespace: string;
  readonly kind: 'Ingress' | 'Helm values';
  readonly range: Range;
  readonly markerRange: Range;
  readonly annotations: readonly IngressAnnotationUse[];
}

export interface IngressYamlDocument {
  readonly uri: string;
  readonly ingresses: readonly IngressResource[];
  readonly annotations: readonly IngressAnnotationUse[];
}

interface SourceLine {
  readonly number: number;
  readonly text: string;
}

/**
 * Finds ingress-nginx resources without taking ownership of YAML parsing. It deliberately
 * recognizes only Kubernetes Ingress documents (or a values*.yaml ingress block) that contain
 * an ingress-nginx annotation or select the nginx ingress class.
 */
export function scanIngressYaml(text: string, uri: string): IngressYamlDocument {
  const lines = text.split(/\r?\n/).map((line, number) => ({ number, text: line }));
  const chunks: SourceLine[][] = [];
  let chunk: SourceLine[] = [];
  for (const line of lines) {
    const separator = line.text.trim();
    if ((separator === '---' || separator.startsWith('--- #')) && chunk.length > 0) {
      chunks.push(chunk);
      chunk = [];
    } else chunk.push(line);
  }
  if (chunk.length > 0) chunks.push(chunk);

  const ingresses: IngressResource[] = [];
  for (const documentLines of chunks) {
    const rootIndent = minimumMappingIndent(documentLines);
    const kindLine = documentLines.find((line) => indentation(line.text) === rootIndent && parsePair(line.text)?.key === 'kind' && unquote(parsePair(line.text)?.value ?? '') === 'Ingress');
    const apiLine = documentLines.find((line) => indentation(line.text) === rootIndent && parsePair(line.text)?.key === 'apiVersion');
    const manifest = Boolean(kindLine && apiLine && /(?:networking\.k8s\.io|extensions)\//.test(unquote(parsePair(apiLine.text)?.value ?? '')));
    const ingressValuesLine = !manifest && isValuesUri(uri) ? documentLines.find((line) => parsePair(line.text)?.key === 'ingress') : undefined;
    const helmValues = Boolean(ingressValuesLine);
    if (!manifest && !helmValues) continue;

    const metadataLine = manifest
      ? documentLines.find((line) => indentation(line.text) === rootIndent && parsePair(line.text)?.key === 'metadata')
      : ingressValuesLine;
    const annotationsLine = metadataLine && findDirectChild(documentLines, metadataLine, 'annotations');
    const annotations = annotationsLine ? findAnnotations(blockLines(documentLines, annotationsLine)) : [];
    const specLine = manifest
      ? documentLines.find((line) => indentation(line.text) === rootIndent && parsePair(line.text)?.key === 'spec')
      : ingressValuesLine;
    const classLine = specLine && findDirectChild(documentLines, specLine, 'ingressClassName', isNginxClass);
    const legacyClass = annotationsLine && findDirectChild(documentLines, annotationsLine, 'kubernetes.io/ingress.class', isNginxClass);
    if ((!manifest && !helmValues) || (annotations.length === 0 && !classLine && !legacyClass)) continue;

    const first = documentLines[0]?.number ?? 0;
    const last = documentLines.at(-1)?.number ?? first;
    const marker = annotations[0]?.keyRange ?? lineRange(classLine ?? legacyClass ?? kindLine ?? documentLines[0]);
    ingresses.push({
      name: findMetadataValue(documentLines, 'name') ?? (helmValues ? '(Helm values ingress)' : '(unnamed)'),
      namespace: findMetadataValue(documentLines, 'namespace') ?? 'default',
      kind: manifest ? 'Ingress' : 'Helm values',
      range: Range.create(first, 0, last, documentLines.at(-1)?.text.length ?? 0),
      markerRange: marker,
      annotations,
    });
  }
  return { uri, ingresses, annotations: ingresses.flatMap((ingress) => ingress.annotations) };
}

export function annotationAt(document: IngressYamlDocument, position: Position): IngressAnnotationUse | undefined {
  return document.annotations.find((annotation) => contains(annotation.keyRange, position) || contains(annotation.valueRange, position));
}

function findAnnotations(lines: readonly SourceLine[]): IngressAnnotationUse[] {
  const result: IngressAnnotationUse[] = [];
  const annotationIndent = minimumMappingIndent(lines);
  for (const line of lines) {
    if (indentation(line.text) !== annotationIndent) continue;
    const pair = parsePair(line.text);
    if (!pair?.key.startsWith(INGRESS_ANNOTATION_PREFIX)) continue;
    const keyStart = line.text.indexOf(pair.key);
    const rawStart = pair.value.length > 0 ? line.text.indexOf(pair.value, keyStart + pair.key.length) : line.text.length;
    const value = unquote(stripYamlComment(pair.value).trim());
    const quoteOffset = /^['"]/.test(pair.value.trim()) ? 1 : 0;
    const valueStart = Math.max(0, rawStart + quoteOffset);
    result.push({
      name: pair.key,
      value,
      rawValue: stripYamlComment(pair.value).trim(),
      keyRange: Range.create(line.number, keyStart, line.number, keyStart + pair.key.length),
      valueRange: Range.create(line.number, valueStart, line.number, valueStart + value.length),
      line: line.number,
    });
  }
  return result;
}

function findDirectChild(
  lines: readonly SourceLine[],
  parent: SourceLine,
  key: string,
  valuePredicate: (value: string) => boolean = () => true
): SourceLine | undefined {
  const parentIndent = indentation(parent.text);
  const children = blockLines(lines, parent);
  const childIndent = minimumMappingIndent(children);
  return children.find((line) => {
    const pair = parsePair(line.text);
    return indentation(line.text) === childIndent && indentation(line.text) > parentIndent && pair?.key === key && valuePredicate(pair.value);
  });
}

function blockLines(lines: readonly SourceLine[], parent: SourceLine): SourceLine[] {
  const index = lines.indexOf(parent);
  const parentIndent = indentation(parent.text);
  const result: SourceLine[] = [];
  for (let cursor = index + 1; cursor < lines.length; cursor++) {
    const line = lines[cursor];
    if (line.text.trim() && !line.text.trimStart().startsWith('{{') && indentation(line.text) <= parentIndent) break;
    result.push(line);
  }
  return result;
}

function minimumMappingIndent(lines: readonly SourceLine[]): number {
  const indents = lines.filter((line) => parsePair(line.text)).map((line) => indentation(line.text));
  return indents.length > 0 ? Math.min(...indents) : -1;
}

function findMetadataValue(lines: readonly SourceLine[], wanted: 'name' | 'namespace'): string | undefined {
  const metadataIndex = lines.findIndex((line) => parsePair(line.text)?.key === 'metadata');
  if (metadataIndex < 0) return undefined;
  const metadataIndent = indentation(lines[metadataIndex].text);
  for (let index = metadataIndex + 1; index < lines.length; index++) {
    const line = lines[index];
    if (line.text.trim() && indentation(line.text) <= metadataIndent) break;
    const pair = parsePair(line.text);
    if (pair?.key === wanted && indentation(line.text) > metadataIndent) return unquote(pair.value);
  }
  return undefined;
}

function parsePair(line: string): { key: string; value: string } | undefined {
  const match = line.match(/^\s*(?:"([^"]+)"|'([^']+)'|([^:#][^:]*?))\s*:\s*(.*?)\s*$/);
  if (!match) return undefined;
  return { key: (match[1] ?? match[2] ?? match[3]).trim(), value: match[4].trim() };
}

function stripYamlComment(value: string): string {
  const quote = value[0];
  if (quote === '"' || quote === "'") {
    for (let index = 1; index < value.length; index++) {
      if (value[index] !== quote) continue;
      if (quote === '"' && value[index - 1] === '\\') continue;
      if (quote === "'" && value[index + 1] === "'") {
        index++;
        continue;
      }
      return value.slice(0, index + 1);
    }
    return value;
  }
  return value.replace(/\s+#.*$/, '');
}

function unquote(value: string): string {
  const trimmed = stripYamlComment(value).trim();
  return (/^"[\s\S]*"$/.test(trimmed) || /^'[\s\S]*'$/.test(trimmed)) ? trimmed.slice(1, -1) : trimmed;
}

function isNginxClass(value: string): boolean {
  return /(?:^|[^a-z])nginx(?:$|[^a-z])/i.test(unquote(value));
}

function isValuesUri(uri: string): boolean {
  const file = decodeURIComponent(uri).split('/').at(-1)?.toLowerCase() ?? '';
  const extension = file.endsWith('.yaml') ? '.yaml' : file.endsWith('.yml') ? '.yml' : '';
  if (!extension) return false;
  const base = file.slice(0, -extension.length);
  return base === 'values' || base.startsWith('values-') || base.startsWith('values.') || base.endsWith('-values');
}

function indentation(line: string): number {
  return line.match(/^\s*/)?.[0].length ?? 0;
}

function lineRange(line: SourceLine | undefined): Range {
  return line ? Range.create(line.number, 0, line.number, line.text.length) : Range.create(0, 0, 0, 0);
}

function contains(range: Range, position: Position): boolean {
  return position.line === range.start.line && position.character >= range.start.character && position.character <= range.end.character;
}

