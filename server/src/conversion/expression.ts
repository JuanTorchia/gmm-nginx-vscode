import { isRe2Compatible, widenRegex } from './re2';

/** What a `text` test looks at, named after its Caddy placeholder. */
export type Subject = 'host' | 'hostport' | 'method' | 'orig_uri' | 'query' | 'scheme' | `header:${string}`;

/**
 * A test on the request. `between` stands for one the target cannot express: only its bounds are known,
 * `lower` holds for no request the real test rejects and `upper` for every request it accepts.
 */
export type Expr =
  | { readonly kind: 'const'; readonly value: boolean }
  | { readonly kind: 'between'; readonly lower: Expr; readonly upper: Expr }
  | { readonly kind: 'path'; readonly pattern: string }
  | { readonly kind: 'text'; readonly subject: Subject; readonly pattern: string }
  | { readonly kind: 'ip'; readonly ranges: readonly string[] }
  | { readonly kind: 'not'; readonly item: Expr }
  | { readonly kind: 'and' | 'or'; readonly items: readonly Expr[] };

export const TRUE: Expr = { kind: 'const', value: true };
export const FALSE: Expr = { kind: 'const', value: false };
export const UNKNOWN: Expr = { kind: 'between', lower: FALSE, upper: TRUE };

export function not(item: Expr): Expr {
  if (item.kind === 'const') return item.value ? FALSE : TRUE;
  if (item.kind === 'not') return item.item;
  if (item.kind === 'between') return { kind: 'between', lower: not(item.upper), upper: not(item.lower) };
  if (item.kind === 'and' || item.kind === 'or') return combine(item.kind === 'and' ? 'or' : 'and', item.items.map(not));
  return { kind: 'not', item };
}

export function and(...items: readonly Expr[]): Expr {
  return combine('and', items);
}

export function or(...items: readonly Expr[]): Expr {
  return combine('or', items);
}

function combine(kind: 'and' | 'or', items: readonly Expr[]): Expr {
  const absorbing = kind === 'or';
  const kept = new Map<string, Expr>();
  for (const item of items.flatMap((candidate) => candidate.kind === kind ? candidate.items : [candidate])) {
    if (item.kind === 'const') {
      if (item.value === absorbing) return item;
    } else {
      kept.set(JSON.stringify(item), item);
    }
  }
  const rest = [...kept.values()];
  if (rest.length === 0) return absorbing ? FALSE : TRUE;
  // Two unknown tests look alike without being the same one, so only exact ones cancel out.
  const contradicted = (item: Expr): boolean => isExact(item) && kept.has(JSON.stringify(not(item)));
  if (rest.some(contradicted)) return absorbing ? TRUE : FALSE;
  // `a && (!a || b)` is `a && b`, and `a || (!a && b)` is `a || b`.
  const reduced = rest.map((item) => {
    if (item.kind !== 'and' && item.kind !== 'or') return item;
    const members = item.items.filter((member) => !contradicted(member));
    return members.length === item.items.length ? item : combine(item.kind, members);
  });
  if (reduced.some((item, index) => item !== rest[index])) return combine(kind, reduced);
  return rest.length === 1 ? rest[0] : { kind, items: rest };
}

/** Replace every inexact test so the result accepts at least (`upper`) or at most (`lower`) what `expr` accepts. */
export function bound(expr: Expr, side: 'lower' | 'upper'): Expr {
  switch (expr.kind) {
    case 'between': return bound(expr[side], side);
    case 'and': return and(...expr.items.map((item) => bound(item, side)));
    case 'or': return or(...expr.items.map((item) => bound(item, side)));
    default: return expr;
  }
}

/** Settle the path tests of an exact expression for a path that is already known. */
export function withPath(expr: Expr, path: string): Expr {
  switch (expr.kind) {
    case 'path': {
      const noCase = expr.pattern.startsWith('(?i)');
      try {
        return new RegExp(expr.pattern.slice(noCase ? 4 : 0), noCase ? 'i' : '').test(path) ? TRUE : FALSE;
      } catch {
        return UNKNOWN;
      }
    }
    case 'not': return not(withPath(expr.item, path));
    case 'and': return and(...expr.items.map((item) => withPath(item, path)));
    case 'or': return or(...expr.items.map((item) => withPath(item, path)));
    default: return expr;
  }
}

