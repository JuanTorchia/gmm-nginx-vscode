import { Position } from 'vscode-languageserver-types';
import { Directive, NginxDocument } from '../parser/ast';
import { directiveAt, walkDirectives } from '../parser/parser';
import { AccessContext, accessDenials, basicAuth, Denial, errorStatus, escapeRegex, isPredicateLocation, locationTest, parseCondition, returnDenials } from './access';
import { and, bound, caddyExpression, Expr, FALSE, forTarget, isExact, not, or, traefikRule, TRUE, withPath } from './expression';
import { isRe2Compatible } from './re2';

// These LSP command IDs intentionally differ from the VS Code UI command IDs.
// vscode-languageclient registers advertised execute commands automatically.
export const CONVERT_TO_CADDY = 'nginx.convertServerToCaddy';
export const CONVERT_TO_TRAEFIK = 'nginx.convertServerToTraefik';

export interface ConversionRequest {
  readonly uri: string;
  readonly position?: Position;
}

export interface ConversionResult {
  readonly content: string;
  readonly language: 'caddyfile' | 'yaml';
  readonly title: string;
  readonly serverCount: number;
}

interface ConversionContext {
  readonly text: string;
  readonly document: NginxDocument;
  readonly mapped: Set<Directive>;
  readonly todos: string[];
  readonly upstreams: ReadonlyMap<string, Directive>;
  readonly rateZones: ReadonlyMap<string, RateZone>;
}

interface RateZone {
  readonly directive: Directive;
  readonly average: number;
  readonly period: string;
}

interface Backend {
  /** Empty when the target cannot reach any server of the backend. */
  readonly targets: string[];
  readonly caddyOptions: string[];
  readonly health?: { path?: string; interval?: string; timeout?: string };
}

/** What Caddy answers where nothing was converted; without a handler it would send an empty 200. */
const NOT_CONVERTED = 501;
/** Directives of `http` that do not change what a server answers. */
const OPERATIONAL = /^(?:access_log|error_log|log_format|log_not_found|open_log_file_cache|sendfile|tcp_nopush|tcp_nodelay|default_type|keepalive_\w+|\w+_hash_\w*size|\w+_zone|\w+_cache_path)$/;

const RE2_REASON = 'regex uses lookaround, backreferences or other syntax RE2 does not support';

type YamlValue = string | number | boolean | null | YamlValue[] | { readonly [key: string]: YamlValue };

/** Convert the server under the cursor, or every server in the file when the cursor is outside one. */
export function convertNginx(
  text: string,
  document: NginxDocument,
  command: typeof CONVERT_TO_CADDY | typeof CONVERT_TO_TRAEFIK,
  position?: Position
): ConversionResult {
  const servers = selectedServers(document, position);
  if (servers.length === 0) throw new Error('No nginx server block was found in this file.');
  const context: ConversionContext = {
    text,
    document,
    mapped: new Set(),
    todos: [],
    upstreams: collectNamedBlocks(document, 'upstream'),
    rateZones: collectRateZones(document),
  };
  if (command === CONVERT_TO_CADDY) {
    const content = servers.map((server, index) => caddyServer(server, context, index)).join('\n\n');
    return { content: `${content}\n`, language: 'caddyfile', title: 'Converted Caddyfile', serverCount: servers.length };
  }
  const content = traefikServers(servers, context);
  return { content, language: 'yaml', title: 'Converted Traefik dynamic config', serverCount: servers.length };
}

function selectedServers(document: NginxDocument, position?: Position): Directive[] {
  const all = [...walkDirectives(document.directives)].filter((directive) => directive.name === 'server' && directive.block);
  if (!position) return all;
  let current = directiveAt(document.directives, position.line, position.character);
  while (current && current.name !== 'server') current = current.parent;
  return current?.block ? [current] : all;
}

function collectNamedBlocks(document: NginxDocument, name: string): ReadonlyMap<string, Directive> {
  const result = new Map<string, Directive>();
  for (const directive of walkDirectives(document.directives)) {
    if (directive.name === name && directive.block && directive.args[0]) result.set(directive.args[0].value, directive);
  }
  return result;
}

function collectRateZones(document: NginxDocument): ReadonlyMap<string, RateZone> {
  const result = new Map<string, RateZone>();
  for (const directive of walkDirectives(document.directives)) {
    if (directive.name !== 'limit_req_zone') continue;
    const zone = directive.args.map((arg) => arg.value).find((arg) => arg.startsWith('zone='))?.slice(5).split(':')[0];
    const rawRate = directive.args.map((arg) => arg.value).find((arg) => arg.startsWith('rate='))?.slice(5);
    const match = rawRate && /^(\d+)r\/(s|m)$/.exec(rawRate);
    if (zone && match) result.set(zone, { directive, average: Number(match[1]), period: match[2] === 'm' ? '1m' : '1s' });
  }
  return result;
}

function caddyServer(server: Directive, context: ConversionContext, index: number): string {
  context.mapped.add(server);
  const todoStart = context.todos.length;
  const children = server.block!.children;
  const allNames = directiveValues(children, 'server_name').filter((name) => name !== '_');
  const names = allNames.filter((name) => !name.includes('$'));
  if (names.length !== allNames.length) {
    const directive = children.find((child) => child.name === 'server_name');
    if (directive) todo(context, directive, 'environment-dependent server name not resolved');
  }
  markAll(children, 'server_name', context);
  const listens = children.filter((directive) => directive.name === 'listen');
  listens.forEach((directive) => {
    context.mapped.add(directive);
    const unsupported = directive.args.map((arg) => arg.value).filter((arg, argIndex) => argIndex > 0 && !['ssl', 'http2'].includes(arg));
    if (unsupported.length > 0) todo(context, directive, `listen options not represented: ${unsupported.join(', ')}`);
    if (!listenPort(directive.args[0]?.value)) todo(context, directive, 'listen address or variable not resolved');
  });
  const listen = listenInfo(listens);
  const tls = tlsInfo(children, context);
  const addresses = caddyAddresses(names, listen, tls.enabled);
  const matchers: string[] = [];
  const body: string[] = [];

  const locations = children.filter((directive) => directive.name === 'location' && directive.block);
  const access = readAccess(server, locations, context, 'caddy');
  if (access) {
    emitCaddyScope(caddyServerScope(server, context).filter((directive) => !['if', 'return', 'rewrite'].includes(directive.name)), context, body, '  ', matchers, `s${index + 1}`);
    emitCaddyRoute(server, locations, access, context, body, matchers, `s${index + 1}`);
  } else {
    emitCaddyLocations(server, locations, context, body, matchers, `s${index + 1}`);
  }
  if (tls.cert && tls.key) {
    body.unshift(`  tls ${quoteCaddy(tls.cert)} ${quoteCaddy(tls.key)}`);
  } else if (tls.cert || tls.key) {
    const directive = children.find((child) => child.name === (tls.cert ? 'ssl_certificate' : 'ssl_certificate_key'))!;
    todo(context, directive, 'Caddy needs both certificate and key paths');
  }

  addUnmappedTodos(server, context);
  const localTodos = context.todos.slice(todoStart);
  if (localTodos.length > 0) {
    body.push('', '  # TODO: review nginx directives without an exact Caddy core equivalent.');
    body.push(...localTodos.map((line) => `  # TODO ${line}`));
  }
  const inside = [...matchers, ...body].filter((line, lineIndex, lines) => !(line === '' && lines[lineIndex - 1] === ''));
  return `${addresses.join(', ')} {\n${inside.join('\n')}\n}`;
}

