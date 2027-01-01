import { Diagnostic } from 'vscode-languageserver-types';
import { Directive } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { parseLocation } from '../location';
import { Codes, diagnostic, Rule } from './shared';

const SCHEME = /^(?:https?):\/\//i;

/**
 * In http, `proxy_pass` needs `http://` or `https://`; nginx refuses to start
 * with "invalid URL prefix" otherwise. Stream `proxy_pass` takes a bare address.
 * A URI after the address replaces the path the location matched, so nginx also
 * refuses it where there is no such path.
 */
export const proxyPassRule: Rule = ({ document, contexts }) => {
  const diagnostics: Diagnostic[] = [];
  for (const directive of walkDirectives(document.directives)) {
    if (directive.name !== 'proxy_pass' || directive.args.length !== 1) continue;
    const where = contexts.contextOf(directive);
    if (where.opaque || where.family !== 'http') continue;
    const target = directive.args[0];
    if (target.value.startsWith('$')) continue;
    if (!SCHEME.test(target.value)) {
      diagnostics.push(
        diagnostic(
          target.range,
          `proxy_pass needs a scheme: use "http://${target.value}" or "https://${target.value}". nginx rejects it with "invalid URL prefix".`,
          Codes.proxyPassScheme
        )
      );
      continue;
    }
    const uri = uriPart(target.value);
    const place = uri === undefined ? undefined : placeWithoutPath(directive.parent);
    if (place) {
      diagnostics.push(
        diagnostic(
          target.range,
          `proxy_pass cannot have a URI part ("${uri}") ${place}. Remove it to send the request URI unchanged, or change the URI with "rewrite".`,
          Codes.proxyPassUri
        )
      );
    }
  }
  return diagnostics;
};

/** `/x` in `http://backend/x`. Undefined without one, or when a variable makes nginx build the whole URL itself. */
function uriPart(target: string): string | undefined {
  if (target.includes('$')) return undefined;
  const address = target.replace(SCHEME, '');
  const match = address.startsWith('unix:') ? /^unix:[^:]*:([\s\S]+)$/.exec(address) : /^[^/?]*([/?][\s\S]*)$/.exec(address);
  return match?.[1];
}

/** Describes a block where nginx has no matched path to replace, or undefined elsewhere. */
function placeWithoutPath(block: Directive | undefined): string | undefined {
  if (block?.name === 'if') return 'inside "if"';
  if (block?.name === 'limit_except') return 'inside "limit_except"';
  const kind = block?.name === 'location' ? parseLocation(block)?.kind : undefined;
  if (kind === 'regex') return 'in a location given by a regular expression';
  return kind === 'named' ? 'in a named location' : undefined;
}
