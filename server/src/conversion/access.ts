import { isIP } from 'node:net';
import { Directive } from '../parser/ast';
import { and, bound, Expr, FALSE, forTarget, isExact, not, or, Subject, TRUE, UNKNOWN } from './expression';

export interface Denial {
  readonly when: Expr;
  readonly status: number;
}

export interface AccessContext {
  readonly target: 'caddy' | 'traefik';
  /** The `real_ip` module replaces the client address, so the target does not see the one nginx tests. */
  readonly addressReplaced: boolean;
  readonly map: (directive: Directive) => void;
  readonly todo: (directive: Directive, reason: string) => void;
}

const DENIED = 'access is denied instead';
/** Access checks of nginx Plus and third-party modules, which no target config can reproduce. */
const UNSUPPORTED_CHECKS = /^(?:auth_(?:digest|gss|jwt|jwt_require|ldap|oidc|pam|request|require)|access_by_lua(?:_block|_file)?|js_access)$/;

/** Requests that `return` in a scope, alone or inside an `if`, rejects before nginx looks at access rules. */
export function returnDenials(scope: Directive, context: AccessContext): Denial[] {
  const denials: Denial[] = [];
  for (const directive of scope.block!.children) {
    if (directive.name === 'return') {
      const status = errorStatus(directive);
      if (status !== undefined) denials.push({ when: TRUE, status });
      break;
    }
    if (directive.name !== 'if') continue;
    const status = directive.block?.children.filter((child) => child.name === 'return').map(errorStatus).find((code) => code !== undefined);
    if (status === undefined) continue;
    context.map(directive);
    directive.block!.children.filter((child) => child.name === 'return').forEach(context.map);
    denials.push({ when: bound(conditionTest(directive, context), 'upper'), status });
  }
  return denials.filter((denial) => denial.when !== FALSE);
}

/** Requests the access rules in force in a location, or in a server without locations, reject. */
export function accessDenials(scope: Directive, context: AccessContext): Denial[] {
  if (isPredicateLocation(scope)) {
    context.todo(scope, 'the variable of a predicate location is not evaluated; access is denied to every path it may match');
    return [{ when: TRUE, status: 403 }];
  }
  const children = scope.block!.children;
  const denials: Denial[] = [];
  const internal = enclosing(scope).flatMap((level) => level).find((directive) => directive.name === 'internal');
  if (internal) {
    context.map(internal);
    denials.push({ when: TRUE, status: 404 });
  }
  // A plain `return` answers before nginx checks access.
  if (!children.some((directive) => directive.name === 'return')) {
    denials.push({ when: rulesDenial(enclosing(scope), context, context.target === 'traefik'), status: 403 });
    for (const directive of children.filter((child) => child.name === 'limit_except' && child.block)) {
      const methods = directive.args.map((arg) => arg.value.toUpperCase());
      const allowed: Expr = textTest('method', `^(?:${[...methods, ...(methods.includes('GET') ? ['HEAD'] : [])].join('|')})$`, context);
      const denied = rulesDenial([directive.block!.children], context, false);
      context.map(directive);
      denials.push({ when: bound(and(not(allowed), denied), 'upper'), status: 403 });
    }
  }
  for (const nested of children.filter((child) => child.name === 'location' && child.block)) {
    const matches = locationTest(nested, context.target);
    for (const denial of [...returnDenials(nested, context), ...accessDenials(nested, context)]) {
      denials.push({ ...denial, when: bound(and(matches, denial.when), 'upper') });
    }
  }
  return denials.filter((denial) => denial.when !== FALSE);
}

/** The password file nginx checks in a scope, for targets that can read it. */
export function basicAuth(scope: Directive): { readonly directives: readonly Directive[]; readonly realm: string; readonly file?: string } | undefined {
  return basicAuthIn(enclosing(scope));
}

function basicAuthIn(levels: readonly (readonly Directive[])[]): ReturnType<typeof basicAuth> {
  const realm = nearest(levels, 'auth_basic')?.at(-1);
  if (!realm?.args[0] || realm.args[0].value === 'off') return undefined;
  const file = nearest(levels, 'auth_basic_user_file')?.at(-1);
  const path = file?.args[0]?.value;
  return { directives: file ? [realm, file] : [realm], realm: realm.args[0].value, file: path?.includes('$') ? undefined : path };
}

