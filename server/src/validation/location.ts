import { Directive } from '../parser/ast';

export type LocationKind = 'exact' | 'prefix' | 'regex' | 'named';

export interface LocationMatch {
  readonly kind: LocationKind;
  /** The URI, regular expression or `@name`, without its modifier. */
  readonly name: string;
}

/**
 * Reads the arguments of a `location` the way `ngx_http_core_location` does; the
 * modifier may be glued to the URI (`location =/status`). Undefined for forms that
 * depend on a variable: a predicate location (nginx 1.31.5+) or a template placeholder.
 */
export function parseLocation(directive: Directive): LocationMatch | undefined {
  const values = directive.args.map((arg) => arg.value);
  if (values.length === 0 || values.length > 2) return undefined;
  const glued = /^(=|\^~|~\*|~)?([\s\S]*)$/.exec(values[0])!;
  const [modifier, name] = values.length === 2 ? values : [glued[1] ?? '', glued[2]];
  switch (modifier) {
    case '~':
    case '~*':
      return { kind: 'regex', name };
    case '=':
      return name.includes('$') ? undefined : { kind: 'exact', name };
    case '^~':
      return name.includes('$') ? undefined : { kind: 'prefix', name };
    case '':
      if (name.includes('$')) return undefined;
      return { kind: name.startsWith('@') ? 'named' : 'prefix', name };
    default:
      return undefined;
  }
}