export function isExact(expr: Expr): boolean {
  if (expr.kind === 'between') return false;
  if (expr.kind === 'not') return isExact(expr.item);
  return expr.kind === 'and' || expr.kind === 'or' ? expr.items.every(isExact) : true;
}

/** Limit a test to what the target can run: RE2 syntax without a backtick or text Caddy would read as a placeholder. */
export function forTarget(test: Extract<Expr, { kind: 'path' | 'text' }>, target: 'caddy' | 'traefik'): Expr {
  if (target === 'traefik' && test.kind === 'text' && traefikText(test.subject, test.pattern) === undefined) return UNKNOWN;
  const safe = (pattern: string): boolean => isRe2Compatible(pattern) && !/`|\{[A-Za-z]/.test(pattern);
  if (safe(test.pattern)) return test;
  const widened = widenRegex(test.pattern);
  return { kind: 'between', lower: FALSE, upper: widened !== undefined && safe(widened) ? { ...test, pattern: widened } : TRUE };
}

/** Render an exact expression in the CEL dialect of Caddy's `expression` matcher. */
export function caddyExpression(expr: Expr): string {
  switch (expr.kind) {
    case 'const': return String(expr.value);
    case 'path': return `path_regexp(${JSON.stringify(expr.pattern)})`;
    case 'text': return `${caddyPlaceholder(expr.subject)}.matches(${JSON.stringify(expr.pattern)})`;
    case 'ip': return `remote_ip(${expr.ranges.map((range) => JSON.stringify(range)).join(', ')})`;
    case 'not': return `!${caddyOperand(expr.item)}`;
    case 'and': return expr.items.map(caddyOperand).join(' && ');
    case 'or': return expr.items.map(caddyOperand).join(' || ');
    default: throw new Error(`Caddy cannot test ${expr.kind}.`);
  }
}

function caddyOperand(expr: Expr): string {
  const text = caddyExpression(expr);
  return expr.kind === 'and' || expr.kind === 'or' ? `(${text})` : text;
}

function caddyPlaceholder(subject: Subject): string {
  if (subject.startsWith('header:')) return `{http.request.header.${subject.slice(7)}}`;
  return subject === 'query' ? '{http.request.uri.query}' : `{http.request.${subject}}`;
}

/** Render an exact expression as a Traefik rule. */
export function traefikRule(expr: Expr): string {
  switch (expr.kind) {
    case 'path': return `PathRegexp(\`${expr.pattern}\`)`;
    case 'text': return traefikText(expr.subject, expr.pattern)!;
    case 'ip': return parenthesized(expr.ranges.map((range) => `ClientIP(\`${range}\`)`));
    case 'not': return `!${traefikRule(expr.item)}`;
    case 'and': return `(${expr.items.map(traefikRule).join(' && ')})`;
    case 'or': return parenthesized(expr.items.map(traefikRule));
    default: throw new Error(`Traefik cannot test ${expr.kind}.`);
  }
}

function traefikText(subject: Subject, pattern: string): string | undefined {
  if (subject === 'host') return `HostRegexp(\`${pattern}\`)`;
  if (subject === 'method') {
    const methods = /^\^(?:\((?:\?:)?([A-Z|]+)\)|([A-Z]+))\$$/.exec(pattern);
    return methods ? parenthesized((methods[1] ?? methods[2]).split('|').map((method) => `Method(\`${method}\`)`)) : undefined;
  }
  if (!subject.startsWith('header:')) return undefined;
  const name = subject.slice(7);
  const test = `HeaderRegexp(\`${name}\`, \`${pattern}\`)`;
  // nginx sees a missing header as an empty one.
  return matchesEmpty(pattern) ? `(${test} || !HeaderRegexp(\`${name}\`, \`.*\`))` : test;
}

function matchesEmpty(pattern: string): boolean {
  return withPath({ kind: 'path', pattern }, '') !== FALSE;
}

function parenthesized(rules: readonly string[]): string {
  return rules.length === 1 ? rules[0] : `(${rules.join(' || ')})`;
}
