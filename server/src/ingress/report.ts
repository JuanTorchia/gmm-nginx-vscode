import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { parseAllDocuments, stringify } from 'yaml';
import { GatewayDocument, scanGatewayDocument, validateGatewayDocument } from '../gateway';
import { findIngressAnnotation, MigrationTarget } from './catalog';
import { IngressResource, scanIngressYaml } from './scanner';

const MAX_FILES = 5_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SKIP_DIRECTORIES = new Set(['.git', '.hg', '.svn', 'node_modules', 'vendor', 'dist', 'build', 'coverage']);

interface FoundIngress {
  readonly file: string;
  readonly resource: IngressResource;
}

/** Builds a workspace-wide Markdown inventory without invoking kubectl or reading outside workspace roots. */
export function createIngressMigrationReport(workspaceRoots: readonly string[], openDocuments: readonly TextDocument[] = []): string {
  const open = new Map(
    openDocuments
      .filter((doc) => doc.uri.startsWith('file:'))
      .map((doc) => [decodeFileUri(doc.uri), doc.getText()] as const)
      .filter(([file]) => isWithinRoots(file, workspaceRoots))
  );
  const files = collectYamlFiles(workspaceRoots);
  for (const file of open.keys()) if (!files.includes(file)) files.push(file);
  const found: FoundIngress[] = [];
  const gatewayWorkspace: GatewayDocument[] = [];
  const httpRouteDrafts: { file: string; yaml: string; validation: readonly string[] }[] = [];
  for (const file of files.slice(0, MAX_FILES)) {
    const text = open.get(file) ?? readSmallFile(file);
    if (text === undefined) continue;
    const document = scanIngressYaml(text, pathToFileURL(file).toString());
    for (const resource of document.ingresses) found.push({ file, resource });
    const yamlDocument = TextDocument.create(pathToFileURL(file).toString(), 'yaml', 0, text);
    const gateway = scanGatewayDocument(yamlDocument);
    if (gateway.resources.length > 0) gatewayWorkspace.push(gateway);
    for (const draft of createHttpRouteDrafts(text)) httpRouteDrafts.push({ file, yaml: draft, validation: [] });
  }
  const draftDocuments = httpRouteDrafts.map((draft, index) => scanGatewayDocument(TextDocument.create(`file:///generated/httproute-${index}.yaml`, 'yaml', 0, draft.yaml)));
  const validationWorkspace = [...gatewayWorkspace, ...draftDocuments];
  for (const [index, draft] of httpRouteDrafts.entries()) {
    const diagnostics = validateGatewayDocument(draftDocuments[index], validationWorkspace);
    httpRouteDrafts[index] = { ...draft, validation: diagnostics.map((item) => `${String(item.code)}: ${typeof item.message === 'string' ? item.message : item.message.value}`) };
  }

  const relative = (file: string): string => {
    for (const root of workspaceRoots) {
      const candidate = path.relative(root, file);
      if (candidate && !candidate.startsWith('..') && !path.isAbsolute(candidate)) return candidate.replace(/\\/g, '/');
    }
    return path.basename(file);
  };
  const counts = new Map<string, number>();
  for (const item of found) for (const annotation of item.resource.annotations) counts.set(annotation.name, (counts.get(annotation.name) ?? 0) + 1);
  const risky = found.flatMap((item) => item.resource.annotations
    .filter((annotation) => /\/(?:configuration|server|auth|stream)-snippet$/.test(annotation.name))
    .map((annotation) => ({ ...item, annotation: annotation.name, line: annotation.line + 1 })));
  const manifestFiles = [...new Set(found.filter((item) => item.resource.kind === 'Ingress').map((item) => relative(item.file)))];

  const lines = [
    '# ingress-nginx migration report',
    '',
    '> ingress-nginx was retired in March 2026 and no longer receives security fixes. Treat generated migrations as drafts and test them before cutover.',
    '',
    `- Ingress resources: **${found.length}**`,
    `- Files scanned: **${files.length}**${files.length >= MAX_FILES ? ` (limited to ${MAX_FILES})` : ''}`,
    `- Distinct ingress-nginx annotations: **${counts.size}**`,
    `- Risky snippet annotations: **${risky.length}**`,
    '',
    '## Annotation inventory',
    '',
    '| Annotation | Uses | Gateway API | Traefik | F5 NGINX Ingress | HAProxy Kubernetes Ingress |',
    '|---|---:|---|---|---|---|',
  ];
  if (counts.size === 0) lines.push('| _None found_ | 0 | — | — | — | — |');
  for (const [name, count] of [...counts].sort(([left], [right]) => left.localeCompare(right))) {
    const definition = findIngressAnnotation(name);
    lines.push(`| \`${escapeCell(name)}\` | ${count} | ${formatTarget(definition?.migration.gatewayApi)} | ${formatTarget(definition?.migration.traefik)} | ${formatTarget(definition?.migration.f5)} | ${formatTarget(definition?.migration.haproxy)} |`);
  }

  lines.push('', '## Resources', '', '| Resource | File | Annotations | Suggested starting target |', '|---|---|---:|---|');
  if (found.length === 0) lines.push('| _No ingress-nginx resources found_ | — | 0 | — |');
  for (const item of found) {
    const identity = item.resource.kind === 'Ingress' ? `${item.resource.namespace}/${item.resource.name}` : item.resource.name;
    lines.push(`| ${escapeCell(identity)} | \`${escapeCell(relative(item.file))}\` | ${item.resource.annotations.length} | ${suggestTarget(item.resource)} |`);
  }

  lines.push('', '## Risky snippets', '');
  if (risky.length === 0) lines.push('No `configuration-snippet`, `server-snippet`, `auth-snippet`, or `stream-snippet` annotations were found.');
  else {
    lines.push('These annotations inject arbitrary NGINX configuration, have no portable equivalent, and were involved in CVE-2021-25742. Redesign their intent instead of copying the snippet.', '');
    for (const item of risky) lines.push(`- \`${relative(item.file)}:${item.line}\` — \`${item.annotation}\``);
  }

  lines.push('', '## Optional ingress2gateway command', '');
  if (manifestFiles.length === 0) lines.push('No parseable Ingress manifest files were found.');
  else lines.push('```sh', `ingress2gateway print --input-file ${manifestFiles.map(shellQuote).join(',')} --providers=ingress-nginx > gwapi.yaml`, '```', '', 'Review every warning and diff the generated routing behavior. Ingress2Gateway performs best-effort translations for some annotations.');

  lines.push('', '## Generated HTTPRoute drafts', '');
  if (httpRouteDrafts.length === 0) lines.push('No HTTPRoute draft could be generated from the discovered Ingress resources.');
  for (const draft of httpRouteDrafts) {
    lines.push(`### \`${escapeCell(relative(draft.file))}\``, '', '```yaml', draft.yaml.trimEnd(), '```', '');
    if (draft.validation.length === 0) lines.push('Gateway API semantic validation: **passed** against resources found in this workspace.', '');
    else {
      lines.push('Gateway API semantic validation notices (review before applying):', '');
      for (const issue of draft.validation) lines.push(`- ${issue}`);
      lines.push('');
    }
  }

  lines.push(
    '',
    '## Cutover checklist',
    '',
    '1. Run the candidate controller alongside ingress-nginx on a separate address.',
    '2. Verify host/path matching, redirects, timeouts, request bodies, authentication, headers, source-IP handling, and TLS to both clients and backends.',
    '3. Replace snippets with typed routes, filters, middleware, or policies and add regression tests for their intent.',
    '4. Shift traffic gradually, keep a tested rollback path, and remove ingress-nginx only after telemetry is clean.',
    '',
    '## Post idea for juanchi.dev',
    '',
    '**Title:** “Your ingress-nginx annotations are the migration plan”',
    '',
    'Show how the report turns annotation sprawl into an inventory: first count portable features, then isolate risky snippets and approximate conversions, finally run `ingress2gateway` as a reviewed draft. Include one before/after manifest and a compact cutover checklist.',
    ''
  );
  return lines.join('\n');
}

