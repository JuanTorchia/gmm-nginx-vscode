import { Diagnostic } from 'vscode-languageserver-types';
import { walkDirectives } from '../../parser/parser';
import { Codes, diagnostic, Rule } from './shared';

const SCHEME = /^(?:https?):\/\//i;

/**
 * In http, `proxy_pass` needs `http://` or `https://`; nginx refuses to start
 * with "invalid URL prefix" otherwise. Stream `proxy_pass` takes a bare address.
 */
export const proxyPassRule: Rule = ({ document, contexts }) => {
  const diagnostics: Diagnostic[] = [];
  for (const directive of walkDirectives(document.directives)) {
    if (directive.name !== 'proxy_pass' || directive.args.length !== 1) continue;
    const where = contexts.contextOf(directive);
    if (where.opaque || where.family !== 'http') continue;
    const target = directive.args[0];
    if (SCHEME.test(target.value) || target.value.startsWith('$')) continue;
    diagnostics.push(
      diagnostic(
        target.range,
        `proxy_pass needs a scheme: use "http://${target.value}" or "https://${target.value}". nginx rejects it with "invalid URL prefix".`,
        Codes.proxyPassScheme
      )
    );
  }
  return diagnostics;
};