function emitCaddyLocations(server: Directive, locations: readonly Directive[], context: ConversionContext, body: string[], matchers: string[], id: string): void {
  const answered = emitCaddyScope(caddyServerScope(server, context), context, body, '  ', matchers, id);
  // Caddy sorts `handle` by path length and puts regex matchers last; `route` keeps nginx's order instead.
  const ordered = locations.length > 1 && locations.some(isRegexLocation);
  const pad = ordered ? '    ' : '  ';
  if (ordered) body.push('  route {');
  for (const location of ordered ? inMatchOrder(locations) : locations) {
    const locationIndex = locations.indexOf(location) + 1;
    context.mapped.add(location);
    if (location.args[0]?.value.startsWith('@')) {
      todo(context, location, 'named locations have no direct Caddy route equivalent');
      continue;
    }
    if (!hasRe2Pattern(location)) {
      todo(context, location, RE2_REASON);
      continue;
    }
    const matcher = caddyLocationMatcher(location, `${id}l${locationIndex}`, context);
    if (matcher.definition) matchers.push(`  ${matcher.definition}`);
    body.push(`${pad}${strippedPrefix(location, context) ? 'handle_path' : 'handle'} ${matcher.reference} {`);
    if (!emitCaddyScope(caddyLocationScope(location, context), context, body, `${pad}  `, matchers, `${id}l${locationIndex}`)) {
      emitCaddyNotConverted(location, context, body, `${pad}  `);
    }
    body.push(`${pad}}`);
  }
  if (!answered && !takesEveryPath(locations)) {
    if (locations.length > 0) body.push(`${pad}handle {`);
    emitCaddyRest(server, context, body, locations.length > 0 ? `${pad}  ` : pad);
    if (locations.length > 0) body.push(`${pad}}`);
  }
  if (ordered) body.push('  }');
}

/** The directives of `http`, or of the file around a lone server, that the server inherits. */
function inheritedByServer(server: Directive, context: ConversionContext): Directive[] {
  const own = new Set(server.block!.children.map((directive) => directive.name));
  return (server.parent?.block?.children ?? context.document.directives).filter((directive) =>
    !directive.block && !own.has(directive.name) && !OPERATIONAL.test(directive.name)
    && !(directive.name === 'include' && /(?:^|\/)mime\.types$/.test(directive.args[0]?.value ?? '')));
}

/** The directives with this name in force in a scope: nginx inherits them only when the scope has none of its own. */
function inForce(scope: Directive, name: string, context: ConversionContext): readonly Directive[] {
  for (let level: Directive | undefined = scope; level; level = level.parent) {
    const own = level.block?.children.filter((directive) => directive.name === name) ?? [];
    if (own.length > 0) return own;
  }
  return context.document.directives.filter((directive) => directive.name === name);
}

/** Whether a location replaces the response headers of the server, so Caddy cannot set those for the whole site. */
function replacesHeaders(server: Directive): boolean {
  const children = server.block!.children;
  return !children.some((directive) => directive.name === 'return')
    && children.some((location) => location.name === 'location' && location.block?.children.some((directive) => directive.name === 'add_header'));
}

function caddyServerScope(server: Directive, context: ConversionContext): Directive[] {
  return [...inheritedByServer(server, context), ...server.block!.children]
    .filter((directive) => directive.name !== 'location' && !(directive.name === 'add_header' && replacesHeaders(server)));
}

function caddyLocationScope(location: Directive, context: ConversionContext): readonly Directive[] {
  const children = location.block!.children;
  return location.parent && replacesHeaders(location.parent)
    ? [...inForce(location, 'add_header', context), ...children.filter((directive) => directive.name !== 'add_header')]
    : children;
}

function takesEveryPath(locations: Iterable<Directive>): boolean {
  return [...locations].some((location) => locationTest(location, 'caddy') === TRUE);
}

function emitCaddyNotConverted(location: Directive, context: ConversionContext, output: string[], indent: string): void {
  todo(context, location, `nothing converted answers this location; it responds ${NOT_CONVERTED}`);
  output.push(`${indent}respond ${NOT_CONVERTED}`);
}

/** Answer the paths outside the locations, where nginx looks for a static file. */
function emitCaddyRest(server: Directive, context: ConversionContext, output: string[], indent: string): void {
  if (replacesHeaders(server)) emitCaddyScope(inForce(server, 'add_header', context), context, output, indent, [], '');
  const scope = caddyServerScope(server, context);
  const source = ['return', 'try_files', 'root', 'include'].map((name) => scope.find((directive) => directive.name === name)).find(Boolean);
  if (source) {
    if (!context.mapped.has(source)) todo(context, source, `not mapped; paths without a converted location respond ${NOT_CONVERTED}`);
    context.mapped.add(source);
  }
  output.push(`${indent}respond ${source ? NOT_CONVERTED : 404}`);
}

/** What a server rejects, when it rejects anything the plain conversion of its locations would not. */
interface ServerAccess {
  readonly server: readonly Denial[];
  /** Requests rejected in each location, with the locations in nginx's match order. */
  readonly locations: ReadonlyMap<Directive, readonly Denial[]>;
  /** Requests that no location takes. */
  readonly rest: readonly Denial[];
}

function accessContext(context: ConversionContext, target: 'caddy' | 'traefik'): AccessContext {
  return {
    target,
    addressReplaced: [...walkDirectives(context.document.directives)].some((directive) => ['set_real_ip_from', 'real_ip_header'].includes(directive.name)),
    map: (directive) => context.mapped.add(directive),
    todo: (directive, reason) => {
      context.mapped.add(directive);
      todo(context, directive, reason);
    },
  };
}

/** An `if` of the server that only redirects, such as the one Certbot adds, when the target can test its condition. */
function conditionalRedirect(directive: Directive, context: ConversionContext, target: 'caddy' | 'traefik'): { readonly when: Expr; readonly redirect: Directive } | undefined {
  const [redirect, ...others] = directive.block?.children ?? [];
  if (directive.name !== 'if' || directive.parent?.name !== 'server' || redirect?.name !== 'return' || others.length > 0 || !redirectStatus(redirect)) return undefined;
  const when = parseCondition(directive, accessContext(context, target));
  return isExact(when) ? { when, redirect } : undefined;
}

function redirectStatus(directive: Directive): number | undefined {
  const status = Number(directive.args[0]?.value);
  return [301, 302, 303, 307, 308].includes(status) && directive.args[1] ? status : undefined;
}

function readAccess(server: Directive, locations: readonly Directive[], context: ConversionContext, target: 'caddy' | 'traefik'): ServerAccess | undefined {
  const access = accessContext(context, target);
  const own = returnDenials(server, access);
  const served = locations.filter((location) => !location.args[0]?.value.startsWith('@'));
  const byLocation = new Map(inMatchOrder(served).map((location) => [location, [...returnDenials(location, access), ...accessDenials(location, access)]] as const));
  const returns = server.block!.children.some((directive) => directive.name === 'return');
  const rest = returns ? [] : accessDenials(withoutLocations(server), access);
  const conditional = own.length > 0 && server.block!.children.some(hasErrorReturn);
  const restricted = rest.length > 0 || conditional || (returns && locations.length > 0) || [...byLocation.values()].some((denials) => denials.length > 0);
  return restricted ? { server: own, locations: byLocation, rest } : undefined;
}

function withoutLocations(server: Directive): Directive {
  return { ...server, block: { ...server.block!, children: server.block!.children.filter((directive) => directive.name !== 'location') } };
}

/** The requests nginx sends to a location once the locations tried before it are out of the way. */
function matchTest(location: Directive, locations: Iterable<Directive>, target: 'caddy' | 'traefik'): Expr {
  const test = locationTest(location, target);
  if (location.args[0]?.value !== '^~') return test;
  // A longer plain prefix wins over `^~`.
  const prefix = location.args[1]?.value ?? '/';
  const longer = [...locations].filter((other) => {
    const path = other.args[0]?.value ?? '';
    return other.args.length === 1 && path.length > prefix.length && path.startsWith(prefix);
  });
  return and(test, ...longer.map((other) => not(locationTest(other, target))));
}

