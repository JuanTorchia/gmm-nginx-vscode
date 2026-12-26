import { Range } from 'vscode-languageserver-types';
import { isIPv4 } from 'net';
import { Directive, Token } from '../parser/ast';

/** Directives whose first argument may name an `upstream` block. */
export const PASS_DIRECTIVES: ReadonlySet<string> = new Set(['proxy_pass', 'fastcgi_pass', 'uwsgi_pass', 'scgi_pass', 'grpc_pass', 'memcached_pass']);

/** Directives that create a variable, and the index of the argument that names it (-1: the last one). */
const VARIABLE_DEFINITIONS: Readonly<Record<string, number>> = {
  set: 0,
  map: 1,
  geo: -1,
  split_clients: 1,
  js_set: 0,
  perl_set: 0,
  set_by_lua: 0,
  set_by_lua_block: 0,
  set_by_lua_file: 0,
};

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
/** Variables that always start with `/`, so `http://app$request_uri` still names the host `app`. */
const HOST = /^.*?(?=\/|\$\{?(?:request_uri|uri|document_uri)\b|$)/s;

/** The part of an address that may name an upstream, which can still hold variables. */
export interface PassHost {
  readonly text: string;
  /** Offset of `text` in the source of the token. */
  readonly offset: number;
}

/** The host of `http://backend/api`, `backend` or `http://$name$request_uri`. */
export function passHostOf(token: Token): PassHost {
  const quote = token.quoted ? 1 : 0;
  const source = token.text.slice(quote, token.text.length - quote);
  // The value of a Jinja `{{ name }}` is a `${name}` placeholder of the same length.
  const address = token.value.length === source.length ? token.value : source;
  const scheme = SCHEME.exec(address)?.[0].length ?? 0;
  return { text: HOST.exec(address.slice(scheme))![0], offset: quote + scheme };
}

/** False for variables, literal addresses and hosts with a port. */
export function isUpstreamName(host: string): boolean {
  return host !== '' && !/[$:]/.test(host) && !isIPv4(host) && host !== 'localhost';
}

/**
 * The upstream name a `*_pass` argument refers to, e.g. `backend` for
 * `proxy_pass http://backend/api;`. Undefined for variables and literal addresses.
 */
export function upstreamNameOf(directive: Directive): string | undefined {
  if (!PASS_DIRECTIVES.has(directive.name) || !directive.args[0]) return undefined;
  const host = passHostOf(directive.args[0]).text;
  return isUpstreamName(host) ? host : undefined;
}

/** Names of the files referenced by `include`. */
export function includePatternOf(directive: Directive): string | undefined {
  return directive.name === 'include' && directive.args.length === 1 ? directive.args[0].value : undefined;
}

/** The argument that names the variable a `set`, `map`, `geo`, … creates. */
export function variableDefinitionToken(directive: Directive): Token | undefined {
  const index = VARIABLE_DEFINITIONS[directive.name];
  if (index === undefined) return undefined;
  const token = index === -1 ? directive.args[directive.args.length - 1] : directive.args[index];
  // `geo $remote_addr $geo {…}` or `geo $geo {…}`: the last argument names the variable.
  return token && /^\$[A-Za-z0-9_]+$/.test(token.value) ? token : undefined;
}

/** Range of `length` characters inside a token, or undefined for tokens that span lines. */
export function tokenRange(token: Token, offset: number, length: number): Range | undefined {
  const { start, end } = token.range;
  if (start.line !== end.line) return undefined;
  const character = start.character + offset;
  return { start: { line: start.line, character }, end: { line: start.line, character: character + length } };
}