/** The paths a location covers, without looking at the other locations. */
export function locationTest(location: Directive, target: 'caddy' | 'traefik'): Expr {
  const args = location.args.map((arg) => arg.value);
  if (args[0]?.startsWith('@')) return FALSE;
  if (isPredicateLocation(location)) return UNKNOWN;
  if (args[0] === '~' || args[0] === '~*') return forTarget({ kind: 'path', pattern: `${args[0] === '~*' ? '(?i)' : ''}${args[1] ?? ''}` }, target);
  if (args[0] === '=') return { kind: 'path', pattern: `^${escapeRegex(args[1] ?? '/')}$` };
  const prefix = args[0] === '^~' ? args[1] : args[0];
  return !prefix || prefix === '/' ? TRUE : { kind: 'path', pattern: `^${escapeRegex(prefix)}` };
}

/** `location $variable`, which takes a request when the variable is neither empty nor `0`, whatever its path. */
export function isPredicateLocation(directive: Directive): boolean {
  return directive.name === 'location' && directive.args.length === 1 && directive.args[0].value.startsWith('$');
}

export function errorStatus(directive: Directive): number | undefined {
  const status = Number(directive.args[0]?.value);
  return status >= 400 && status <= 599 ? status : undefined;
}

/** The directives of a scope and of the blocks around it, innermost first. */
function enclosing(scope: Directive): (readonly Directive[])[] {
  const levels: (readonly Directive[])[] = [];
  for (let current: Directive | undefined = scope; current; current = current.parent) {
    // `internal` and `if` belong to the location they are written in; the rest is inherited.
    if (current.block) levels.push(current.block.children);
  }
  return levels;
}

/** nginx inherits a directive only when the inner level does not use it at all. */
function nearest(levels: readonly (readonly Directive[])[], ...names: readonly string[]): readonly Directive[] | undefined {
  return levels.map((level) => level.filter((directive) => names.includes(directive.name))).find((found) => found.length > 0);
}

/** `checksPassword`: the target asks for the password of `basicAuth` itself. */
function rulesDenial(levels: readonly (readonly Directive[])[], context: AccessContext, checksPassword: boolean): Expr {
  const addresses = nearest(levels, 'allow', 'deny') ?? [];
  let denied: Expr = FALSE;
  let allowed: Expr = FALSE;
  for (const directive of [...addresses].reverse()) {
    const matches = addressTest(directive, context);
    context.map(directive);
    denied = directive.name === 'deny' ? or(matches, denied) : and(not(matches), denied);
    allowed = directive.name === 'allow' ? or(matches, allowed) : and(not(matches), allowed);
  }

  let login = FALSE;
  const auth = basicAuthIn(levels);
  if (auth) {
    const reason = checksPassword
      ? auth.file ? undefined : 'no password file was found'
      : context.target === 'caddy' ? 'Caddy basic_auth needs inline bcrypt/argon2 hashes and cannot read a password file' : 'password for some methods only is not converted';
    auth.directives.forEach((directive) => reason ? context.todo(directive, `${reason}; ${DENIED}`) : context.map(directive));
    if (reason) login = TRUE;
  }
  for (const level of levels) {
    for (const directive of level) {
      if (!UNSUPPORTED_CHECKS.test(directive.name) || nearest(levels, directive.name)?.includes(directive) !== true) continue;
      if (directive.args[0]?.value === 'off') context.map(directive);
      else {
        context.todo(directive, `the check is not converted; ${DENIED}`);
        login = TRUE;
      }
    }
  }
  const certificate = nearest(levels, 'ssl_verify_client')?.at(-1);
  const needsCertificate = certificate?.args[0]?.value === 'on';
  if (needsCertificate) context.todo(certificate, `client certificates are not converted; ${DENIED}`);

  const satisfy = nearest(levels, 'satisfy')?.at(-1);
  const any = satisfy?.args[0]?.value === 'any';
  if (satisfy) context.map(satisfy);
  if (any && auth && login === FALSE && addresses.length > 0) context.todo(satisfy, 'the converted config requires both the address and the password');
  const rules = any && login === TRUE && addresses.length > 0 ? not(allowed) : or(denied, login);
  return bound(needsCertificate ? TRUE : rules, 'upper');
}