/** The rejected requests of the whole server, for a path that changed after a location was picked. */
function relocationDenial(access: ServerAccess, target: 'caddy' | 'traefik'): Expr {
  const denied = (denials: readonly Denial[]): Expr => or(...denials.map((denial) => denial.when));
  let result = denied(access.rest);
  for (const [location, denials] of [...access.locations].reverse()) {
    const matches = matchTest(location, access.locations.keys(), target);
    result = or(and(matches, denied(denials)), and(not(matches), result));
  }
  return bound(result, 'upper');
}

/**
 * Convert a server that rejects requests. `route` keeps nginx's order, where Caddy would sort `handle` before
 * `respond`, and regex matchers compare the case of a path, which Caddy's `path` ignores.
 */
function emitCaddyRoute(
  server: Directive,
  locations: readonly Directive[],
  access: ServerAccess,
  context: ConversionContext,
  output: string[],
  matchers: string[],
  id: string
): void {
  const denials = [...access.server];
  const relocated = relocationDenial(access, 'caddy');
  output.push('  route {');
  for (const directive of server.block!.children) {
    const denial = rewriteDenial(directive, relocated, 'caddy', context);
    if (denial) emitCaddyDenial(denial, `${id}rewrite${directive.range.start.line}_${directive.range.start.character}`, output, '    ');
    else if (directive.name === 'rewrite') emitCaddyRewrite(directive, context, output, '    ', matchers, id);
    else if (hasErrorReturn(directive)) {
      const next = denials.shift();
      if (next) emitCaddyDenial(next, `${id}denied${access.server.length - denials.length}`, output, '    ');
    } else if (directive.name === 'if') {
      emitCaddyConditionalRedirect(directive, context, output, '    ', id);
    } else if (directive.name === 'return') {
      if (!emitCaddyReturn(directive, context, output, '    ', id)) output.push(`    respond ${NOT_CONVERTED}`);
      break;
    }
  }
  for (const [location, rejected] of access.locations) {
    const name = `${id}l${locations.indexOf(location) + 1}`;
    context.mapped.add(location);
    if (!hasRe2Pattern(location)) {
      todo(context, location, rejected.length > 0 ? `${RE2_REASON}; access is denied to every path it may match` : RE2_REASON);
      if (rejected.length === 0) continue;
    }
    const matches = bound(matchTest(location, access.locations.keys(), 'caddy'), 'upper');
    if (matches !== TRUE) output.push(`    @${name} ${caddyMatcher(matches, name)}`);
    output.push(`    handle ${matches === TRUE ? '' : `@${name} `}{`);
    emitCaddyLocation(location, rejected, relocated, context, output, matchers, name);
    output.push('    }');
  }
  if (!server.block!.children.some((directive) => directive.name === 'return') && !takesEveryPath(access.locations.keys())) {
    output.push('    handle {');
    access.rest.forEach((denial, index) => emitCaddyDenial(denial, `${id}rest${index + 1}`, output, '      '));
    if (!access.rest.some((denial) => denial.when === TRUE)) emitCaddyRest(server, context, output, '      ');
    output.push('    }');
  }
  output.push('  }');
}

function hasErrorReturn(directive: Directive): boolean {
  return directive.name === 'if' && (directive.block?.children.some((child) => child.name === 'return' && errorStatus(child) !== undefined) ?? false);
}

function emitCaddyLocation(
  location: Directive,
  denials: readonly Denial[],
  relocated: Expr,
  context: ConversionContext,
  output: string[],
  matchers: string[],
  name: string
): void {
  const children = caddyLocationScope(location, context);
  const rejected = [...denials, ...children.flatMap((directive) => rewriteDenial(directive, relocated, 'caddy', context) ?? [])];
  const always = rejected.find((denial) => denial.when === TRUE);
  const conditional = rejected.filter((denial) => denial.when !== TRUE);
  // Each check gets its own `handle`, because Caddy runs redirects and rewrites before `respond`.
  conditional.forEach((denial, index) => {
    const matcher = `${name}denied${index + 1}`;
    output.push(`      @${matcher} ${caddyMatcher(denial.when)}`, `      handle @${matcher} {`, `        respond ${denial.status}`, '      }');
  });
  const pad = conditional.length > 0 ? '        ' : '      ';
  if (conditional.length > 0) output.push('      handle {');
  const returns = children.some((directive) => directive.name === 'return');
  if (always && !(returns && children.some((directive) => directive.name === 'return' && errorStatus(directive) === always.status))) {
    output.push(`${pad}respond ${always.status}`);
  }
  const prefix = strippedPrefix(location, context);
  if (prefix) output.push(`${pad}uri strip_prefix ${quoteCaddy(prefix)}`);
  const answered = emitCaddyScope(always && returns ? children.filter((directive) => directive.name !== 'return' || errorStatus(directive) !== undefined) : children, context, output, pad, matchers, name);
  if (!always && !answered) emitCaddyNotConverted(location, context, output, pad);
  if (relocated !== FALSE && children.some(relocates)) {
    // After a rewrite nginx picks a location again, with its access rules.
    const changed = '{http.request.uri.path} != {http.request.orig_uri.path}';
    output.push(`${pad}@${name}relocated expression \`${changed}${relocated === TRUE ? '' : ` && (${caddyExpression(relocated)})`}\``, `${pad}respond @${name}relocated 403`);
  }
  if (conditional.length > 0) output.push('      }');
}

/** Whether nginx picks a location again after the rewrite, with its access rules. */
function relocates(directive: Directive): boolean {
  const [, replacement, flag] = directive.args.map((arg) => arg.value);
  return directive.name === 'rewrite' && replacement !== undefined && (flag === undefined || flag === 'last') && !/^(?:https?:|\$scheme)/.test(replacement);
}

/**
 * Reject what a rewrite the target cannot follow would send to a location with access rules.
 * Undefined when its new path is known to be open.
 */
function rewriteDenial(rewrite: Directive, relocated: Expr, target: 'caddy' | 'traefik', context: ConversionContext): Denial | undefined {
  if (relocated === FALSE || !relocates(rewrite)) return undefined;
  const [pattern, replacement] = rewrite.args.map((arg) => arg.value);
  if (target === 'caddy' && isRe2Compatible(pattern)) return undefined;
  const path = replacement.split('?')[0];
  const denied = path.includes('$') ? TRUE : withPath(relocated, path);
  const when = bound(and(forTarget({ kind: 'path', pattern }, target), denied), 'upper');
  if (when === FALSE) return undefined;
  context.mapped.add(rewrite);
  todo(context, rewrite, 'the access rules of the rewritten path cannot be checked; access is denied instead');
  return { when, status: 403 };
}

function emitCaddyDenial({ when, status }: Denial, name: string, output: string[], indent: string): void {
  if (when === TRUE) output.push(`${indent}respond ${status}`);
  else output.push(`${indent}@${name} ${caddyMatcher(when)}`, `${indent}respond @${name} ${status}`);
}

function caddyMatcher(test: Expr, name?: string): string {
  if (test.kind === 'path') return `path_regexp ${name ? `${name} ` : ''}${quoteCaddy(test.pattern)}`;
  return `expression \`${caddyExpression(test)}\``;
}

