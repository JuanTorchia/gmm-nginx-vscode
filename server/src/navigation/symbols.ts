import { Position, Range } from 'vscode-languageserver-types';
import { NginxDocument, Token } from '../parser/ast';
import { contains, walkDirectives } from '../parser/parser';
import { tokenRange, variableDefinitionToken } from './references';
import { upstreamUsage } from './upstreamUsage';

/** Names a config defines and refers to: `upstream app`, `location @fallback`, `set $v` / `map … $v`. */
export type SymbolKind = 'upstream' | 'location' | 'variable';

export interface SymbolOccurrence {
  readonly kind: SymbolKind;
  /** Without the `$` or `@` sigil. */
  readonly name: string;
  /** The name only, without the sigil or `${…}` braces, so a rename replaces exactly this range. */
  readonly range: Range;
  readonly definition: boolean;
}

const VARIABLE = /\$(?:\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_]+))/g;

/** Every definition of and reference to a user-defined name in the document. */
export function symbolOccurrences(document: NginxDocument): SymbolOccurrence[] {
  const occurrences: SymbolOccurrence[] = [];
  for (const directive of walkDirectives(document.directives)) {
    const definition = variableDefinitionToken(directive);
    for (const token of directive.args) {
      occurrences.push(...variablesIn(token, token === definition));
    }
    // map/geo/split_clients entries are opaque blocks; their keys can hold variables too.
    if (directive.parent && ['map', 'geo', 'split_clients'].includes(directive.parent.name)) {
      occurrences.push(...variablesIn(directive.nameToken, false));
    }
    if (directive.name === 'upstream' && directive.block && directive.args[0]) {
      occurrences.push({ kind: 'upstream', name: directive.args[0].value, range: valueRange(directive.args[0]), definition: true });
    }
    for (const [index, token] of directive.args.entries()) {
      if (!token.value.startsWith('@') || token.value.length < 2) continue;
      const isDefinition = directive.name === 'location' && index === 0 && directive.args.length === 1 && Boolean(directive.block);
      const range = substringRange(token, token.value.slice(1));
      if (range) occurrences.push({ kind: 'location', name: token.value.slice(1), range, definition: isDefinition });
    }
  }
  for (const { name, range } of upstreamUsage([document]).references) {
    occurrences.push({ kind: 'upstream', name, range, definition: false });
  }
  return occurrences;
}

/** The occurrence under the cursor. */
export function symbolAt(document: NginxDocument, position: Position): SymbolOccurrence | undefined {
  return symbolOccurrences(document).find((o) => containsInclusive(o.range, position));
}

export function containsInclusive(range: Range, position: Position): boolean {
  if (contains(range, position.line, position.character)) return true;
  return range.end.line === position.line && range.end.character === position.character;
}

function variablesIn(token: Token, definition: boolean): SymbolOccurrence[] {
  if (token.range.start.line !== token.range.end.line || !token.text.includes('$')) return [];
  const occurrences: SymbolOccurrence[] = [];
  for (const match of token.text.matchAll(VARIABLE)) {
    const name = match[1] ?? match[2];
    const offset = match.index + match[0].indexOf(name);
    const start = token.range.start.character + offset;
    occurrences.push({
      kind: 'variable',
      name,
      range: { start: { line: token.range.start.line, character: start }, end: { line: token.range.start.line, character: start + name.length } },
      definition,
    });
  }
  return occurrences;
}

/** Range of the value of a token (inside its quotes). */
function valueRange(token: Token): Range {
  return substringRange(token, token.value) ?? token.range;
}

function substringRange(token: Token, text: string): Range | undefined {
  const offset = token.text.indexOf(text);
  return offset === -1 ? undefined : tokenRange(token, offset, text.length);
}
