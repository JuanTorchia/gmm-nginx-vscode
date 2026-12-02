import { DocumentSymbol, SymbolKind } from 'vscode-languageserver-types';
import { Directive, NginxDocument } from '../parser/ast';

/** Outline: every block (http, server, location, upstream, …) with a readable label. */
export function provideSymbols(document: NginxDocument): DocumentSymbol[] {
  return toSymbols(document.directives);
}

function toSymbols(directives: readonly Directive[]): DocumentSymbol[] {
  return directives.filter((directive) => directive.block).map(toSymbol);
}

function toSymbol(directive: Directive): DocumentSymbol {
  return {
    name: label(directive),
    detail: detail(directive),
    kind: kindOf(directive.name),
    range: directive.range,
    selectionRange: directive.nameToken.range,
    children: directive.block?.raw ? [] : toSymbols(directive.block!.children),
  };
}

function label(directive: Directive): string {
  const args = directive.args.map((arg) => arg.text).join(' ');
  return args ? `${directive.name} ${args}` : directive.name;
}

function detail(directive: Directive): string | undefined {
  if (directive.name !== 'server') return undefined;
  const children = directive.block?.children ?? [];
  const names = children.find((child) => child.name === 'server_name')?.args.map((arg) => arg.value);
  const listens = children.filter((child) => child.name === 'listen').map((child) => child.args[0]?.value);
  const parts = [names?.join(' '), listens.length > 0 ? `listen ${listens.join(', ')}` : undefined].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function kindOf(name: string): SymbolKind {
  switch (name) {
    case 'http':
    case 'stream':
    case 'mail':
    case 'events':
      return SymbolKind.Namespace;
    case 'server':
      return SymbolKind.Class;
    case 'location':
      return SymbolKind.Method;
    case 'upstream':
      return SymbolKind.Interface;
    case 'map':
    case 'geo':
    case 'split_clients':
    case 'types':
      return SymbolKind.Enum;
    default:
      return SymbolKind.Object;
  }
}