/** Returns whether the emitted lines answer every request that reaches them. */
function emitCaddyScope(
  directives: readonly Directive[],
  context: ConversionContext,
  output: string[],
  indent: string,
  matchers: string[],
  id: string
): boolean {
  let answered = false;
  for (const directive of directives) {
    switch (directive.name) {
      case 'add_header': {
        const value = caddyVariables(directive.args.slice(1).filter((arg) => arg.value !== 'always').map((arg) => arg.value).join(' '));
        if (directive.args.length >= 2 && !value.includes('$')) {
          context.mapped.add(directive);
          output.push(`${indent}header ${quoteCaddy(directive.args[0].value)} ${quoteCaddy(value)}`);
        }
        break;
      }
      case 'gzip':
        if (directive.args[0]?.value === 'on') {
          context.mapped.add(directive);
          output.push(`${indent}encode gzip`);
        }
        break;
      case 'client_max_body_size': {
        const size = directive.args[0] && caddySize(directive.args[0].value);
        if (size) {
          context.mapped.add(directive);
          output.push(`${indent}request_body {`, `${indent}  max_size ${size}`, `${indent}}`);
        }
        break;
      }
      case 'if':
        emitCaddyConditionalRedirect(directive, context, output, indent, id);
        break;
      case 'return':
        answered = emitCaddyReturn(directive, context, output, indent, id) || answered;
        break;
      case 'rewrite':
        emitCaddyRewrite(directive, context, output, indent, matchers, id);
        break;
      case 'proxy_pass':
        answered = emitCaddyProxy(directive, context, output, indent) || answered;
        break;
    }
  }
  return answered;
}

function emitCaddyConditionalRedirect(directive: Directive, context: ConversionContext, output: string[], indent: string, id: string): void {
  const conditional = conditionalRedirect(directive, context, 'caddy');
  if (!conditional) return;
  const { when, redirect } = conditional;
  const target = caddyVariables(redirect.args.slice(1).map((arg) => arg.value).join(' '));
  if (target.includes('$')) return;
  context.mapped.add(directive);
  context.mapped.add(redirect);
  if (when === FALSE) return;
  const name = `${id}redirect${directive.range.start.line}_${directive.range.start.character}`;
  if (when !== TRUE) output.push(`${indent}@${name} ${caddyMatcher(when)}`);
  output.push(`${indent}redir ${when === TRUE ? '*' : `@${name}`} ${quoteCaddy(target)} ${redirectStatus(redirect)}`);
}

/** Returns whether the directive was converted. */
function emitCaddyReturn(directive: Directive, context: ConversionContext, output: string[], indent: string, id: string): boolean {
  const [statusToken, ...rest] = directive.args;
  if (!statusToken) return false;
  const status = Number(statusToken.value);
  if (redirectStatus(directive)) {
    context.mapped.add(directive);
    const target = caddyVariables(caddyCaptures(rest.map((arg) => arg.value).join(' '), directive.parent, id));
    if (target.includes('$')) {
      todo(context, directive, 'redirect uses a variable or capture that was not resolved');
      return false;
    }
    // Without `*`, Caddy reads a target such as /new as the path matcher.
    output.push(`${indent}redir * ${quoteCaddy(target)} ${status}`);
    return true;
  }
  if (Number.isInteger(status) && status >= 100 && status <= 599) {
    context.mapped.add(directive);
    const body = rest.length > 0 ? ` ${quoteCaddy(rest.map((arg) => arg.value).join(' '))}` : '';
    output.push(`${indent}respond${body} ${status}`);
    return true;
  }
  return false;
}

function emitCaddyRewrite(
  directive: Directive,
  context: ConversionContext,
  output: string[],
  indent: string,
  matchers: string[],
  id: string
): void {
  if (directive.args.length < 2) return;
  const [pattern, replacement, flag] = directive.args.map((arg) => arg.value);
  if (flag && !['last', 'break'].includes(flag)) return;
  if (!isRe2Compatible(pattern)) {
    context.mapped.add(directive);
    todo(context, directive, RE2_REASON);
    return;
  }
  const name = `${id}rewrite${matchers.length + 1}`;
  context.mapped.add(directive);
  matchers.push(`  @${name} path_regexp ${name} ${quoteCaddy(pattern)}`);
  output.push(`${indent}rewrite @${name} ${quoteCaddy(caddyRegexReplacement(replacement, name))}`);
}

/** Returns whether the directive was converted. */
function emitCaddyProxy(
  directive: Directive,
  context: ConversionContext,
  output: string[],
  indent: string
): boolean {
  const raw = directive.args[0]?.value;
  const parsed = raw && parseProxyUrl(raw);
  if (!parsed || parsed.host.includes('$')) return false;
  context.mapped.add(directive);
  const backend = resolveBackend(parsed, context, 'caddy');
  const headerLines: string[] = [];
  const headers = inForce(directive.parent!, 'proxy_set_header', context);
  if (!headers.some(setsHost)) headerLines.push(`${indent}  header_up Host ${quoteCaddy(proxyHost(parsed))}`);
  for (const header of headers) {
    if (header.args.length < 2) continue;
    const source = header.args.slice(1).map((arg) => arg.value).join(' ');
    if (source === '$proxy_add_x_forwarded_for' && header.args[0].value.toLowerCase() === 'x-forwarded-for') {
      // Caddy already sends the client address in this header.
      context.mapped.add(header);
      continue;
    }
    const value = source === '$proxy_host' ? proxyHost(parsed) : caddyHeaderValue(source);
    if (!value) continue;
    context.mapped.add(header);
    headerLines.push(`${indent}  header_up ${quoteCaddy(header.args[0].value)} ${quoteCaddy(value)}`);
  }
  if (needsUriReview(directive, parsed.path)) todo(context, directive, `verify proxy_pass URI replacement (${parsed.path})`);
  const options = [...backend.caddyOptions, ...headerLines.map((line) => line.trim())];
  if (options.length === 0) {
    output.push(`${indent}reverse_proxy ${backend.targets.join(' ')}`);
  } else {
    output.push(`${indent}reverse_proxy ${backend.targets.join(' ')} {`);
    output.push(...options.map((line) => `${indent}  ${line}`));
    output.push(`${indent}}`);
  }
  return true;
}

function setsHost(header: Directive): boolean {
  return header.args[0]?.value.toLowerCase() === 'host';
}

/** nginx's `$proxy_host`, the `Host` it sends upstream unless `proxy_set_header` changes it. Both targets keep the client's. */
function proxyHost({ scheme, host }: { readonly scheme: string; readonly host: string }): string {
  if (socketPath(host) !== undefined) return 'localhost';
  return host.replace(scheme === 'https' ? /:443$/ : /:80$/, '');
}

function caddyLocationMatcher(location: Directive, id: string, context: ConversionContext): { definition?: string; reference: string } {
  const args = location.args.map((arg) => arg.value);
  if (args[0] === '=') return { reference: quoteCaddy(args[1] ?? '/') };
  if (args[0] === '~' || args[0] === '~*') {
    const regex = `${args[0] === '~*' ? '(?i)' : ''}${args[1] ?? '.*'}`;
    return { definition: `@${id} path_regexp ${id} ${quoteCaddy(regex)}`, reference: `@${id}` };
  }
  if (args[0]?.startsWith('@')) {
    todo(context, location, 'named locations have no direct Caddy route equivalent');
    return { reference: '/*' };
  }
  const prefix = args[0] === '^~' ? args[1] : args[0];
  if (args[0] === '^~') todo(context, location, 'Caddy does not need nginx ^~ precedence');
  if (!prefix || prefix === '/') return { reference: '/*' };
  return { reference: quoteCaddy(prefix.endsWith('/') ? `${prefix}*` : `${prefix}*`) };
}

function isRegexLocation(location: Directive): boolean {
  return ['~', '~*'].includes(location.args[0]?.value);
}

function hasRe2Pattern(location: Directive): boolean {
  return !isRegexLocation(location) || isRe2Compatible(location.args[1]?.value ?? '');
}

