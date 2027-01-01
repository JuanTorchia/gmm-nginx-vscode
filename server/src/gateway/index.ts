import { CompletionItem, CompletionItemKind, Diagnostic, DiagnosticSeverity, Hover, InsertTextFormat, MarkupKind, Position, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isPair, isSeq, Node as YAMLNode, parseAllDocuments } from 'yaml';
import schemaJson from '../data/gateway-api-schema.json';

const GROUP = 'gateway.networking.k8s.io';
const VERSIONS = new Set(['v1', 'v1beta1']);
const GATEWAY_KINDS = new Set(['GatewayClass', 'Gateway', 'HTTPRoute', 'GRPCRoute', 'TLSRoute', 'ReferenceGrant', 'BackendTLSPolicy']);
const ROUTE_KINDS = new Set(['HTTPRoute', 'GRPCRoute', 'TLSRoute']);
export const GATEWAY_SOURCE = 'Gateway API';

export const GATEWAY_RULE_IDS: readonly string[] = [
  'gateway-tls-options-only',
  'gateway-tls-certificate-required',
  'gateway-reference-grant-required',
  'gateway-parent-not-found',
  'gateway-section-not-found',
  'gateway-hostname-not-covered',
  'gateway-duplicate-route-match',
  'gateway-backend-not-found',
  'gateway-backend-port-not-found',
  'gateway-filter-invalid',
  'gateway-filter-config-missing',
  'gateway-filter-conflict',
];


function isGatewayResource(apiVersion: string, kind: string): boolean {
  const prefix = `${GROUP}/`;
  return apiVersion.startsWith(prefix)
    && VERSIONS.has(apiVersion.slice(prefix.length))
    && GATEWAY_KINDS.has(kind);
}

interface SchemaNode {
  readonly type?: string;
  readonly description?: string;
  readonly format?: string;
  readonly default?: unknown;
  readonly enum?: readonly unknown[];
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly items?: SchemaNode;
  readonly additionalProperties?: SchemaNode;
}

interface SchemaCatalog {
  readonly release: string;
  readonly source: string;
  readonly resources: Readonly<Record<string, Readonly<Record<string, SchemaNode>>>>;
}

interface FieldLocation {
  readonly path: readonly string[];
  readonly keyRange: Range;
  readonly valueRange: Range;
  readonly keyStart: number;
  readonly valueStart: number;
  readonly valueEnd: number;
  readonly indent: number;
}

interface ContainerLocation {
  readonly path: readonly string[];
  readonly start: number;
  readonly end: number;
}

export interface GatewayResource {
  readonly uri: string;
  readonly apiVersion: string;
  readonly version: string;
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly range: Range;
  readonly start: number;
  readonly end: number;
  readonly fields: readonly FieldLocation[];
  readonly containers: readonly ContainerLocation[];
}

export interface GatewayDocument {
  readonly uri: string;
  readonly text: string;
  readonly resources: readonly GatewayResource[];
  readonly diagnostics: readonly Diagnostic[];
}

const catalog = schemaJson as SchemaCatalog;
export const GATEWAY_API_RELEASE = catalog.release;

export function isGatewayYaml(text: string): boolean {
  for (const parsed of parseAllDocuments(maskHelmTemplates(text), { uniqueKeys: false })) {
    if (!parsed.contents || !isMap(parsed.contents)) continue;
    let data: unknown;
    try {
      data = parsed.toJS();
    } catch {
      continue;
    }
    if (!isRecord(data)) continue;
    const apiVersion = stringValue(data.apiVersion);
    const kind = stringValue(data.kind);
    if (apiVersion && kind && isGatewayResource(apiVersion, kind)) return true;
  }
  return false;
}

