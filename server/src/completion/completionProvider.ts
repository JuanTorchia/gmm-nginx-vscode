import {
  CompletionItem,
  CompletionItemKind,
  InsertTextFormat,
  MarkupKind,
  Position,
} from 'vscode-languageserver-types';
import { Catalog, DirectiveVariant } from '../catalog/catalog';
import { ContextResolver, DirectiveContext, variantsForContext } from '../catalog/context';
import { renderVariant } from '../hover/hoverProvider';
import { Directive, NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';

const DIRECTIVE_START = /(?:^|[;{}])\s*([A-Za-z0-9_]*)$/;
const PASS_DIRECTIVES = new Set(['proxy_pass', 'fastcgi_pass', 'uwsgi_pass', 'scgi_pass', 'grpc_pass', 'memcached_pass']);

/**
 * Directive names valid in the block around the cursor, or, after a directive
 * name, its keyword values (`on`/`off`, …) and the upstreams it can point to.
 */
export function provideCompletions(
  document: NginxDocument,
  catalog: Catalog,
  position: Position,
  linePrefix: string
): CompletionItem[] {
  const resolver = new ContextResolver(catalog, document);
  const context = resolver.contextInside(enclosingBlock(document.directives, position));
  if (context.opaque) return [];

  if (DIRECTIVE_START.test(linePrefix)) return directiveItems(catalog, context);
  const name = directiveBeingWritten(linePrefix);
  return name ? valueItems(document, catalog, context, name) : [];
}

/** The directive name of the statement the cursor is in, once at least one argument has started. */
function directiveBeingWritten(linePrefix: string): string | undefined {
  const statement = linePrefix.slice(Math.max(...[';', '{', '}'].map((ch) => linePrefix.lastIndexOf(ch))) + 1);
  const words = statement.trimStart().split(/\s+/);
  return words.length >= 2 && /^[A-Za-z0-9_]+$/.test(words[0]) ? words[0] : undefined;
}

function directiveItems(catalog: Catalog, context: DirectiveContext): CompletionItem[] {
  const items: CompletionItem[] = [];
  for (const [name, variants] of catalog.all()) {
    const allowed = variantsForContext(variants, context);
    if (allowed.length === 0) continue;
    const primary = allowed[0];
    const plusOnly = allowed.every((variant) => variant.commercial);
    items.push({
      label: name,
      kind: primary.block ? CompletionItemKind.Module : CompletionItemKind.Property,
      detail: `${primary.syntax[0] ?? name}${plusOnly ? '  (NGINX Plus)' : ''}`,
      documentation: { kind: MarkupKind.Markdown, value: renderVariant(primary) },
      insertText: snippetFor(name, allowed),
      insertTextFormat: InsertTextFormat.Snippet,
      sortText: `${plusOnly ? '1' : '0'}${name}`,
    });
  }
  return items;
}

function snippetFor(name: string, variants: readonly DirectiveVariant[]): string {
  const primary = variants[0];
  if (primary.block) return primary.arity.max === 0 ? `${name} {\n\t$0\n}` : `${name} $1 {\n\t$0\n}`;
  if (primary.choices && variants.length === 1) return `${name} \${1|${primary.choices.join(',')}|};`;
  return primary.arity.max === 0 ? `${name};` : `${name} $1;`;
}

function valueItems(
  document: NginxDocument,
  catalog: Catalog,
  context: DirectiveContext,
  name: string
): CompletionItem[] {
  const allowed = variantsForContext(catalog.get(name), context);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  for (const variant of allowed) {
    for (const choice of variant.choices ?? []) {
      if (seen.has(choice)) continue;
      seen.add(choice);
      items.push({ label: choice, kind: CompletionItemKind.EnumMember, detail: variant.syntax[0] });
    }
  }
  if (PASS_DIRECTIVES.has(name)) {
    const scheme = name === 'proxy_pass' && context.family === 'http' ? 'http://' : name === 'grpc_pass' ? 'grpc://' : '';
    for (const upstream of upstreamNames(document)) {
      items.push({
        label: `${scheme}${upstream}`,
        kind: CompletionItemKind.Reference,
        detail: `upstream ${upstream}`,
      });
    }
  }
  return items;
}

function upstreamNames(document: NginxDocument): string[] {
  return [...walkDirectives(document.directives)]
    .filter((directive) => directive.name === 'upstream' && directive.block && directive.args[0])
    .map((directive) => directive.args[0].value);
}

/** The innermost block whose braces surround the position. */
export function enclosingBlock(directives: readonly Directive[], position: Position): Directive | undefined {
  for (const directive of directives) {
    const block = directive.block;
    if (!block) continue;
    if (!isAfter(position, block.openRange.end)) continue;
    if (block.closeRange && !isAfter(block.closeRange.start, position)) continue;
    return (block.raw ? undefined : enclosingBlock(block.children, position)) ?? directive;
  }
  return undefined;
}

function isAfter(a: Position, b: Position): boolean {
  return a.line > b.line || (a.line === b.line && a.character >= b.character);
}