/** nginx tries exact locations, then `^~` prefixes, regexes in file order, predicates in file order and the longest plain prefix. */
function inMatchOrder(locations: readonly Directive[]): Directive[] {
  const rank = (location: Directive): number => {
    const modifier = location.args[0]?.value;
    if (modifier === '=') return 0;
    if (modifier === '^~') return 1;
    if (isRegexLocation(location)) return 2;
    return isPredicateLocation(location) ? 3 : 4;
  };
  const prefixLength = (location: Directive): number => isRegexLocation(location) || isPredicateLocation(location) ? 0 : location.args.at(-1)?.value.length ?? 0;
  return [...locations].sort((a, b) => rank(a) - rank(b) || prefixLength(b) - prefixLength(a));
}

/** The prefix nginx removes from the request path when `proxy_pass` has the URI `/`, or undefined when it removes nothing. */
function strippedPrefix(location: Directive, context: ConversionContext): string | undefined {
  const proxy = location.block?.children.find((directive) => directive.name === 'proxy_pass');
  const parsed = proxy?.args[0] && parseProxyUrl(proxy.args[0].value);
  if (!proxy || !parsed || parsed.path !== '/' || needsUriReview(proxy, parsed.path)) return undefined;
  const path = location.args.at(-1)?.value ?? '/';
  const prefix = path.replace(/\/$/, '');
  if (!prefix) return undefined;
  if (location.args[0]?.value !== '=' && prefix === path) {
    todo(context, proxy, 'nginx sends //path upstream because the location has no trailing slash; the converted route sends /path');
  }
  return prefix;
}

/** `/` maps to stripping the location prefix, except where nginx ignores or rejects the URI. */
function needsUriReview(proxy: Directive, path: string | undefined): boolean {
  if (!path) return false;
  const location = proxy.parent;
  if (path !== '/' || !location) return path !== '/';
  return isRegexLocation(location) || location.block!.children.some((directive) => directive.name === 'rewrite');
}

function caddyAddresses(names: string[], listen: ReturnType<typeof listenInfo>, tls: boolean): string[] {
  const port = listen.port;
  if (names.length === 0) return [`:${port}`];
  if (tls || port === 443) return names.map((name) => port === 443 ? name : `https://${name}:${port}`);
  return names.map((name) => port === 80 ? `http://${name}` : `http://${name}:${port}`);
}

function tlsInfo(children: readonly Directive[], context: ConversionContext): { enabled: boolean; cert?: string; key?: string } {
  const cert = children.find((directive) => directive.name === 'ssl_certificate');
  const key = children.find((directive) => directive.name === 'ssl_certificate_key');
  if (cert) context.mapped.add(cert);
  if (key) context.mapped.add(key);
  const enabled = Boolean(cert || key || children.some((directive) => directive.name === 'listen' && directive.args.some((arg) => arg.value === 'ssl')));
  return { enabled, cert: cert?.args[0]?.value, key: key?.args[0]?.value };
}

const DENY_MIDDLEWARE = 'nginx-deny';
/** Traefik has no deny middleware; no client has the broadcast address, so this answers 403 to everyone. */
const DENY_ALL: YamlValue = { ipAllowList: { sourceRange: ['255.255.255.255/32'] } };

function traefikServers(servers: readonly Directive[], context: ConversionContext): string {
  const routers: Record<string, YamlValue> = {};
  const services: Record<string, YamlValue> = {};
  const middlewares: Record<string, YamlValue> = {};
  const certificates: YamlValue[] = [];
  servers.forEach((server, serverIndex) => {
    context.mapped.add(server);
    const children = server.block!.children;
    const allNames = directiveValues(children, 'server_name').filter((name) => name !== '_');
    const names = allNames.filter((name) => !name.includes('$'));
    if (names.length !== allNames.length) {
      const directive = children.find((child) => child.name === 'server_name');
      if (directive) todo(context, directive, 'environment-dependent server name not resolved');
    }
    markAll(children, 'server_name', context);
    const listens = children.filter((directive) => directive.name === 'listen');
    listens.forEach((directive) => {
      context.mapped.add(directive);
      const unsupported = directive.args.map((arg) => arg.value).filter((arg, argIndex) => argIndex > 0 && !['ssl', 'http2'].includes(arg));
      if (unsupported.length > 0) todo(context, directive, `listen options not represented: ${unsupported.join(', ')}`);
      if (!listenPort(directive.args[0]?.value)) todo(context, directive, 'listen address or variable not resolved');
    });
    const listen = listenInfo(listens);
    const tls = tlsInfo(children, context);
    if (tls.cert && tls.key) certificates.push({ certFile: tls.cert, keyFile: tls.key });
    else if (tls.cert || tls.key) {
      const directive = children.find((child) => child.name === (tls.cert ? 'ssl_certificate' : 'ssl_certificate_key'))!;
      todo(context, directive, 'Traefik needs both certificate and key paths');
    }
    const serverBase = `nginx-${serverIndex + 1}`;
    const access = readAccess(server, children.filter((directive) => directive.name === 'location' && directive.block), context, 'traefik');
    const relocated = access ? relocationDenial(access, 'traefik') : FALSE;
    const locations = children.filter((directive) => {
      if (directive.name !== 'location' || !directive.block) return false;
      if (!directive.args[0]?.value.startsWith('@')) return true;
      context.mapped.add(directive);
      todo(context, directive, 'named locations have no direct Traefik router equivalent');
      return false;
    }).filter((directive) => {
      if (hasRe2Pattern(directive)) return true;
      context.mapped.add(directive);
      if (access?.locations.get(directive)?.length) {
        todo(context, directive, `${RE2_REASON}; access is denied to every path it may match`);
        return true;
      }
      todo(context, directive, RE2_REASON);
      return false;
    });
    const scopes = locations.length > 0 ? locations : [server];
    const serverScope = [...inheritedByServer(server, context), ...children.filter((child) => child.name !== 'location')];
    let earlier: Expr = FALSE;
    const rejected = [...access?.server ?? []];
    children.forEach((directive) => {
      if (hasErrorReturn(directive)) earlier = or(earlier, rejected.shift()?.when ?? FALSE);
      const conditional = conditionalRedirect(directive, context, 'traefik');
      if (!conditional) return;
      const middleware: Record<string, YamlValue> = {};
      emitTraefikReturn(conditional.redirect, context, middleware);
      const [type] = Object.keys(middleware);
      if (!type) return;
      context.mapped.add(directive);
      const when = and(conditional.when, not(earlier));
      earlier = or(earlier, conditional.when);
      if (when === FALSE) return;
      const name = `${serverBase}-redirect-${directive.range.start.line + 1}`;
      middlewares[name] = middleware;
      routers[name] = {
        rule: [...traefikHostRules(names, context, children), ...(when === TRUE ? [] : [traefikRule(when)])].join(' && ') || 'PathPrefix(`/`)',
        entryPoints: [listen.entryPoint],
        service: 'noop@internal',
        middlewares: [name],
        ...(tls.enabled ? { tls: {} } : {}),
        // nginx runs the conditions of the server before it picks a location.
        priority: 200_000,
      };
    });
    scopes.forEach((scope, routeIndex) => {
      if (scope !== server) context.mapped.add(scope);
      const routeName = `${serverBase}-${routeIndex + 1}`;
      const scopeChildren = scope.block!.children;
      const location = scope === server ? undefined : traefikLocation(scope, context, access);
      const directives = [
        ...[...serverScope, ...(scope === server ? [] : scopeChildren)].filter((directive) => !['add_header', 'proxy_set_header'].includes(directive.name)),
        ...inForce(scope, 'add_header', context),
        ...inForce(scope, 'proxy_set_header', context),
      ];
      const refused = new Map(directives.map((directive) => [directive, rewriteDenial(directive, relocated, 'traefik', context)] as const));
      const denials = access
        ? [...access.server, ...(scope === server ? access.rest : access.locations.get(scope) ?? []), ...[...refused.values()].filter((denial) => denial !== undefined)]
        : [];
      const ruleParts = [...traefikHostRules(names, context, children), ...(location ? [location.rule] : [])].filter(Boolean);
      const middleware = traefikMiddleware(directives.filter((directive) => !refused.get(directive)), context);
      const auth = basicAuth(scope);
      if (auth?.file) {
        auth.directives.forEach((directive) => context.mapped.add(directive));
        middleware.basicAuth = { usersFile: auth.file, realm: auth.realm };
      }
      const proxy = scopeChildren.find((directive) => directive.name === 'proxy_pass') ?? (scope === server ? children.find((directive) => directive.name === 'proxy_pass') : undefined);
      let serviceName: string = 'noop@internal';
      if (proxy?.args[0]) {
        const parsed = parseProxyUrl(proxy.args[0].value);
        if (parsed && !parsed.host.includes('$')) {
          context.mapped.add(proxy);
          const backend = resolveBackend(parsed, context, 'traefik');
          if (backend.targets.length === 0) {
            todo(context, proxy, 'Traefik cannot proxy to a Unix socket; access is denied instead');
            denials.push({ when: TRUE, status: 403 });
          } else {
            serviceName = routeName;
            const loadBalancer: Record<string, YamlValue> = { servers: backend.targets.map((url) => ({ url })) };
            if (backend.health?.path) {
              loadBalancer.healthCheck = {
                path: backend.health.path,
                ...(backend.health.interval ? { interval: backend.health.interval } : {}),
                ...(backend.health.timeout ? { timeout: backend.health.timeout } : {}),
              };
            }
            services[serviceName] = { loadBalancer };
            const headers = inForce(scope, 'proxy_set_header', context);
            const host = headers.filter(setsHost).at(-1);
            const hostValue = host?.args[1]?.value;
            if (!host || hostValue === '$proxy_host') {
              const { customRequestHeaders, ...others } = (middleware.headers ?? {}) as { readonly [key: string]: Record<string, YamlValue> };
              middleware.headers = { ...others, customRequestHeaders: { Host: proxyHost(parsed), ...customRequestHeaders } };
            }
            // Traefik keeps the client's Host by itself.
            if (host && ['$host', '$http_host', '$proxy_host'].includes(hostValue!)) context.mapped.add(host);
            const prefix = strippedPrefix(scope, context);
            if (prefix) middleware.stripPrefix = { prefixes: [prefix] };
            if (needsUriReview(proxy, parsed.path)) todo(context, proxy, `verify proxy_pass URI replacement (${parsed.path})`);
          }
        }
      }
      const denied = or(...denials.map((denial) => denial.when));
      // Traefik rejects an entry with more than one middleware type and drops its router.
      const middlewareNames = Object.entries(middleware).map(([type, options]) => {
        const name = `${routeName}-${type}`;
        middlewares[name] = { [type]: options };
        return name;
      });
      if (denied !== FALSE) middlewares[DENY_MIDDLEWARE] = DENY_ALL;
      if (denied === TRUE) middlewareNames.unshift(DENY_MIDDLEWARE);
      const priority = location ? location.priority * (access ? 2 : 1) : undefined;
      const router: Record<string, YamlValue> = {
        rule: ruleParts.length > 0 ? ruleParts.join(' && ') : 'PathPrefix(`/`)',
        entryPoints: [listen.entryPoint],
        service: serviceName,
      };
      if (middlewareNames.length > 0) router.middlewares = middlewareNames;
      if (tls.enabled) router.tls = {};
      if (priority) router.priority = priority;
      routers[routeName] = router;
      if (denied !== FALSE && denied !== TRUE) {
        // One step above the router of the location, and below those of the locations nginx tries before it.
        routers[`${routeName}-deny`] = {
          rule: [...ruleParts, traefikRule(denied)].join(' && '),
          entryPoints: [listen.entryPoint],
          service: 'noop@internal',
          middlewares: [DENY_MIDDLEWARE],
          ...(tls.enabled ? { tls: {} } : {}),
          priority: priority ? priority + 1 : 100_000,
        };
      }
    });
    addUnmappedTodos(server, context);
  });
  const root: Record<string, YamlValue> = { http: { routers } };
  const http = root.http as Record<string, YamlValue>;
  if (Object.keys(services).length > 0) http.services = services;
  if (Object.keys(middlewares).length > 0) http.middlewares = middlewares;
  if (certificates.length > 0) root.tls = { certificates };
  const todoLines = context.todos.length === 0
    ? ''
    : `\n# TODO: review nginx directives without an exact Traefik dynamic-config equivalent.\n${context.todos.map((line) => `# TODO ${line}`).join('\n')}\n`;
  return `${toYaml(root)}${todoLines}`;
}

