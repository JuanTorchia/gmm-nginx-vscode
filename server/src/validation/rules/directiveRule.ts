import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { Arity } from '../../catalog/syntax';
import { DirectiveContext, variantsForContext } from '../../catalog/context';
import { DirectiveVariant } from '../../catalog/catalog';
import { suggestDirectiveName } from '../../catalog/directiveSuggestion';
import { Directive } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { isThirdPartyDirective } from '../thirdParty';
import { Codes, diagnostic, Rule, RuleContext, withQuickFix } from './shared';

/**
 * Checks every directive against the catalog the way `nginx -t` does:
 * known name, allowed in this context, argument count, and `{ }` vs `;`.
 */
export const directiveRule: Rule = (context) => {
  const diagnostics: Diagnostic[] = [];
  for (const directive of walkDirectives(context.document.directives)) {
    const where = context.contexts.contextOf(directive);
    if (where.opaque) continue;
    const found = checkDirective(context, directive, where);
    if (found) diagnostics.push(found);
  }
  return diagnostics;
};

function checkDirective(context: RuleContext, directive: Directive, where: DirectiveContext): Diagnostic | undefined {
  const { catalog, options } = context;
  const range = directive.nameToken.range;
  const variants = catalog.get(directive.name);

  if (variants.length === 0) {
    if (!options.unknownDirectives || !directive.terminated) return undefined;
    if (options.ignoredDirectives.includes(directive.name) || isThirdPartyDirective(directive.name)) return undefined;
    const suggestion = suggestDirectiveName(catalog, directive.name, where, options.nginxVersion);
    const unknown = diagnostic(
      range,
      `Unknown directive "${directive.name}".${suggestion ? ` Did you mean "${suggestion}"?` : ''} It is not part of nginx or its official modules; if it comes from a third-party module, add it to "nginx.validate.ignoredDirectives".`,
      Codes.unknownDirective,
      DiagnosticSeverity.Warning
    );
    return suggestion
      ? withQuickFix(unknown, { title: `Replace with "${suggestion}"`, range, newText: suggestion })
      : unknown;
  }

  const allowed = variantsForContext(variants, where);
  if (allowed.length === 0) {
    return diagnostic(
      range,
      `"${directive.name}" directive is not allowed here (${describeContext(where)}). Allowed in: ${describeAllowed(variants)}.`,
      Codes.notAllowedHere
    );
  }
  if (!directive.terminated) return undefined;

  const isBlock = allowed.some((variant) => variant.block);
  const isSimple = allowed.some((variant) => !variant.block);
  if (directive.block && !isBlock) {
    return diagnostic(range, `"${directive.name}" directive is not terminated by ";" — it does not take a { } block.`, Codes.unexpectedBlock);
  }
  if (!directive.block && !isSimple) {
    return diagnostic(range, `"${directive.name}" directive has no opening "{".`, Codes.missingBlock);
  }

  if (directive.name === 'if') return undefined;
  const shapes = allowed.filter((variant) => variant.block === Boolean(directive.block));
  const arity = combine(shapes.length > 0 ? shapes : allowed);
  const count = directive.args.length;
  if (count < arity.min || count > arity.max) {
    return diagnostic(
      range,
      `Invalid number of arguments in "${directive.name}" directive: got ${count}, expected ${describeArity(arity)}. Syntax: ${allowed[0].syntax.join(' | ')}`,
      Codes.argumentCount
    );
  }
  return undefined;
}

function combine(variants: readonly DirectiveVariant[]): Arity {
  return {
    min: Math.min(...variants.map((variant) => variant.arity.min)),
    max: Math.max(...variants.map((variant) => variant.arity.max)),
  };
}

function describeArity({ min, max }: Arity): string {
  if (max === Infinity) return `at least ${min}`;
  if (min === max) return `${min}`;
  return `${min} to ${max}`;
}

function describeContext(where: DirectiveContext): string {
  if (where.names.includes('main')) return 'in the main context';
  return `inside ${where.family !== 'main' && where.names[0] !== where.family ? `${where.family} ` : ''}"${where.names[0]}"`;
}

function describeAllowed(variants: readonly DirectiveVariant[]): string {
  const labels = new Set<string>();
  for (const variant of variants) {
    for (const name of variant.contexts) {
      const prefix = variant.family !== 'main' && name !== variant.family && name !== 'main' ? `${variant.family} ` : '';
      labels.add(`${prefix}${name}`);
    }
  }
  return [...labels].join(', ');
}