export function scanGatewayDocument(document: TextDocument): GatewayDocument {
  const text = maskHelmTemplates(document.getText());
  const diagnostics: Diagnostic[] = [];
  const resources: GatewayResource[] = [];
  for (const parsed of parseAllDocuments(text, { keepSourceTokens: true, uniqueKeys: false })) {
    const root = parsed.contents;
    if (!root || !isMap(root)) continue;
    const data = parsed.toJS() as unknown;
    if (!isRecord(data)) continue;
    const apiVersion = stringValue(data.apiVersion);
    const kind = stringValue(data.kind);
    if (!apiVersion || !kind) continue;
    const version = apiVersion.startsWith(`${GROUP}/`) ? apiVersion.slice(GROUP.length + 1) : '';
    const gatewayKind = isGatewayResource(apiVersion, kind);
    const serviceKind = apiVersion === 'v1' && kind === 'Service';
    if (!gatewayKind && !serviceKind) continue;
    const metadata = recordValue(data.metadata);
    const name = stringValue(metadata.name) ?? '(unnamed)';
    const namespace = stringValue(metadata.namespace) ?? 'default';
    const fields: FieldLocation[] = [];
    const containers: ContainerLocation[] = [];
    walkYaml(root, [], document, fields, containers);
    const offsets = nodeOffsets(root);
    resources.push({
      uri: document.uri,
      apiVersion,
      version: gatewayKind ? version : 'v1',
      kind,
      namespace,
      name,
      data,
      range: offsetsToRange(document, offsets[0], offsets[1]),
      start: offsets[0],
      end: offsets[1],
      fields,
      containers,
    });
  }
  return { uri: document.uri, text: document.getText(), resources, diagnostics };
}

export function provideGatewayCompletions(state: GatewayDocument, document: TextDocument, position: Position): CompletionItem[] {
  const offset = document.offsetAt(position);
  const resource = resourceAtOffset(state, offset);
  if (!resource) return [];
  const schema = resourceSchema(resource);
  if (!schema) return [];
  const path = completionContainerPath(resource, document, position, offset);
  const containerSchema = schemaAtPath(schema, path);
  if (!containerSchema?.properties) return [];
  const existing = recordAtPath(resource.data, path);
  return Object.entries(containerSchema.properties)
    .filter(([name]) => !(name in existing))
    .map(([name, property]) => ({
      label: name,
      kind: CompletionItemKind.Property,
      detail: `${resource.kind} · ${schemaType(property)}`,
      documentation: property.description ? { kind: MarkupKind.Markdown, value: property.description } : undefined,
      insertText: completionText(name, property),
      insertTextFormat: InsertTextFormat.Snippet,
      sortText: `${containerSchema.required?.includes(name) ? '0' : '1'}-${name}`,
    }));
}

