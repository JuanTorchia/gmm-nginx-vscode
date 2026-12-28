import { parseAllDocuments, stringify } from 'yaml';
import { GatewayResource } from '../gateway';
import { findIngressAnnotation } from './catalog';
import { INGRESS_ANNOTATION_PREFIX } from './scanner';

type YamlRecord = Readonly<Record<string, unknown>>;

export interface HttpRouteDraft {
  readonly yaml: string;
  /** What the Ingress configures and the route does not, also written as comments at the top of the YAML. */
  readonly untranslated: readonly string[];
}

interface HostRoute {
  readonly host: string | undefined;
  readonly rules: YamlRecord[];
  readonly untranslated: string[];
}

interface Backend {
  readonly ref?: YamlRecord;
  readonly problem?: string;
}

const ACCESS_CONTROL = /\/(?:auth-(?:secret|snippet|tls-secret|tls-match-cn|tls-verify-client|type|url)|(?:allowlist|denylist|whitelist)-source-range|enable-global-auth|satisfy)$/;

/** Drafts one HTTPRoute per host, because every hostname of an HTTPRoute shares all of its rules. */
export function createHttpRouteDrafts(text: string, services: readonly GatewayResource[]): HttpRouteDraft[] {
  const result: HttpRouteDraft[] = [];
  for (const document of parseAllDocuments(text)) {
    const ingress = document.toJS() as unknown;
    if (!isRecord(ingress) || ingress.kind !== 'Ingress' || typeof ingress.apiVersion !== 'string' || !/^(?:networking\.k8s\.io|extensions)\/v(?:1|1beta1)$/.test(ingress.apiVersion)) continue;
    result.push(...draftIngress(ingress, services));
  }
  return result;
}

function draftIngress(ingress: YamlRecord, services: readonly GatewayResource[]): HttpRouteDraft[] {
  const metadata = recordValue(ingress.metadata);
  const spec = recordValue(ingress.spec);
  const name = typeof metadata.name === 'string' ? metadata.name : 'migrated-ingress';
  const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : undefined;
  const routes = hostRoutes(spec, namespace ?? 'default', services).filter((route) => route.rules.length > 0);
  const annotations = annotationNotes(recordValue(metadata.annotations));

  return routes.map((route) => {
    const untranslated = [...annotations, ...tlsNotes(spec, recordValue(metadata.annotations), route.host), ...route.untranslated].map(singleLine);
    const yaml = stringify({
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'HTTPRoute',
      metadata: { name: routes.length === 1 ? `${name}-route` : `${name}-${hostSlug(route.host)}`, ...(namespace ? { namespace } : {}) },
      spec: { ...(route.host === undefined ? {} : { hostnames: [route.host] }), rules: route.rules },
    }, { lineWidth: 0 });
    const comments = untranslated.length === 0 ? '' : ['# NOT TRANSLATED, resolve before applying:', ...untranslated.map((note) => `# - ${note}`), ''].join('\n');
    return { yaml: comments + yaml, untranslated };
  });
}

function hostRoutes(spec: YamlRecord, namespace: string, services: readonly GatewayResource[]): HostRoute[] {
  const routes = new Map<string | undefined, HostRoute>();
  const routeFor = (host: string | undefined): HostRoute => {
    const route = routes.get(host) ?? { host, rules: [], untranslated: [] };
    routes.set(host, route);
    return route;
  };
  const addRule = (route: HostRoute, backendValue: unknown, label: string, matches?: YamlRecord): void => {
    const backend = translateBackend(recordValue(backendValue), namespace, services);
    if (backend.problem) route.untranslated.push(`${label}: ${backend.problem}`);
    route.rules.push({ ...(backend.ref ? { backendRefs: [backend.ref] } : {}), ...(matches ? { matches: [matches] } : {}) });
  };

  for (const rule of arrayValue(spec.rules).map(recordValue)) {
    const route = routeFor(typeof rule.host === 'string' && rule.host !== '' ? rule.host : undefined);
    for (const ingressPath of arrayValue(recordValue(rule.http).paths).map(recordValue)) {
      const value = typeof ingressPath.path === 'string' ? ingressPath.path : undefined;
      addRule(route, ingressPath.backend, `path ${value ?? '/'}`, value === undefined ? undefined : { path: { type: ingressPath.pathType === 'Exact' ? 'Exact' : 'PathPrefix', value } });
    }
  }
  if (spec.defaultBackend !== undefined) {
    // ingress-nginx sends it the unmatched paths of the hosts in the rules, and every host only when there are no rules.
    if (routes.size === 0) routeFor(undefined);
    for (const route of routes.values()) if (!route.rules.some(matchesEveryPath)) addRule(route, spec.defaultBackend, 'defaultBackend');
  }
  return [...routes.values()];
}