function createHttpRouteDrafts(text: string): string[] {
  const result: string[] = [];
  for (const document of parseAllDocuments(text)) {
    const ingress = document.toJS() as unknown;
    if (!isRecord(ingress) || ingress.kind !== 'Ingress' || typeof ingress.apiVersion !== 'string' || !/^(?:networking\.k8s\.io|extensions)\/v(?:1|1beta1)$/.test(ingress.apiVersion)) continue;
    const metadata = recordValue(ingress.metadata);
    const spec = recordValue(ingress.spec);
    const rules = arrayValue(spec.rules).map(recordValue);
    const httpRules: unknown[] = [];
    for (const rule of rules) {
      for (const pathValue of arrayValue(recordValue(rule.http).paths)) {
        const ingressPath = recordValue(pathValue);
        const service = recordValue(recordValue(ingressPath.backend).service);
        const serviceName = typeof service.name === 'string' ? service.name : undefined;
        if (!serviceName) continue;
        const port = recordValue(service.port);
        const backendRef: Record<string, unknown> = { name: serviceName };
        if (typeof port.number === 'number') backendRef.port = port.number;
        const routeRule: Record<string, unknown> = { backendRefs: [backendRef] };
        if (typeof ingressPath.path === 'string') {
          routeRule.matches = [{ path: { type: ingressPath.pathType === 'Exact' ? 'Exact' : 'PathPrefix', value: ingressPath.path } }];
        }
        httpRules.push(routeRule);
      }
    }
    if (httpRules.length === 0) continue;
    const name = typeof metadata.name === 'string' ? metadata.name : 'migrated-ingress';
    const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : undefined;
    const route: Record<string, unknown> = {
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'HTTPRoute',
      metadata: { name: `${name}-route`, ...(namespace ? { namespace } : {}) },
      spec: {
        ...(rules.map((rule) => rule.host).filter((host): host is string => typeof host === 'string').length > 0
          ? { hostnames: rules.map((rule) => rule.host).filter((host): host is string => typeof host === 'string') }
          : {}),
        rules: httpRules,
      },
    };
    result.push(stringify(route, { lineWidth: 0 }));
  }
  return result;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordValue(value: unknown): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : {};
}

