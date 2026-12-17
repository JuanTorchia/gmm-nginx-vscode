import { InlayHint, InlayHintKind, MarkupKind, ParameterInformation, Position, Range, SignatureHelp } from 'vscode-languageserver-types';
import { Catalog, DirectiveVariant } from '../catalog/catalog';
import { ContextResolver, variantsForContext } from '../catalog/context';
import { enclosingBlock } from '../completion/completionProvider';
import { Directive, NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';

const PLACEHOLDER = /^\$?([a-z][a-z_]*)$/;

/**
 * Names of the leading required arguments of a syntax form: `rewrite regex
 * replacement [flag];` → `regex`, `replacement`. Stops at the first optional
 * part, keyword choice, `key=value` or repetition.
 */
export function positionalNames(syntax: string, name: string): string[] {
  const words = syntax.replace(/;$/, '').replace(/\{.*$/, '').trim().split(/\s+/);
  if (words[0] !== name) return [];
  const names: string[] = [];
  for (const word of words.slice(1)) {
    const match = PLACEHOLDER.exec(word.replace(/;$/, ''));
    if (!match) break;
    names.push(match[1]);
  }
  return names;
}

/** Parameter names that every variant valid here agrees on, so a hint is never wrong. */
function sharedNames(variants: readonly DirectiveVariant[], name: string): string[] {
  const forms = variants.flatMap((variant) => variant.syntax.map((syntax) => positionalNames(syntax, name)));
  if (forms.length === 0) return [];
  const shortest = Math.min(...forms.map((form) => form.length));
  const names: string[] = [];
  for (let i = 0; i < shortest; i++) {
    if (forms.some((form) => form[i] !== forms[0][i])) break;
    names.push(forms[0][i]);
  }
  return names;
}

/**
 * Parameter-name hints before the arguments of directives with two or more
 * positional parameters (`rewrite`, `add_header`, `proxy_set_header`, `map`, …).
 */
export function provideInlayHints(document: NginxDocument, catalog: Catalog, range: Range): InlayHint[] {
  const contexts = new ContextResolver(catalog, document);
  const hints: InlayHint[] = [];
  for (const directive of walkDirectives(document.directives)) {
    if (directive.range.end.line < range.start.line || directive.range.start.line > range.end.line) continue;
    const where = contexts.contextOf(directive);
    if (where.opaque || directive.args.length < 2) continue;
    const names = sharedNames(variantsForContext(catalog.get(directive.name), where), directive.name);
    if (names.length < 2) continue;
    directive.args.slice(0, names.length).forEach((arg, index) => {
      hints.push({ position: arg.range.start, label: `${names[index]}:`, kind: InlayHintKind.Parameter, paddingRight: true });
    });
  }
  return hints;
}

/** Syntax of the directive being typed, with the argument under the cursor highlighted. */
export function provideSignatureHelp(document: NginxDocument, catalog: Catalog, position: Position, linePrefix: string): SignatureHelp | null {
  const contexts = new ContextResolver(catalog, document);
  const enclosing = enclosingBlock(document.directives, position);
  if (contexts.contextInside(enclosing).opaque) return null;
  const statement = linePrefix.slice(Math.max(...[';', '{', '}'].map((ch) => linePrefix.lastIndexOf(ch))) + 1).trimStart();
  const words = statement.split(/\s+/);
  if (words.length < 2) return null;
  const name = words[0];
  const directive = findDirective(document, position);
  const where = directive ? contexts.contextOf(directive) : contexts.contextInside(enclosing);
  const all = catalog.get(name);
  const variants = where ? variantsForContext(all, where) : all;
  const shown = variants.length > 0 ? variants : all;
  if (shown.length === 0) return null;
  const signatures = shown.flatMap((variant) =>
    variant.syntax.map((syntax) => {
      const names = positionalNames(syntax, name);
      const label = syntax;
      const parameters: ParameterInformation[] = [];
      let from = name.length;
      for (const parameter of names) {
        const start = label.indexOf(parameter, from);
        if (start === -1) break;
        parameters.push({ label: [start, start + parameter.length] });
        from = start + parameter.length;
      }
      return { label, parameters, documentation: { kind: MarkupKind.Markdown, value: `[${variant.module}](${variant.url})` } };
    })
  );
  return { signatures, activeSignature: 0, activeParameter: words.length - 2 };
}

function findDirective(document: NginxDocument, position: Position): Directive | undefined {
  let found: Directive | undefined;
  for (const directive of walkDirectives(document.directives)) {
    const { start, end } = directive.range;
    if (start.line <= position.line && end.line >= position.line) found = directive;
  }
  return found;
}
