import { parseDocument } from 'yaml';

const DYNAMIC_PATHS = [
  'http',
  'http.routers',
  'http.routers._name_',
  'http.routers._name_.rule',
  'http.routers._name_.entrypoints',
  'http.routers._name_.middlewares',
  'http.routers._name_.service',
  'http.routers._name_.priority',
  'http.routers._name_.tls',
  'http.services',
  'http.services._name_',
  'http.services._name_.loadbalancer',
  'http.services._name_.loadbalancer.servers',
  'http.services._name_.loadbalancer.servers._index_',
  'http.services._name_.loadbalancer.servers._index_.url',
  'http.services._name_.loadbalancer.healthcheck',
  'http.services._name_.loadbalancer.healthcheck.path',
  'http.services._name_.loadbalancer.healthcheck.interval',
  'http.services._name_.loadbalancer.healthcheck.timeout',
  'http.middlewares',
  'http.middlewares._name_',
  ...[
    'basicauth',
    'buffering',
    'compress',
    'headers',
    'ipallowlist',
    'ratelimit',
    'redirectregex',
    'redirectscheme',
    'replacepathregex',
    'stripprefix',
  ].flatMap((name) => [`http.middlewares._name_.${name}`, `http.middlewares._name_.${name}.**`]),
  'tls',
  'tls.certificates',
  'tls.certificates._index_',
  'tls.certificates._index_.certfile',
  'tls.certificates._index_.keyfile',
] as const;

interface DynamicConfig {
  readonly http?: {
    readonly routers?: Record<string, { readonly rule?: unknown; readonly service?: unknown; readonly middlewares?: unknown }>;
    readonly services?: Record<string, unknown>;
    readonly middlewares?: Record<string, object | null>;
  };
}

/**
 * Validates generated YAML with the same path-pattern and reference rules as
 * gmm-traefik-vscode's dynamic-file analyzer/catalog. Kept deliberately small:
 * it accepts only the subset emitted by this converter.
 */
export function validateTraefikDynamicConfig(text: string): string[] {
  const document = parseDocument(text, { uniqueKeys: true });
  const problems = document.errors.map((error) => error.message);
  if (problems.length > 0) return problems;
  const value = document.toJS({ maxAliasCount: 0 }) as DynamicConfig | null;
  if (!value || typeof value !== 'object') return ['The Traefik document must be a YAML mapping.'];
  for (const path of collectPaths(value)) {
    if (!DYNAMIC_PATHS.some((pattern) => matches(pattern.split('.'), path))) problems.push(`Unknown Traefik dynamic key “${path.join('.')}”.`);
  }
  const routers = value.http?.routers ?? {};
  const services = value.http?.services ?? {};
  const middlewares = value.http?.middlewares ?? {};
  for (const [name, middleware] of Object.entries(middlewares)) {
    if (Object.keys(middleware ?? {}).length !== 1) problems.push(`Middleware “${name}” must have exactly one type.`);
  }
  for (const [name, router] of Object.entries(routers)) {
    if (typeof router.rule !== 'string' || !balancedRule(router.rule)) problems.push(`Router “${name}” has an invalid rule.`);
    if (typeof router.service !== 'string') problems.push(`Router “${name}” has no service.`);
    else if (!router.service.includes('@') && !(router.service in services)) problems.push(`Router “${name}” references undefined service “${router.service}”.`);
    if (Array.isArray(router.middlewares)) {
      for (const middleware of router.middlewares) {
        if (typeof middleware !== 'string' || (!middleware.includes('@') && !(middleware in middlewares))) {
          problems.push(`Router “${name}” references undefined middleware “${String(middleware)}”.`);
        }
      }
    }
  }
  return problems;
}

function collectPaths(value: unknown, prefix: string[] = []): string[][] {
  if (Array.isArray(value)) return value.flatMap((child, index) => collectPaths(child, [...prefix, String(index)]));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = [...prefix, key.toLowerCase()];
    return [path, ...collectPaths(child, path)];
  });
}

function matches(pattern: readonly string[], actual: readonly string[]): boolean {
  const glob = pattern.indexOf('**');
  if (glob >= 0) return actual.length >= glob && prefixMatches(pattern.slice(0, glob), actual.slice(0, glob));
  return pattern.length === actual.length && prefixMatches(pattern, actual);
}

function prefixMatches(pattern: readonly string[], actual: readonly string[]): boolean {
  return actual.every((part, index) => pattern[index] === part || pattern[index] === '_name_' || (pattern[index] === '_index_' && /^\d+$/.test(part)));
}

function balancedRule(rule: string): boolean {
  let depth = 0;
  let quote: '`' | '"' | undefined;
  for (const character of rule) {
    if ((character === '`' || character === '"') && quote === character) quote = undefined;
    else if ((character === '`' || character === '"') && !quote) quote = character;
    else if (!quote && character === '(') depth += 1;
    else if (!quote && character === ')') depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0 && !quote;
}
