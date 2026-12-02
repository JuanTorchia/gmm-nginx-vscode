import { isIPv4 } from 'net';
import { Directive } from '../parser/ast';

/** Directives whose first argument may name an `upstream` block. */
const PASS_DIRECTIVES = new Set(['proxy_pass', 'fastcgi_pass', 'uwsgi_pass', 'scgi_pass', 'grpc_pass', 'memcached_pass']);

/**
 * The upstream name a `*_pass` argument refers to, e.g. `backend` for
 * `proxy_pass http://backend/api;`. Undefined for variables and literal addresses.
 */
export function upstreamNameOf(directive: Directive): string | undefined {
  if (!PASS_DIRECTIVES.has(directive.name)) return undefined;
  const value = directive.args[0]?.value;
  if (!value || value.includes('$')) return undefined;
  const host = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0];
  if (!host || host.startsWith('unix:') || host.includes(':') || isIPv4(host) || host === 'localhost') {
    return undefined;
  }
  return host;
}

/** Names of the files referenced by `include`. */
export function includePatternOf(directive: Directive): string | undefined {
  return directive.name === 'include' && directive.args.length === 1 ? directive.args[0].value : undefined;
}