function addressTest(directive: Directive, context: AccessContext): Expr {
  const value = directive.args[0]?.value ?? '';
  if (value === 'all') return TRUE;
  if (value === 'unix:') return FALSE;
  const [address, prefix] = value.split('/');
  const version = isIP(address);
  if (!context.addressReplaced && version !== 0 && (prefix === undefined || (/^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128)))) {
    return { kind: 'ip', ranges: [value] };
  }
  context.todo(directive, `${context.addressReplaced ? 'the real_ip module replaces the client address' : 'address is not converted'}; ${DENIED}`);
  return UNKNOWN;
}

function textTest(subject: Subject, pattern: string, context: AccessContext): Expr {
  return forTarget({ kind: 'text', subject, pattern }, context.target);
}

function conditionTest(directive: Directive, context: AccessContext): Expr {
  const test = parseCondition(directive, context);
  if (!isExact(test)) {
    context.todo(directive, `condition is not converted; ${DENIED} whether it holds or not`);
  }
  return test;
}

export function parseCondition(directive: Directive, context: AccessContext): Expr {
  const tokens = directive.args.map((arg) => ({ value: arg.value, quoted: arg.quoted }));
  const first = tokens[0];
  const last = tokens.at(-1);
  if (!first || !last || first.quoted || last.quoted) return UNKNOWN;
  first.value = first.value.replace(/^\(/, '');
  last.value = last.value.replace(/\)$/, '');
  const words = tokens.filter((token) => token.quoted || token.value !== '').map((token) => token.value);
  if (words.length === 1) return variableTest(words[0], '^(?:[^0]|0.)', context);
  if (words.length !== 3) return UNKNOWN;
  const [variable, operator, raw] = words;
  const operand = raw === '$server_name' ? serverName(directive) : raw;
  if (operand === undefined) return UNKNOWN;
  switch (operator) {
    case '=':
    case '!=': {
      if (operand.includes('$')) return UNKNOWN;
      const equal = variable === '$remote_addr' && isIP(operand) !== 0 && !context.addressReplaced
        ? { kind: 'ip', ranges: [operand] } as const
        : variableTest(variable, `^${escapeRegex(operand)}$`, context);
      return operator === '=' ? equal : not(equal);
    }
    case '~': return variableTest(variable, operand, context);
    case '~*': return variableTest(variable, `(?i)${operand}`, context);
    case '!~': return not(variableTest(variable, operand, context));
    case '!~*': return not(variableTest(variable, `(?i)${operand}`, context));
    default: return UNKNOWN;
  }
}

function variableTest(name: string, pattern: string, context: AccessContext): Expr {
  if (name === '$uri' || name === '$document_uri') return forTarget({ kind: 'path', pattern }, context.target);
  // nginx lowercases $host.
  if (name === '$host') return textTest('host', pattern.startsWith('(?i)') ? pattern : `(?i)${pattern}`, context);
  const subjects: Readonly<Record<string, Subject>> = {
    $http_host: 'hostport',
    $request_method: 'method',
    $request_uri: 'orig_uri',
    $scheme: 'scheme',
    $args: 'query',
    $query_string: 'query',
  };
  const header = /^\$http_([a-z0-9_]+)$/.exec(name)?.[1];
  const subject = subjects[name] ?? (header ? `header:${header.split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join('-')}` as const : undefined);
  return subject ? textTest(subject, pattern, context) : UNKNOWN;
}

function serverName(directive: Directive): string | undefined {
  for (let current = directive.parent; current; current = current.parent) {
    if (current.name !== 'server') continue;
    const name = current.block?.children.find((child) => child.name === 'server_name')?.args[0]?.value;
    return name && !/^[~_]|[*$]/.test(name) ? name : undefined;
  }
  return undefined;
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