function traefikHostRules(names: string[], context: ConversionContext, directives: readonly Directive[]): string[] {
  const exact = names.filter((name) => !name.startsWith('~') && !name.includes('*'));
  const wildcard = names.filter((name) => name.startsWith('*.'));
  const unsupported = names.filter((name) => !exact.includes(name) && !wildcard.includes(name));
  if (unsupported.length > 0) {
    const directive = directives.find((child) => child.name === 'server_name');
    if (directive) todo(context, directive, `server_name patterns need manual HostRegexp conversion: ${unsupported.join(', ')}`);
  }
  const rules = exact.map((name) => `Host(\`${name}\`)`);
  rules.push(...wildcard.map((name) => `HostRegexp(\`^[a-z0-9-]+\\.${escapeRegex(name.slice(2))}$\`)`));
  return rules.length > 0 ? [`(${rules.join(' || ')})`] : [];
}

function traefikLocation(location: Directive, context: ConversionContext, access?: ServerAccess): { rule: string; priority: number } {
  const args = location.args.map((arg) => arg.value);
  if (access) {
    const { priority } = traefikLocation(location, context);
    const matches = bound(matchTest(location, access.locations.keys(), 'traefik'), 'upper');
    const plain = isRegexLocation(location) || matches.kind === 'and' || matches === TRUE;
    return { rule: plain ? matches === TRUE ? 'PathPrefix(`/`)' : traefikRule(matches) : traefikLocation(location, context).rule, priority };
  }
  if (args[0] === '=') return { rule: `Path(\`${args[1] ?? '/'}\`)`, priority: 30_000 + (args[1]?.length ?? 1) };
  if (args[0] === '~' || args[0] === '~*') {
    return { rule: `PathRegexp(\`${args[0] === '~*' ? '(?i)' : ''}${args[1] ?? '.*'}\`)`, priority: Math.max(1, 20_000 - location.range.start.line) };
  }
  if (args[0]?.startsWith('@')) {
    todo(context, location, 'named locations have no direct Traefik router equivalent');
    return { rule: 'PathPrefix(`/`)', priority: 1 };
  }
  // Between the regexes and the plain prefixes.
  if (isPredicateLocation(location)) return { rule: 'PathPrefix(`/`)', priority: 15_000 };
  const prefix = args[0] === '^~' ? args[1] : args[0];
  if (args[0] === '^~') todo(context, location, 'Traefik priority replaces nginx ^~ precedence; verify route priority');
  return { rule: `PathPrefix(\`${prefix ?? '/'}\`)`, priority: (args[0] === '^~' ? 25_000 : 10_000) + (prefix?.length ?? 1) };
}