function arrayValue(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function suggestTarget(resource: IngressResource): string {
  const scores = { 'Gateway API': 0, Traefik: 0, 'F5 NGINX Ingress': 0, 'HAProxy Kubernetes Ingress': 0 };
  for (const use of resource.annotations) {
    const migration = findIngressAnnotation(use.name)?.migration;
    scores['Gateway API'] += score(migration?.gatewayApi);
    scores.Traefik += score(migration?.traefik);
    scores['F5 NGINX Ingress'] += score(migration?.f5);
    scores['HAProxy Kubernetes Ingress'] += score(migration?.haproxy);
  }
  return Object.entries(scores).sort((left, right) => right[1] - left[1])[0][0];
}

function score(target: MigrationTarget | undefined): number {
  return target?.portability === 'exact' ? 2 : target?.portability === 'approximate' ? 1 : 0;
}

function formatTarget(target: MigrationTarget | undefined): string {
  if (!target) return 'unknown';
  const label = target.portability === 'approximate' ? 'approximate, verify' : target.portability;
  return `<abbr title="${escapeAttribute(target.equivalent)}">${label}</abbr>`;
}

function collectYamlFiles(roots: readonly string[]): string[] {
  const result: string[] = [];
  const pending = [...roots];
  /* eslint-disable security/detect-non-literal-fs-filename -- traversal is rooted in LSP workspace folders and never follows directory symlinks */
  while (pending.length > 0 && result.length < MAX_FILES) {
    const directory = pending.pop();
    if (!directory) break;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.helm') continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory() && !SKIP_DIRECTORIES.has(entry.name)) pending.push(absolute);
      else if (entry.isFile() && /(?:\.ya?ml|\.ya?ml\.tpl|\.tpl)$/i.test(entry.name)) result.push(absolute);
      if (result.length >= MAX_FILES) break;
    }
  }
  /* eslint-enable security/detect-non-literal-fs-filename */
  return result;
}

function readSmallFile(file: string): string | undefined {
  let descriptor: number | undefined;
  /* eslint-disable security/detect-non-literal-fs-filename -- file was discovered beneath a workspace root */
  try {
    descriptor = fs.openSync(file, 'r');
    if (fs.fstatSync(descriptor).size > MAX_FILE_BYTES) return undefined;
    return fs.readFileSync(descriptor, 'utf8');
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  /* eslint-enable security/detect-non-literal-fs-filename */
}

function decodeFileUri(uri: string): string {
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
}

function isWithinRoots(file: string, roots: readonly string[]): boolean {
  return roots.some((root) => {
    const relative = path.relative(path.resolve(root), path.resolve(file));
    return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
  });
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function escapeCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/`/g, '\\`');
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