export function provideGatewayHover(state: GatewayDocument, document: TextDocument, position: Position): Hover | null {
  const offset = document.offsetAt(position);
  const resource = resourceAtOffset(state, offset);
  if (!resource) return null;
  const field = resource.fields
    .filter((candidate) => offset >= candidate.keyStart && offset <= candidate.valueEnd)
    .sort((left, right) => right.path.length - left.path.length)[0];
  if (!field) return null;
  const schema = resourceSchema(resource);
  const property = schema && schemaAtPath(schema, field.path);
  if (!property) return null;
  const name = field.path.at(-1) ?? resource.kind;
  const details = [`### \`${name}\``, '', `**Type:** \`${schemaType(property)}\``];
  if (property.enum) details.push(` · **Allowed:** ${property.enum.map((item) => `\`${String(item)}\``).join(', ')}`);
  if (property.description) details.push('', property.description);
  details.push('', `[Gateway API ${catalog.release} schema](${catalog.source})`);
  return { range: field.keyRange, contents: { kind: MarkupKind.Markdown, value: details.join('\n') } };
}

export function validateGatewayDocument(document: GatewayDocument, workspace: Iterable<GatewayDocument>): Diagnostic[] {
  const all = [...workspace].flatMap((item) => item.resources);
  const gateways = all.filter((item) => item.kind === 'Gateway');
  const services = all.filter((item) => item.kind === 'Service');
  const grants = all.filter((item) => item.kind === 'ReferenceGrant');
  const diagnostics: Diagnostic[] = [...document.diagnostics];
  for (const resource of document.resources) {
    if (resource.kind === 'Gateway') validateGateway(resource, grants, diagnostics);
    if (ROUTE_KINDS.has(resource.kind)) validateRoute(resource, gateways, services, grants, diagnostics);
  }
  return diagnostics;
}

function validateGateway(resource: GatewayResource, grants: readonly GatewayResource[], diagnostics: Diagnostic[]): void {
  const spec = recordValue(resource.data.spec);
  for (const [index, listenerValue] of arrayValue(spec.listeners).entries()) {
    const listener = recordValue(listenerValue);
    const protocol = stringValue(listener.protocol);
    const tls = recordValue(listener.tls);
    const mode = stringValue(tls.mode) ?? 'Terminate';
    const certificateRefs = arrayValue(tls.certificateRefs);
    if ((protocol === 'HTTPS' || protocol === 'TLS') && mode !== 'Passthrough' && certificateRefs.length === 0) {
      const name = JSON.stringify(stringValue(listener.name) ?? index);
      const path = ['spec', 'listeners', String(index), 'tls'];
      if (Object.keys(recordValue(tls.options)).length > 0) {
        diagnostics.push(diagnostic(resource, path, DiagnosticSeverity.Warning, 'gateway-tls-options-only', `TLS listener ${name} sets options but no certificateRefs. The Gateway API schema allows this, but Traefik 3.8 and NGINX Gateway Fabric 2.9 reject the listener at runtime.`));
      } else {
        diagnostics.push(diagnostic(resource, path, DiagnosticSeverity.Error, 'gateway-tls-certificate-required', `TLS listener ${name} must define certificateRefs or options.`));
      }
    }
    for (const [refIndex, value] of certificateRefs.entries()) {
      const reference = recordValue(value);
      const namespace = stringValue(reference.namespace) ?? resource.namespace;
      if (namespace === resource.namespace || templated(namespace)) continue;
      const kind = stringValue(reference.kind) ?? 'Secret';
      const group = stringValue(reference.group) ?? '';
      const name = stringValue(reference.name);
      if (!hasReferenceGrant(grants, resource, namespace, group, kind, name)) {
        diagnostics.push(diagnostic(resource, ['spec', 'listeners', String(index), 'tls', 'certificateRefs', String(refIndex)], DiagnosticSeverity.Error, 'gateway-reference-grant-required', `Cross-namespace ${kind} reference to ${namespace}/${name ?? '(unnamed)'} requires a ReferenceGrant in namespace ${namespace}.`));
      }
    }
  }
}

function validateRoute(
  resource: GatewayResource,
  gateways: readonly GatewayResource[],
  services: readonly GatewayResource[],
  grants: readonly GatewayResource[],
  diagnostics: Diagnostic[],
): void {
  const spec = recordValue(resource.data.spec);
  const hostnames = arrayValue(spec.hostnames).map(stringValue).filter((value): value is string => Boolean(value));
  const parentRefs = arrayValue(spec.parentRefs);
  for (const [index, value] of parentRefs.entries()) {
    const reference = recordValue(value);
    if ((stringValue(reference.group) ?? GROUP) !== GROUP || (stringValue(reference.kind) ?? 'Gateway') !== 'Gateway') continue;
    const name = stringValue(reference.name);
    const namespace = stringValue(reference.namespace) ?? resource.namespace;
    if (!name || templated(name) || templated(namespace)) continue;
    const gateway = closestResource(resource, gateways.filter((candidate) => candidate.namespace === namespace && candidate.name === name));
    if (!gateway) {
      diagnostics.push(diagnostic(resource, ['spec', 'parentRefs', String(index)], DiagnosticSeverity.Error, 'gateway-parent-not-found', `Gateway ${namespace}/${name} was not found in this workspace.`));
      continue;
    }
    const listeners = arrayValue(recordValue(gateway.data.spec).listeners).map(recordValue);
    const sectionName = stringValue(reference.sectionName);
    const selected = sectionName ? listeners.filter((listener) => stringValue(listener.name) === sectionName) : listeners;
    if (sectionName && selected.length === 0) {
      diagnostics.push(diagnostic(resource, ['spec', 'parentRefs', String(index), 'sectionName'], DiagnosticSeverity.Error, 'gateway-section-not-found', `Gateway ${namespace}/${name} has no listener named ${JSON.stringify(sectionName)}.`));
      continue;
    }
    if (hostnames.length > 0) {
      const covered = hostnames.some((hostname) => templated(hostname) || selected.some((listener) => {
        const listenerHostname = stringValue(listener.hostname);
        return !listenerHostname || hostnamesIntersect(hostname, listenerHostname);
      }));
      if (!covered) diagnostics.push(diagnostic(resource, ['spec', 'hostnames'], DiagnosticSeverity.Error, 'gateway-hostname-not-covered', `No route hostname intersects a selected listener hostname on Gateway ${namespace}/${name}.`));
    }
  }

  const seenMatches = new Map<string, number>();
  for (const [ruleIndex, ruleValue] of arrayValue(spec.rules).entries()) {
    const rule = recordValue(ruleValue);
    const matches = arrayValue(rule.matches);
    const effectiveMatches = matches.length > 0 ? matches : [{}];
    for (const match of effectiveMatches) {
      const normalized = stableStringify(match);
      const previous = seenMatches.get(normalized);
      if (previous !== undefined) {
        diagnostics.push(diagnostic(resource, ['spec', 'rules', String(ruleIndex), 'matches'], DiagnosticSeverity.Warning, 'gateway-duplicate-route-match', `Route match duplicates a match in rule ${previous + 1}; the later rule may be unreachable.`));
      } else seenMatches.set(normalized, ruleIndex);
    }
    validateFilters(resource, rule, ruleIndex, diagnostics);
    for (const [backendIndex, backend] of arrayValue(rule.backendRefs).entries()) {
      validateBackendRef(resource, recordValue(backend), ['spec', 'rules', String(ruleIndex), 'backendRefs', String(backendIndex)], services, grants, diagnostics);
    }
    for (const [filterIndex, filterValue] of arrayValue(rule.filters).entries()) {
      const filter = recordValue(filterValue);
      if (stringValue(filter.type) === 'RequestMirror') {
        validateBackendRef(resource, recordValue(recordValue(filter.requestMirror).backendRef), ['spec', 'rules', String(ruleIndex), 'filters', String(filterIndex), 'requestMirror', 'backendRef'], services, grants, diagnostics);
      }
    }
  }
}

function validateBackendRef(
  route: GatewayResource,
  reference: Readonly<Record<string, unknown>>,
  path: readonly string[],
  services: readonly GatewayResource[],
  grants: readonly GatewayResource[],
  diagnostics: Diagnostic[],
): void {
  const group = stringValue(reference.group) ?? '';
  const kind = stringValue(reference.kind) ?? 'Service';
  if (group !== '' || kind !== 'Service') return;
  const name = stringValue(reference.name);
  const namespace = stringValue(reference.namespace) ?? route.namespace;
  if (!name || templated(name) || templated(namespace)) return;
  const service = closestResource(route, services.filter((candidate) => candidate.namespace === namespace && candidate.name === name));
  if (!service) {
    diagnostics.push(diagnostic(route, path, DiagnosticSeverity.Warning, 'gateway-backend-not-found', `Service ${namespace}/${name} was not found in this workspace; it may exist in another deployment source.`));
  } else if (stringValue(reference.port) !== undefined && !templated(stringValue(reference.port) ?? '')) {
    const port = stringValue(reference.port) ?? '';
    const wanted = Number(port);
    const ports = arrayValue(recordValue(service.data.spec).ports).map(recordValue);
    if (!ports.some((servicePort) => Number(servicePort.port) === wanted)) {
      diagnostics.push(diagnostic(route, [...path, 'port'], DiagnosticSeverity.Warning, 'gateway-backend-port-not-found', `Service ${namespace}/${name} does not expose port ${port} in this workspace.`));
    }
  }
  if (namespace !== route.namespace && !hasReferenceGrant(grants, route, namespace, group, kind, name)) {
    diagnostics.push(diagnostic(route, path, DiagnosticSeverity.Error, 'gateway-reference-grant-required', `Cross-namespace Service reference to ${namespace}/${name} requires a ReferenceGrant in namespace ${namespace}.`));
  }
}

function validateFilters(resource: GatewayResource, rule: Readonly<Record<string, unknown>>, ruleIndex: number, diagnostics: Diagnostic[]): void {
  const filters = arrayValue(rule.filters).map(recordValue);
  const allowed = resource.kind === 'HTTPRoute'
    ? new Set(['RequestHeaderModifier', 'ResponseHeaderModifier', 'RequestRedirect', 'URLRewrite', 'RequestMirror', 'ExtensionRef', 'CORS', 'ExternalAuth'])
    : new Set(['RequestHeaderModifier', 'ResponseHeaderModifier', 'RequestMirror', 'ExtensionRef']);
  const fieldByType: Readonly<Record<string, string>> = {
    RequestHeaderModifier: 'requestHeaderModifier',
    ResponseHeaderModifier: 'responseHeaderModifier',
    RequestRedirect: 'requestRedirect',
    URLRewrite: 'urlRewrite',
    RequestMirror: 'requestMirror',
    ExtensionRef: 'extensionRef',
    CORS: 'cors',
    ExternalAuth: 'externalAuth',
  };
  const types = filters.map((filter) => stringValue(filter.type)).filter((value): value is string => Boolean(value));
  for (const [filterIndex, filter] of filters.entries()) {
    const type = stringValue(filter.type);
    if (!type || templated(type)) continue;
    if (!allowed.has(type)) {
      diagnostics.push(diagnostic(resource, ['spec', 'rules', String(ruleIndex), 'filters', String(filterIndex), 'type'], DiagnosticSeverity.Error, 'gateway-filter-invalid', `${type} is not a valid ${resource.kind} filter type.`));
      continue;
    }
    const requiredField = fieldByType[type];
    if (requiredField && !isRecord(filter[requiredField])) {
      diagnostics.push(diagnostic(resource, ['spec', 'rules', String(ruleIndex), 'filters', String(filterIndex)], DiagnosticSeverity.Error, 'gateway-filter-config-missing', `${type} filter must define ${requiredField}.`));
    }
  }
  if (types.includes('RequestRedirect') && types.includes('URLRewrite')) {
    diagnostics.push(diagnostic(resource, ['spec', 'rules', String(ruleIndex), 'filters'], DiagnosticSeverity.Error, 'gateway-filter-conflict', 'RequestRedirect and URLRewrite cannot be combined in the same HTTPRoute rule.'));
  }
  if (types.includes('RequestRedirect') && arrayValue(rule.backendRefs).length > 0) {
    diagnostics.push(diagnostic(resource, ['spec', 'rules', String(ruleIndex), 'backendRefs'], DiagnosticSeverity.Error, 'gateway-filter-conflict', 'A RequestRedirect rule cannot also forward to backendRefs.'));
  }
}

function hasReferenceGrant(
  grants: readonly GatewayResource[],
  from: GatewayResource,
  targetNamespace: string,
  targetGroup: string,
  targetKind: string,
  targetName: string | undefined,
): boolean {
  return grants.some((grant) => {
    if (grant.namespace !== targetNamespace) return false;
    const spec = recordValue(grant.data.spec);
    const fromAllowed = arrayValue(spec.from).map(recordValue).some((entry) =>
      stringValue(entry.group) === GROUP && stringValue(entry.kind) === from.kind && stringValue(entry.namespace) === from.namespace
    );
    const toAllowed = arrayValue(spec.to).map(recordValue).some((entry) => {
      const group = stringValue(entry.group) ?? '';
      const name = stringValue(entry.name);
      return group === targetGroup && stringValue(entry.kind) === targetKind && (!name || name === targetName);
    });
    return fromAllowed && toAllowed;
  });
}

function hostnamesIntersect(left: string, right: string): boolean {
  const normalize = (value: string): string => value.toLowerCase().replace(/\.$/, '');
  const a = normalize(left);
  const b = normalize(right);
  return a === b || wildcardMatches(a, b) || wildcardMatches(b, a);
}

function wildcardMatches(pattern: string, hostname: string): boolean {
  return pattern.startsWith('*.') && hostname.endsWith(pattern.slice(1));
}

function closestResource(from: GatewayResource, candidates: readonly GatewayResource[]): GatewayResource | undefined {
  return [...candidates].sort((left, right) => uriAffinity(from.uri, right.uri) - uriAffinity(from.uri, left.uri))[0];
}

function uriAffinity(left: string, right: string): number {
  const leftParts = left.split('/').slice(0, -1);
  const rightParts = right.split('/').slice(0, -1);
  let score = 0;
  while (score < leftParts.length && score < rightParts.length && leftParts[score] === rightParts[score]) score += 1;
  return score;
}

function diagnostic(resource: GatewayResource, path: readonly string[], severity: DiagnosticSeverity, code: string, message: string): Diagnostic {
  const field = findField(resource, path);
  return { range: field?.valueRange ?? field?.keyRange ?? resource.range, severity, source: GATEWAY_SOURCE, code, message };
}

function findField(resource: GatewayResource, path: readonly string[]): FieldLocation | undefined {
  for (let length = path.length; length > 0; length -= 1) {
    const key = path.slice(0, length).join('\u0000');
    const match = resource.fields.find((field) => field.path.join('\u0000') === key);
    if (match) return match;
  }
  return undefined;
}

function resourceSchema(resource: GatewayResource): SchemaNode | undefined {
  return catalog.resources[resource.kind]?.[resource.version];
}

function resourceAtOffset(state: GatewayDocument, offset: number): GatewayResource | undefined {
  const candidates = state.resources.filter((resource) => resource.kind !== 'Service' && resource.start <= offset);
  const resource = candidates.sort((left, right) => right.start - left.start)[0];
  if (!resource) return undefined;
  const next = state.resources.filter((candidate) => candidate.start > resource.start).sort((left, right) => left.start - right.start)[0];
  return !next || offset < next.start ? resource : undefined;
}

function schemaAtPath(root: SchemaNode, path: readonly string[]): SchemaNode | undefined {
  let current: SchemaNode | undefined = root;
  for (const segment of path) {
    if (!current) return undefined;
    current = /^\d+$/.test(segment) ? current.items : current.properties?.[segment] ?? current.additionalProperties;
  }
  return current;
}

function completionContainerPath(resource: GatewayResource, document: TextDocument, position: Position, offset: number): readonly string[] {
  const direct = resource.containers
    .filter((container) => offset >= container.start && offset <= container.end + 1)
    .sort((left, right) => right.path.length - left.path.length)[0];
  if (direct) return direct.path.filter((part) => !/^\d+$/.test(part) || part !== direct.path.at(-1));
  const lineStart = document.offsetAt({ line: position.line, character: 0 });
  const prefix = document.getText().slice(lineStart, offset);
  const indent = prefix.match(/^\s*/)?.[0].length ?? 0;
  const previous = resource.fields
    .filter((field) => field.keyStart < offset && field.indent < indent)
    .sort((left, right) => right.keyStart - left.keyStart)[0];
  if (!previous) return [];
  const schema = resourceSchema(resource);
  const previousSchema = schema && schemaAtPath(schema, previous.path);
  return previousSchema?.type === 'object' ? previous.path : previous.path.slice(0, -1);
}

function completionText(name: string, schema: SchemaNode): string {
  if (schema.type === 'object') return `${name}:\n  \${1}`;
  if (schema.type === 'array') return `${name}:\n  - \${1}`;
  if (schema.enum?.length) return `${name}: \${1|${schema.enum.map(String).join(',')}|}`;
  if (schema.type === 'boolean') return `${name}: \${1|true,false|}`;
  if (schema.type === 'integer' || schema.type === 'number') return `${name}: \${1:0}`;
  return `${name}: \${1}`;
}

function schemaType(schema: SchemaNode): string {
  if (schema.type === 'array') return `array<${schema.items ? schemaType(schema.items) : 'unknown'}>`;
  return schema.format ? `${schema.type ?? 'value'} (${schema.format})` : schema.type ?? 'value';
}

function walkYaml(
  node: YAMLNode,
  path: readonly string[],
  document: TextDocument,
  fields: FieldLocation[],
  containers: ContainerLocation[],
): void {
  const offsets = nodeOffsets(node);
  if (isMap(node) || isSeq(node)) containers.push({ path, start: offsets[0], end: offsets[1] });
  if (isMap(node)) {
    for (const item of node.items) {
      if (!isPair(item)) continue;
      const pair = item;
      const key = nodeString(pair.key);
      if (key === undefined) continue;
      const keyOffsets = nodeOffsets(pair.key);
      const valueOffsets = nodeOffsets(pair.value);
      const nextPath = [...path, key];
      fields.push({
        path: nextPath,
        keyRange: offsetsToRange(document, keyOffsets[0], keyOffsets[1]),
        valueRange: offsetsToRange(document, valueOffsets[0], valueOffsets[1]),
        keyStart: keyOffsets[0],
        valueStart: valueOffsets[0],
        valueEnd: valueOffsets[1],
        indent: document.positionAt(keyOffsets[0]).character,
      });
      if (isMap(pair.value) || isSeq(pair.value)) walkYaml(pair.value, nextPath, document, fields, containers);
    }
  } else if (isSeq(node)) {
    node.items.forEach((item, index) => {
      if (item && (isMap(item) || isSeq(item))) walkYaml(item, [...path, String(index)], document, fields, containers);
    });
  }
}

function nodeString(node: unknown): string | undefined {
  if (!node || typeof node !== 'object' || !('value' in node)) return undefined;
  const value = (node as { value?: unknown }).value;
  return scalarString(value);
}

function nodeOffsets(node: unknown): [number, number] {
  if (!node || typeof node !== 'object' || !('range' in node)) return [0, 0];
  const range = (node as { range?: readonly number[] }).range;
  return [range?.[0] ?? 0, range?.[2] ?? range?.[1] ?? range?.[0] ?? 0];
}

function offsetsToRange(document: TextDocument, start: number, end: number): Range {
  return Range.create(document.positionAt(start), document.positionAt(Math.max(start, end)));
}

function recordAtPath(root: Readonly<Record<string, unknown>>, path: readonly string[]): Readonly<Record<string, unknown>> {
  let value: unknown = root;
  for (const segment of path) {
    if (Array.isArray(value)) value = value[Number(segment)];
    else if (isRecord(value)) value = value[segment];
    else return {};
  }
  return recordValue(value);
}

function recordValue(value: unknown): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : {};
}

function arrayValue(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown): string | undefined {
  return scalarString(value);
}

function scalarString(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return `${value}`;
  return undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (isRecord(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function templated(value: string): boolean {
  return value.includes('__helm_template__') || value.includes('{{');
}

function maskHelmTemplates(text: string): string {
  return text.split(/(?<=\n)/).map((line) => {
    if (/^\s*\{\{[-~]?\s*(?:if|else|end|with|range|define|template|include)\b/.test(line)) return line.replace(/[^\r\n]/g, ' ');
    return line.replace(/\{\{[\s\S]*?\}\}/g, (template) => {
      const marker = '__helm_template__';
      if (template.length < marker.length + 2) return 'x'.repeat(template.length);
      return `"${marker}${'x'.repeat(template.length - marker.length - 2)}"`;
    });
  }).join('');
}