function traefikMiddleware(directives: readonly Directive[], context: ConversionContext): Record<string, YamlValue> {
  const middleware: Record<string, YamlValue> = {};
  const responseHeaders: Record<string, YamlValue> = {};
  const requestHeaders: Record<string, YamlValue> = {};
  for (const directive of directives) {
    if (directive.name === 'add_header' && directive.args.length >= 2 && !directive.args.slice(1).some((arg) => arg.value.includes('$'))) {
      context.mapped.add(directive);
      responseHeaders[directive.args[0].value] = directive.args.slice(1).filter((arg) => arg.value !== 'always').map((arg) => arg.value).join(' ');
    }
    if (directive.name === 'proxy_set_header' && directive.args.length >= 2 && !directive.args.slice(1).some((arg) => arg.value.includes('$'))) {
      context.mapped.add(directive);
      requestHeaders[directive.args[0].value] = directive.args.slice(1).map((arg) => arg.value).join(' ');
    }
    if (directive.name === 'gzip' && directive.args[0]?.value === 'on') {
      context.mapped.add(directive);
      middleware.compress = {};
    }
    if (directive.name === 'client_max_body_size' && directive.args[0]) {
      const bytes = sizeBytes(directive.args[0].value);
      if (bytes !== undefined) {
        context.mapped.add(directive);
        middleware.buffering = { maxRequestBodyBytes: bytes };
      }
    }
    if (directive.name === 'limit_req') {
      const zoneName = directive.args.map((arg) => arg.value).find((arg) => arg.startsWith('zone='))?.slice(5);
      const zone = zoneName && context.rateZones.get(zoneName);
      if (zone) {
        context.mapped.add(directive);
        context.mapped.add(zone.directive);
        const burst = directive.args.map((arg) => arg.value).find((arg) => arg.startsWith('burst='))?.slice(6);
        middleware.rateLimit = { average: zone.average, period: zone.period, ...(burst ? { burst: Number(burst) } : {}) };
        if (directive.args.some((argument) => argument.value === 'nodelay')) todo(context, directive, 'Traefik rateLimit has no nodelay switch');
      }
    }
    if (directive.name === 'return') emitTraefikReturn(directive, context, middleware);
    if (directive.name === 'rewrite' && directive.args.length >= 2) {
      const [regex, replacement, flag] = directive.args.map((arg) => arg.value);
      if (!isRe2Compatible(regex)) {
        context.mapped.add(directive);
        todo(context, directive, RE2_REASON);
      } else if (!flag || ['last', 'break'].includes(flag)) {
        context.mapped.add(directive);
        middleware.replacePathRegex = { regex, replacement: replacement.replace(/\$(\d+)/g, '$${$1}') };
      }
    }
  }
  if (Object.keys(responseHeaders).length > 0 || Object.keys(requestHeaders).length > 0) {
    middleware.headers = {
      ...(Object.keys(responseHeaders).length > 0 ? { customResponseHeaders: responseHeaders } : {}),
      ...(Object.keys(requestHeaders).length > 0 ? { customRequestHeaders: requestHeaders } : {}),
    };
  }
  return middleware;
}

function emitTraefikReturn(directive: Directive, context: ConversionContext, middleware: Record<string, YamlValue>): void {
  const [status, target] = directive.args.map((arg) => arg.value);
  if (!['301', '302', '303', '307', '308'].includes(status) || !target) return;
  if (/^https:\/\/\$host\$request_uri$/.test(target)) {
    context.mapped.add(directive);
    middleware.redirectScheme = { scheme: 'https', permanent: ['301', '308'].includes(status) };
  } else if (!target.includes('$')) {
    context.mapped.add(directive);
    middleware.redirectRegex = { regex: '^https?://.*', replacement: target, permanent: ['301', '308'].includes(status) };
  }
}

function resolveBackend(parsed: ReturnType<typeof parseProxyUrl> & {}, context: ConversionContext, target: 'caddy' | 'traefik'): Backend {
  const upstream = context.upstreams.get(parsed.host);
  if (!upstream?.block) {
    const socket = socketPath(parsed.host);
    if (socket !== undefined) {
      return target === 'caddy'
        ? { targets: [caddySocket(socket)], caddyOptions: parsed.scheme === 'https' ? caddySocketTls('localhost') : [] }
        : { targets: [], caddyOptions: [] };
    }
    const rendered = target === 'caddy' && parsed.scheme === 'http' ? parsed.host : `${parsed.scheme}://${parsed.host}`;
    return { targets: [rendered], caddyOptions: [] };
  }
  context.mapped.add(upstream);
  const targets: string[] = [];
  const caddyOptions: string[] = [];
  const hasSocket = upstream.block.children.some((directive) => directive.name === 'server' && socketPath(directive.args[0]?.value ?? '') !== undefined);
  // Caddy rejects a socket next to https:// addresses, so TLS goes in the transport of all of them.
  const socketTls = hasSocket && target === 'caddy' && parsed.scheme === 'https';
  let health: Backend['health'];
  let failDuration: string | undefined;
  let maxFails: string | undefined;
  for (const directive of upstream.block.children) {
    if (directive.name === 'server' && directive.args[0]) {
      const options = directive.args.slice(1).map((arg) => arg.value);
      if (directive.args[0].value.includes('$')) {
        todo(context, directive, 'environment-dependent upstream server not resolved');
        continue;
      }
      if (options.includes('down')) {
        todo(context, directive, 'disabled upstream server omitted');
        continue;
      }
      if (options.includes('backup')) {
        todo(context, directive, 'backup upstream server omitted because the target would send it normal traffic');
        continue;
      }
      context.mapped.add(directive);
      const address = directive.args[0].value;
      const socket = socketPath(address);
      if (socket !== undefined && target === 'traefik') {
        todo(context, directive, 'Traefik cannot proxy to a Unix socket; upstream server omitted');
        continue;
      }
      if (socket !== undefined) targets.push(caddySocket(socket));
      else targets.push(target === 'caddy' && (parsed.scheme === 'http' || socketTls) ? address : `${parsed.scheme}://${address}`);
      const fail = options.find((option) => option.startsWith('fail_timeout='))?.slice(13);
      const failures = options.find((option) => option.startsWith('max_fails='))?.slice(10);
      failDuration ??= fail;
      maxFails ??= failures;
      const unsupported = options.filter((option) => target === 'traefik' || option.startsWith('weight=') || (!option.startsWith('fail_timeout=') && !option.startsWith('max_fails=')));
      if (unsupported.length > 0) todo(context, directive, `upstream server options need review: ${unsupported.join(', ')}`);
    } else if (directive.name === 'least_conn' && target === 'caddy') {
      context.mapped.add(directive);
      caddyOptions.push('lb_policy least_conn');
    } else if (directive.name === 'ip_hash' && target === 'caddy') {
      context.mapped.add(directive);
      caddyOptions.push('lb_policy ip_hash');
    } else if (directive.name === 'health_check') {
      const parameters: Record<string, string> = {};
      for (const argument of directive.args) {
        const separator = argument.value.indexOf('=');
        if (separator > 0) parameters[argument.value.slice(0, separator)] = argument.value.slice(separator + 1);
      }
      if (parameters.uri || parameters.interval || parameters.timeout) {
        context.mapped.add(directive);
        health = { path: parameters.uri, interval: parameters.interval, timeout: parameters.timeout };
        if (target === 'caddy') {
          if (parameters.uri) caddyOptions.push(`health_uri ${quoteCaddy(parameters.uri)}`);
          if (parameters.interval) caddyOptions.push(`health_interval ${parameters.interval}`);
          if (parameters.timeout) caddyOptions.push(`health_timeout ${parameters.timeout}`);
        }
      }
    }
  }
  if (target === 'caddy') {
    if (failDuration) caddyOptions.push(`fail_duration ${failDuration}`);
    if (maxFails) caddyOptions.push(`max_fails ${maxFails}`);
    if (socketTls) caddyOptions.push(...caddySocketTls(parsed.host));
  }
  if (targets.length === 0 && !(hasSocket && target === 'traefik')) targets.push(target === 'caddy' ? parsed.host : `${parsed.scheme}://${parsed.host}`);
  for (const directive of upstream.block.children) {
    if (!context.mapped.has(directive)) todo(context, directive, 'upstream directive not mapped');
  }
  return { targets, caddyOptions, health };
}

