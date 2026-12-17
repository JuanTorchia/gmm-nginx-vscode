import { Hover, MarkupKind, Position } from 'vscode-languageserver-types';
import { Catalog, DirectiveVariant } from '../catalog/catalog';
import { ContextResolver, variantsForContext } from '../catalog/context';
import { NginxDocument } from '../parser/ast';
import { contains, directiveAt } from '../parser/parser';
import { renderVariable, variableDocs } from '../catalog/variables';
import { symbolAt, symbolOccurrences } from '../navigation/symbols';

/** Documentation for the directive name under the cursor, taken from nginx.org. */
export function provideHover(document: NginxDocument, catalog: Catalog, position: Position): Hover | null {
  const variable = provideVariableHover(document, position);
  if (variable) return variable;
  const directive = directiveAt(document.directives, position.line, position.character);
  if (!directive || !contains(directive.nameToken.range, position.line, position.character)) return null;
  const variants = catalog.get(directive.name);
  if (variants.length === 0) return null;
  const inContext = variantsForContext(variants, new ContextResolver(catalog, document).contextOf(directive));
  const shown = inContext.length > 0 ? inContext : variants;
  return {
    contents: { kind: MarkupKind.Markdown, value: shown.map(renderVariant).join('\n\n---\n\n') },
    range: directive.nameToken.range,
  };
}

/** Markdown documentation for one directive variant (shared with completion). */
export function renderVariant(variant: DirectiveVariant): string {
  const lines = ['```nginx', ...variant.syntax, '```'];
  lines.push('', `**Default:** ${variant.default.length > 0 ? variant.default.map((d) => `\`${d}\``).join(', ') : '—'}  `);
  lines.push(`**Context:** ${variant.contexts.map((c) => `\`${c}\``).join(', ')}  `);
  const badges = [
    variant.since ? `since ${variant.since}` : undefined,
    variant.commercial ? 'NGINX Plus only' : undefined,
    variant.thirdParty ? 'OpenResty' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  lines.push(`**Module:** [${variant.module}](${variant.url})${badges ? ` · ${badges}` : ''}`);
  if (variant.description) lines.push('', variant.description);
  return lines.join('\n');
}

/** Built-in variables show their nginx.org documentation; user-defined ones show where they are set. */
function provideVariableHover(document: NginxDocument, position: Position): Hover | null {
  const symbol = symbolAt(document, position);
  if (symbol?.kind !== 'variable') return null;
  const definitions = symbolOccurrences(document).filter((o) => o.kind === 'variable' && o.name === symbol.name && o.definition);
  if (definitions.length > 0) {
    const lines = definitions.map((d) => `- line ${d.range.start.line + 1}`);
    return { contents: { kind: MarkupKind.Markdown, value: [`\`$${symbol.name}\` is set in this file:`, ...lines].join('\n') }, range: symbol.range };
  }
  const docs = variableDocs(symbol.name);
  if (docs.length === 0) return null;
  return { contents: { kind: MarkupKind.Markdown, value: docs.map(renderVariable).join('\n\n---\n\n') }, range: symbol.range };
}