function matchesEveryPath(rule: YamlRecord): boolean {
  if (rule.matches === undefined) return true;
  return arrayValue(rule.matches).map((match) => recordValue(recordValue(match).path)).some((path) => path.type === 'PathPrefix' && path.value === '/');
}

/** Gateway API only accepts port numbers, so a named port is looked up in the Services of the workspace. */
function translateBackend(backend: YamlRecord, namespace: string, services: readonly GatewayResource[]): Backend {
  const service = recordValue(backend.service);
  if (typeof service.name !== 'string') return { problem: 'its backend is not a networking.k8s.io/v1 Service backend. Its rule has no backendRefs; add them.' };
  const port = recordValue(service.port);
  if (typeof port.number === 'number') return { ref: { name: service.name, port: port.number } };
  const ref = { name: service.name };
  if (typeof port.name !== 'string') return { ref, problem: `Service ${service.name} has no port in the Ingress. Set backendRefs.port.` };
  const numbers = new Set(services
    .filter((candidate) => candidate.kind === 'Service' && candidate.namespace === namespace && candidate.name === service.name)
    .flatMap((candidate) => arrayValue(recordValue(candidate.data.spec).ports).map(recordValue))
    .filter((candidate) => candidate.name === port.name && typeof candidate.port === 'number')
    .map((candidate) => candidate.port as number));
  if (numbers.size === 1) return { ref: { ...ref, port: [...numbers][0] } };
  const reason = numbers.size === 0 ? 'was not found in this workspace' : `has different numbers in this workspace (${[...numbers].join(', ')})`;
  return { ref, problem: `port ${JSON.stringify(port.name)} of Service ${namespace}/${service.name} ${reason}. Set backendRefs.port to its number; the API server rejects the route without it.` };
}

function annotationNotes(annotations: YamlRecord): string[] {
  const names = Object.keys(annotations).filter((name) => name.startsWith(INGRESS_ANNOTATION_PREFIX));
  const isAccessControl = (name: string): boolean => ACCESS_CONTROL.test(name);
  return [...names.filter(isAccessControl), ...names.filter((name) => !isAccessControl(name))].map((name) => {
    const equivalent = findIngressAnnotation(name)?.migration.gatewayApi.equivalent ?? 'Unknown ingress-nginx annotation.';
    return `${name}: ${isAccessControl(name) ? 'ACCESS CONTROL, this route does not enforce it. ' : ''}${equivalent}`;
  });
}

function tlsNotes(spec: YamlRecord, annotations: YamlRecord, host: string | undefined): string[] {
  const redirects = String(annotations[`${INGRESS_ANNOTATION_PREFIX}ssl-redirect`]) !== 'false';
  return arrayValue(spec.tls).map(recordValue).flatMap((tls) => {
    const hosts = arrayValue(tls.hosts);
    if (hosts.length > 0 && !hosts.some((candidate) => typeof candidate === 'string' && host !== undefined && coversHost(candidate, host))) return [];
    const certificate = typeof tls.secretName === 'string' ? `certificateRefs to Secret ${tls.secretName}` : 'its certificate';
    return [`TLS: an HTTPRoute cannot terminate it. Add an HTTPS listener with ${certificate} to the Gateway and select it in parentRefs.${redirects ? ' ingress-nginx also redirects HTTP to HTTPS here; add a RequestRedirect route to keep that.' : ''}`];
  });
}

function coversHost(pattern: string, host: string): boolean {
  return pattern === host || (pattern.startsWith('*.') && host.slice(host.indexOf('.')) === pattern.slice(1));
}

/** Keeps the dots of the host: replacing them would give a-b.com and a.b.com the same route name. */
function hostSlug(host: string | undefined): string {
  return host === undefined ? 'all-hosts' : host.replace(/^\*/, 'wildcard');
}

function singleLine(value: string): string {
  return value.replace(/\s+/g, ' ');
}

function isRecord(value: unknown): value is YamlRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordValue(value: unknown): YamlRecord {
  return isRecord(value) ? value : {};
}

function arrayValue(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
