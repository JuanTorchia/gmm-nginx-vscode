import { Directive } from '../../parser/ast';
import { isJinjaTemplate, walkDirectives } from '../../parser/parser';
import { LocationMatch, parseLocation } from '../location';
import { Codes, diagnostic, Rule } from './shared';

/** A `location` inside another one must be able to match what the outer one lets through. */
export const nestedLocationRule: Rule = ({ document, contexts }) => {
  if (document.errors.length > 0 || isJinjaTemplate(document.uri)) return [];
  return [...walkDirectives(document.directives)].flatMap((directive) => {
    if (directive.name !== 'location' || directive.parent?.name !== 'location' || contexts.contextOf(directive).opaque) return [];
    const message = nestingProblem(directive, directive.parent);
    return message ? [diagnostic(directive.args[directive.args.length - 1].range, message, Codes.nestedLocation)] : [];
  });
};

function nestingProblem(directive: Directive, parent: Directive): string | undefined {
  const inner = parseLocation(directive);
  const outer = parseLocation(parent);
  if (!inner || !outer) return undefined;
  if (outer.kind === 'exact') return `Location "${inner.name}" cannot be inside the exact location "${outer.name}".`;
  if (outer.kind === 'named') return `Location "${inner.name}" cannot be inside the named location "${outer.name}".`;
  if (inner.kind === 'named') return `Named location "${inner.name}" can be on the server level only.`;
  if (inner.kind === 'regex' || startsWith(inner, outer)) return undefined;
  return outer.kind === 'regex'
    ? `Location "${inner.name}" is outside location "${outer.name}": only a regular expression location can go inside a regular expression location.`
    : `Location "${inner.name}" is outside location "${outer.name}": a nested location must start with the path of the outer one.`;
}

/** nginx ignores case here on macOS and Windows, so a difference in case alone is not reported. */
function startsWith(inner: LocationMatch, outer: LocationMatch): boolean {
  return inner.name.toLowerCase().startsWith(outer.name.toLowerCase());
}