/** The path in nginx's `unix:/path`, or undefined for a network address. */
function socketPath(address: string): string | undefined {
  return /^unix:(.+)$/i.exec(address)?.[1];
}

function caddySocket(path: string): string {
  return quoteCaddy(`unix/${path}`);
}

/** Without a name, Caddy checks the certificate against the socket path; nginx uses `$proxy_host`. */
function caddySocketTls(serverName: string): string[] {
  return ['transport http {', '  tls', `  tls_server_name ${quoteCaddy(serverName)}`, '}'];
}

function addUnmappedTodos(server: Directive, context: ConversionContext): void {
  for (const directive of [...inheritedByServer(server, context), ...walkDirectives(server.block!.children)]) {
    if (!context.mapped.has(directive)) todo(context, directive, 'not mapped');
  }
}

function todo(context: ConversionContext, directive: Directive, reason: string): void {
  const original = sourceLine(context.text, directive);
  const rendered = `${reason}: ${original}`;
  if (!context.todos.includes(rendered)) context.todos.push(rendered);
}

function sourceLine(text: string, directive: Directive): string {
  return text.split(/\r?\n/)[directive.range.start.line]?.trim() ?? `${directive.name} ${directive.args.map((arg) => arg.text).join(' ')}`.trim();
}

function markAll(directives: readonly Directive[], name: string, context: ConversionContext): void {
  directives.filter((directive) => directive.name === name).forEach((directive) => context.mapped.add(directive));
}

function directiveValues(directives: readonly Directive[], name: string): string[] {
  return directives.filter((directive) => directive.name === name).flatMap((directive) => directive.args.map((arg) => arg.value));
}

function listenInfo(listens: readonly Directive[]): { port: number; entryPoint: string } {
  const tls = listens.some((listen) => listen.args.some((argument) => argument.value === 'ssl'));
  const preferred = tls ? listens.filter((listen) => listen.args.some((argument) => argument.value === 'ssl')) : listens;
  const port = [...preferred, ...listens].map((listen) => listenPort(listen.args[0]?.value)).find((candidate) => candidate !== undefined) ?? (tls ? 443 : 80);
  return { port, entryPoint: port === 80 ? 'web' : port === 443 ? 'websecure' : `nginx-${port}` };
}

function listenPort(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (value === 'http') return 80;
  if (value === 'https') return 443;
  const match = /(?::|^)(\d+)$/.exec(value);
  return match ? Number(match[1]) : undefined;
}

function parseProxyUrl(value: string): { scheme: string; host: string; path?: string } | undefined {
  const separator = value.indexOf('://');
  if (separator < 1) return undefined;
  const scheme = value.slice(0, separator);
  if (!/^[a-z][a-z0-9+.-]*$/i.test(scheme)) return undefined;
  const remainder = value.slice(separator + 3);
  if (/^unix:/i.test(remainder)) {
    // The URI of a socket starts after a second colon: http://unix:/run/app.sock:/uri/
    const end = remainder.indexOf(':', 5);
    const host = end < 0 ? remainder : remainder.slice(0, end);
    const path = end < 0 ? '' : remainder.slice(end + 1);
    return host.length > 5 ? { scheme, host, ...(path ? { path } : {}) } : undefined;
  }
  const slash = remainder.indexOf('/');
  const host = slash < 0 ? remainder : remainder.slice(0, slash);
  if (!host) return undefined;
  return { scheme, host, ...(slash < 0 ? {} : { path: remainder.slice(slash) }) };
}

function caddyHeaderValue(value: string): string | undefined {
  const replacements: Record<string, string> = {
    '$host': '{host}',
    '$http_host': '{hostport}',
    '$remote_addr': '{remote_host}',
    '$scheme': '{scheme}',
    '$request_uri': '{http.request.orig_uri}',
    '$http_upgrade': '{http.request.header.Upgrade}',
    '$proxy_add_x_forwarded_for': '{http.request.header.X-Forwarded-For}',
  };
  if (replacements[value]) return replacements[value];
  if (!value.includes('$')) return value;
  return undefined;
}

function caddyVariables(value: string): string {
  const placeholders: Readonly<Record<string, string>> = { host: '{host}', request_uri: '{uri}', scheme: '{scheme}', remote_addr: '{remote_host}' };
  return value.replace(/\$(?:\{(\w+)\}|(\w+))/g, (token, braced: string | undefined, plain: string | undefined) => placeholders[braced ?? plain!] ?? token);
}

/** Captures of a regex location; its Caddy matcher is named after the location id. */
function caddyCaptures(value: string, location: Directive | undefined, id: string): string {
  if (location?.name !== 'location' || !isRegexLocation(location)) return value;
  const pattern = location.args[1]?.value ?? '';
  return value.replace(/\$(?:\{(\w+)\}|(\d|[A-Za-z_]\w*))/g, (token, braced: string | undefined, plain: string | undefined) => {
    const name = braced ?? plain!;
    return /^\d$/.test(name) || pattern.includes(`?<${name}>`) || pattern.includes(`?P<${name}>`) ? `{re.${id}.${name}}` : token;
  });
}

function caddyRegexReplacement(value: string, matcher: string): string {
  return caddyVariables(value).replace(/\$(\d+)/g, `{re.${matcher}.$1}`);
}

function quoteCaddy(value: string): string {
  if (/^[A-Za-z0-9_./:@*{}?=,+-]+$/.test(value)) return value;
  // Inside double quotes Caddy only unescapes \", so a doubled backslash would stay doubled.
  if (value.includes('\\') && !value.includes('`')) return `\`${value}\``;
  return `"${value.replaceAll('"', '\\"')}"`;
}

function caddySize(value: string): string | undefined {
  const match = /^(\d+)([kmg])?$/i.exec(value);
  if (!match) return undefined;
  return `${match[1]}${match[2] ? `${match[2].toUpperCase()}B` : ''}`;
}

function sizeBytes(value: string): number | undefined {
  const match = /^(\d+)([kmg])?$/i.exec(value);
  if (!match) return undefined;
  const multiplier = match[2] ? ({ k: 1024, m: 1024 ** 2, g: 1024 ** 3 } as const)[match[2].toLowerCase() as 'k' | 'm' | 'g'] : 1;
  return Number(match[1]) * multiplier;
}

function toYaml(value: YamlValue): string {
  const lines: string[] = [];
  writeYaml(value, lines, 0);
  return `${lines.join('\n')}\n`;
}

function writeYaml(value: YamlValue, output: string[], depth: number): void {
  const indent = '  '.repeat(depth);
  if (Array.isArray(value)) {
    if (value.length === 0) output.push(`${indent}[]`);
    for (const item of value) {
      if (isScalar(item)) output.push(`${indent}- ${yamlScalar(item)}`);
      else {
        output.push(`${indent}-`);
        writeYaml(item, output, depth + 1);
      }
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) {
      output.push(`${indent}{}`);
      return;
    }
    for (const [key, child] of entries) {
      if (isScalar(child)) output.push(`${indent}${yamlKey(key)}: ${yamlScalar(child)}`);
      else if ((Array.isArray(child) || typeof child === 'object') && Object.keys(child).length === 0) output.push(`${indent}${yamlKey(key)}: ${Array.isArray(child) ? '[]' : '{}'}`);
      else {
        output.push(`${indent}${yamlKey(key)}:`);
        writeYaml(child, output, depth + 1);
      }
    }
  }
}

function isScalar(value: YamlValue): value is string | number | boolean | null {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function yamlScalar(value: string | number | boolean | null): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function yamlKey(value: string): string {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value) ? value : JSON.stringify(value);
}
