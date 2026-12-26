import * as path from 'path';
import { pathToFileURL } from 'url';
import { LSPErrorCodes, ResponseError } from 'vscode-languageserver/node';
import { Location, Position, TextEdit, WorkspaceEdit } from 'vscode-languageserver-types';
import { NginxDocument } from '../parser/ast';
import { parseNginx } from '../parser/parser';
import { createPathResolver, uriToPath } from './pathResolver';
import { containsInclusive, symbolAt, SymbolOccurrence, symbolOccurrences } from './symbols';
import { nginxFilesIn, readNginxFile } from './upstreamIndex';
import { ambiguousTarget, IncludeResolver, UpstreamUsage, upstreamUsage } from './upstreamUsage';
import { isInsideWorkspace } from './workspaceFiles';

export interface SymbolSearch {
  /** Parsed open documents, which win over their files on disk. */
  readonly openDocuments: ReadonlyMap<string, NginxDocument>;
  readonly workspaceRoots: readonly string[];
}

interface Found extends SymbolOccurrence {
  readonly uri: string;
}

interface SymbolLookup {
  readonly symbol: SymbolOccurrence;
  readonly occurrences: readonly Found[];
  /** Set for upstreams. */
  readonly usage?: UpstreamUsage;
}

/**
 * The name under the cursor and its occurrences across the documents it can be
 * used from. Named locations belong to one file; upstreams and variables are
 * shared by every file nginx loads, so the workspace is searched too.
 */
function lookup(document: NginxDocument, position: Position, search: SymbolSearch): SymbolLookup | undefined {
  const local = symbolAt(document, position);
  const occurrencesIn = (documents: readonly NginxDocument[], symbol: SymbolOccurrence): Found[] =>
    documents.flatMap((doc) =>
      symbolOccurrences(doc)
        .filter((o) => o.kind === symbol.kind && o.name === symbol.name)
        .map((o) => ({ ...o, uri: doc.uri }))
    );
  if (local?.kind === 'location') return { symbol: local, occurrences: occurrencesIn([document], local) };
  const documents = workspaceDocuments(document, search);
  if (local?.kind === 'variable') return { symbol: local, occurrences: occurrencesIn(documents, local) };

  const usage = upstreamUsage(documents, includeResolver(documents, search));
  // The variable that holds the name may reach its proxy_pass in another file.
  const used = usage.references.find((o) => o.uri === document.uri && containsInclusive(o.range, position));
  const symbol = local ?? (used && { kind: 'upstream', name: used.name, range: used.range, definition: false });
  if (!symbol) return undefined;
  const definitions = occurrencesIn(documents, symbol).filter((o) => o.definition);
  const references = usage.references.filter((o) => o.name === symbol.name).map((o): Found => ({ ...o, kind: 'upstream', definition: false }));
  return { symbol, occurrences: [...definitions, ...references], usage };
}

/** Files a `map` or `geo` includes often have names of their own, such as `tenants.map`. */
function includeResolver(documents: readonly NginxDocument[], search: SymbolSearch): IncludeResolver {
  const known = new Map<string, NginxDocument | undefined>(documents.map((doc) => [uriToPath(doc.uri) ?? doc.uri, doc]));
  return (document, pattern) =>
    (createPathResolver(document.uri, search.workspaceRoots)?.resolve(pattern) ?? []).flatMap((file) => {
      if (!known.has(file)) {
        const text = isInsideWorkspace(file, search.workspaceRoots) ? readNginxFile(file) : undefined;
        known.set(file, text === undefined ? undefined : parseNginx(text, pathToFileURL(file).toString()));
      }
      return known.get(file) ?? [];
    });
}

function workspaceDocuments(current: NginxDocument, search: SymbolSearch): NginxDocument[] {
  const documents = new Map<string, NginxDocument>([[current.uri, current]]);
  for (const [uri, doc] of search.openDocuments) documents.set(uri, doc);
  const seenPaths = new Set([...documents.keys()].map(uriToPath).filter((p): p is string => p !== undefined));
  for (const file of nginxFilesIn(search.workspaceRoots)) {
    if (seenPaths.has(file)) continue;
    const text = readNginxFile(file);
    if (text !== undefined) documents.set(pathToFileURL(file).toString(), parseNginx(text, pathToFileURL(file).toString()));
  }
  return [...documents.values()];
}

export function provideReferences(
  document: NginxDocument,
  position: Position,
  includeDeclaration: boolean,
  search: SymbolSearch
): Location[] {
  return (lookup(document, position, search)?.occurrences ?? [])
    .filter((o) => includeDeclaration || !o.definition)
    .map((o) => ({ uri: o.uri, range: o.range }));
}

/** Definitions of the variable under the cursor (`set`, `map`, `geo`, …). */
export function provideVariableDefinition(document: NginxDocument, position: Position, search: SymbolSearch): Location[] {
  if (symbolAt(document, position)?.kind !== 'variable') return [];
  return (lookup(document, position, search)?.occurrences ?? [])
    .filter((o) => o.definition)
    .map((o) => ({ uri: o.uri, range: o.range }));
}

/** Rename is offered for names the config defines; built-in variables such as `$host` cannot be renamed. */
export function prepareRename(
  document: NginxDocument,
  position: Position,
  search: SymbolSearch
): { range: SymbolOccurrence['range']; placeholder: string } | undefined {
  const found = lookup(document, position, search);
  if (!found?.occurrences.some((o) => o.definition)) return undefined;
  return { range: found.symbol.range, placeholder: found.symbol.name };
}

const VALID_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const VALID_VARIABLE = /^[A-Za-z0-9_]+$/;

export function provideRename(document: NginxDocument, position: Position, newName: string, search: SymbolSearch): WorkspaceEdit | undefined {
  const found = lookup(document, position, search);
  const name = newName.replace(/^[$@]/, '');
  if (!found || !(found.symbol.kind === 'variable' ? VALID_VARIABLE : VALID_NAME).test(name)) return undefined;
  if (!found.occurrences.some((o) => o.definition)) return undefined;
  if (found.usage) rejectAmbiguousRename(found.symbol.name, found.usage);
  const changes: Record<string, TextEdit[]> = {};
  for (const o of found.occurrences) (changes[o.uri] ??= []).push({ range: o.range, newText: name });
  return { changes };
}

/** `proxy_pass http://app_$color` still passes `nginx -t` when `app_blue` is renamed, but every request gets a 502. */
function rejectAmbiguousRename(name: string, usage: UpstreamUsage): void {
  const target = ambiguousTarget(usage, name);
  if (!target) return;
  const where = `${path.basename(uriToPath(target.uri) ?? target.uri)}:${target.token.range.start.line + 1}`;
  throw new ResponseError(
    LSPErrorCodes.RequestFailed,
    `Cannot rename upstream "${name}": ${where} builds the upstream name from variables (${target.token.text}) and may refer to it.`
  );
}
