import { pathToFileURL } from 'url';
import { Location, Position, TextEdit, WorkspaceEdit } from 'vscode-languageserver-types';
import { NginxDocument } from '../parser/ast';
import { parseNginx } from '../parser/parser';
import { uriToPath } from './pathResolver';
import { symbolAt, SymbolKind, SymbolOccurrence, symbolOccurrences } from './symbols';
import { nginxFilesIn, readNginxFile } from './upstreamIndex';

export interface SymbolSearch {
  /** Parsed open documents, which win over their files on disk. */
  readonly openDocuments: ReadonlyMap<string, NginxDocument>;
  readonly workspaceRoots: readonly string[];
}

interface Found extends SymbolOccurrence {
  readonly uri: string;
}

/**
 * Occurrences of a name across the documents it can be used from. Named
 * locations belong to one file; upstreams and variables are shared by every
 * file nginx loads, so the workspace is searched too.
 */
function occurrencesOf(kind: SymbolKind, name: string, document: NginxDocument, search: SymbolSearch): Found[] {
  const documents = kind === 'location' ? [document] : workspaceDocuments(document, search);
  return documents.flatMap((doc) =>
    symbolOccurrences(doc)
      .filter((o) => o.kind === kind && o.name === name)
      .map((o) => ({ ...o, uri: doc.uri }))
  );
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
  const symbol = symbolAt(document, position);
  if (!symbol) return [];
  return occurrencesOf(symbol.kind, symbol.name, document, search)
    .filter((o) => includeDeclaration || !o.definition)
    .map((o) => ({ uri: o.uri, range: o.range }));
}

/** Definitions of the variable under the cursor (`set`, `map`, `geo`, …). */
export function provideVariableDefinition(document: NginxDocument, position: Position, search: SymbolSearch): Location[] {
  const symbol = symbolAt(document, position);
  if (symbol?.kind !== 'variable') return [];
  return occurrencesOf('variable', symbol.name, document, search)
    .filter((o) => o.definition)
    .map((o) => ({ uri: o.uri, range: o.range }));
}

/** Rename is offered for names the config defines; built-in variables such as `$host` cannot be renamed. */
export function prepareRename(
  document: NginxDocument,
  position: Position,
  search: SymbolSearch
): { range: SymbolOccurrence['range']; placeholder: string } | undefined {
  const symbol = symbolAt(document, position);
  if (!symbol) return undefined;
  if (!occurrencesOf(symbol.kind, symbol.name, document, search).some((o) => o.definition)) return undefined;
  return { range: symbol.range, placeholder: symbol.name };
}

const VALID_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const VALID_VARIABLE = /^[A-Za-z0-9_]+$/;

export function provideRename(document: NginxDocument, position: Position, newName: string, search: SymbolSearch): WorkspaceEdit | undefined {
  const symbol = symbolAt(document, position);
  const name = newName.replace(/^[$@]/, '');
  if (!symbol || !(symbol.kind === 'variable' ? VALID_VARIABLE : VALID_NAME).test(name)) return undefined;
  const occurrences = occurrencesOf(symbol.kind, symbol.name, document, search);
  if (!occurrences.some((o) => o.definition)) return undefined;
  const changes: Record<string, TextEdit[]> = {};
  for (const o of occurrences) (changes[o.uri] ??= []).push({ range: o.range, newText: name });
  return { changes };
}
