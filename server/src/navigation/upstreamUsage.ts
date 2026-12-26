import { Range } from 'vscode-languageserver-types';
import { Directive, NginxDocument, Token } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { includePatternOf, isUpstreamName, PASS_DIRECTIVES, passHostOf, tokenRange, variableDefinitionToken } from './references';

export interface UpstreamReference {
  readonly uri: string;
  readonly name: string;
  readonly range: Range;
}

/** An address that builds the upstream name from text and variables: `http://app_$color`. */
export interface ComposedTarget {
  readonly uri: string;
  readonly token: Token;
  readonly host: string;
}

export interface UpstreamUsage {
  /** Names of the `upstream` blocks. */
  readonly defined: ReadonlySet<string>;
  readonly references: readonly UpstreamReference[];
  readonly composed: readonly ComposedTarget[];
}

/** Parsed files an `include` in the document brings in. */
export type IncludeResolver = (document: NginxDocument, pattern: string) => readonly NginxDocument[];

interface Value {
  readonly token: Token;
  readonly uri: string;
}

const VALUE_BLOCKS = new Set(['map', 'geo', 'split_clients']);
const VARIABLES = /\$(?:\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_]+))/g;

/**
 * Finds where documents that belong to one configuration use upstream names:
 * in `*_pass` directives, and in the values `set`, `map`, `geo` and
 * `split_clients` give to the variables a `*_pass` reads. A comparison
 * (`if ($backend = app)` or a `map $backend …` key) with such a value counts
 * too, because it stops matching when the value changes.
 */
export function upstreamUsage(documents: readonly NginxDocument[], resolveInclude: IncludeResolver = () => []): UpstreamUsage {
  const directives = documents.flatMap((document) => [...walkDirectives(document.directives)].map((directive) => ({ document, directive })));
  const defined = new Set(
    directives.filter(({ directive }) => directive.name === 'upstream' && directive.block && directive.args[0]).map(({ directive }) => directive.args[0].value)
  );
  const assigned = new Map<string, Value[]>();
  const entriesOf = new Map<Directive, Array<{ entry: Directive; uri: string }>>();
  const references = new Map<string, UpstreamReference>();
  const composed: ComposedTarget[] = [];

  for (const { document, directive } of directives) {
    const variable = variableDefinitionToken(directive)?.value.slice(1);
    if (!variable) continue;
    const values = assigned.get(variable) ?? [];
    assigned.set(variable, values);
    if (directive.name === 'set' && directive.args[1]) values.push({ token: directive.args[1], uri: document.uri });
    if (!VALUE_BLOCKS.has(directive.name)) continue;
    const entries = blockEntries(document, directive, resolveInclude);
    entriesOf.set(directive, entries);
    for (const { entry, uri } of entries) if (entry.args[0]) values.push({ token: entry.args[0], uri });
  }

  const addReference = (uri: string, token: Token, name: string, offset: number): void => {
    const range = tokenRange(token, offset, name.length);
    if (range) references.set(`${uri}#${range.start.line}:${range.start.character}`, { uri, name, range });
  };

  const targets: Value[] = directives
    .filter(({ directive }) => PASS_DIRECTIVES.has(directive.name) && directive.args[0])
    .map(({ document, directive }) => ({ token: directive.args[0], uri: document.uri }));
  const passed = new Set<string>();
  // `targets` grows while the values of the variables it reads are added.
  for (const { token, uri } of targets) {
    const { text: host, offset } = passHostOf(token);
    const variables = variablesOf(host);
    if (variables.length === 0) {
      if (isUpstreamName(host)) addReference(uri, token, host, offset);
    } else if (host.replace(VARIABLES, '') === '') {
      for (const variable of variables) {
        if (passed.has(variable)) continue;
        passed.add(variable);
        targets.push(...(assigned.get(variable) ?? []));
      }
    } else {
      composed.push({ uri, token, host });
      const prefix = host.slice(0, host.indexOf('$'));
      if (defined.has(prefix)) addReference(uri, token, prefix, offset);
    }
  }

  /** True when the config itself gives the variable this value, unlike `$host`, whose values come from the client. */
  const holds = (variable: string, name: string, seen = new Set<string>()): boolean => {
    if (seen.has(variable)) return false;
    seen.add(variable);
    return (assigned.get(variable) ?? []).some(({ token }) => {
      const host = passHostOf(token).text;
      return host === name || (host.replace(VARIABLES, '') === '' && variablesOf(host).some((source) => holds(source, name, seen)));
    });
  };
  const addComparison = (uri: string, variable: string | undefined, literal: Token): void => {
    const { text: name, offset } = passHostOf(literal);
    if (variable && passed.has(variable) && isUpstreamName(name) && holds(variable, name)) addReference(uri, literal, name, offset);
  };
  for (const { document, directive } of directives) {
    if (directive.name === 'if') {
      const comparison = comparisonOf(directive);
      if (comparison) addComparison(document.uri, comparison.variable, comparison.literal);
    }
    if (directive.name === 'map') {
      const source = onlyVariable(directive.args[0]?.value ?? '');
      for (const { entry, uri } of entriesOf.get(directive) ?? []) if (entry.args[0]) addComparison(uri, source, entry.nameToken);
    }
  }

  return { defined, references: [...references.values()], composed };
}

/** The composed target that may evaluate to the upstream, so renaming the upstream could leave it without a match. */
export function ambiguousTarget(usage: UpstreamUsage, name: string): ComposedTarget | undefined {
  return usage.composed.find(({ host }) => {
    if (!mayEqual(host, name)) return false;
    // `http://app$1` reads as `app` followed by a path, unless it can also name `app_v2`.
    return !(host.startsWith(`${name}$`) && [...usage.defined].every((other) => other === name || !mayEqual(host, other)));
  });
}

function mayEqual(host: string, name: string): boolean {
  const literals = host.replace(VARIABLES, '$').split('$');
  const last = literals.pop()!;
  let position = 0;
  for (const [index, literal] of literals.entries()) {
    const found = name.indexOf(literal, position);
    if (found === -1 || (index === 0 && found !== 0)) return false;
    position = found + literal.length;
  }
  return name.length - last.length >= position && name.endsWith(last);
}

function blockEntries(document: NginxDocument, block: Directive, resolveInclude: IncludeResolver): Array<{ entry: Directive; uri: string }> {
  return (block.block?.children ?? []).flatMap((entry) => {
    const include = includePatternOf(entry);
    if (include === undefined) return [{ entry, uri: document.uri }];
    return resolveInclude(document, include).flatMap((file) => file.directives.map((included) => ({ entry: included, uri: file.uri })));
  });
}

/** `if ($backend = app)`: nginx keeps the parentheses in the first and last arguments. */
function comparisonOf(directive: Directive): { variable: string | undefined; literal: Token } | undefined {
  const args = directive.args.map(withoutParentheses).filter((token) => token.text !== '');
  if (args.length !== 3 || !['=', '!='].includes(args[1].value)) return undefined;
  return { variable: onlyVariable(args[0].value), literal: args[2] };
}

function withoutParentheses(token: Token): Token {
  if (token.quoted || token.range.start.line !== token.range.end.line) return token;
  const open = token.text.startsWith('(') ? 1 : 0;
  const text = token.text.slice(open).replace(/\)$/, '');
  return { ...token, text, value: text, range: tokenRange(token, open, text.length)! };
}

function variablesOf(text: string): string[] {
  return [...text.matchAll(VARIABLES)].map((match) => match[1] ?? match[2]);
}

function onlyVariable(text: string): string | undefined {
  return text.replace(VARIABLES, '') === '' ? variablesOf(text)[0] : undefined;
}
