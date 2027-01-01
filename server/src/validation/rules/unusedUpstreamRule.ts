import { Diagnostic, DiagnosticSeverity, DiagnosticTag } from 'vscode-languageserver-types';
import { Directive } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { Codes, diagnostic, Rule } from './shared';

const PASS_DIRECTIVES = new Set(['proxy_pass', 'fastcgi_pass', 'uwsgi_pass', 'scgi_pass', 'grpc_pass', 'memcached_pass']);
/** Includes that only bring in types or parameters, never a *_pass. */
export const HARMLESS_INCLUDE = /(?:^|\/)(?:mime\.types|[a-z]+_params|fastcgi\.conf)$/;

/**
 * An upstream that no *_pass in the file refers to. Only checked in files that
 * hold the whole config: a fragment or a config that includes other files may
 * use the upstream elsewhere.
 */
export const unusedUpstreamRule: Rule = ({ document, contexts }) => {
  if (contexts.isFragment) return [];
  const directives = [...walkDirectives(document.directives)];
  if (directives.some((d) => d.name === 'include' && !HARMLESS_INCLUDE.test(d.args[0]?.value ?? ''))) return [];
  const passes = directives.filter((d) => PASS_DIRECTIVES.has(d.name));
  // A *_pass built from a variable may name any upstream.
  if (passes.some((d) => d.args[0]?.value.includes('$'))) return [];
  const used = new Set(passes.map((d) => upstreamName(d.args[0]?.value ?? '')));
  return directives
    .filter((d): d is Directive => d.name === 'upstream' && d.args.length > 0 && !used.has(d.args[0].value))
    .map((d): Diagnostic => ({
      ...diagnostic(d.args[0].range, `Upstream "${d.args[0].value}" is never used by a proxy_pass or other *_pass in this config.`, Codes.unusedUpstream, DiagnosticSeverity.Hint),
      tags: [DiagnosticTag.Unnecessary],
    }));
};

/** `http://backend/path` → `backend`; `backend:8080` and `unix:` sockets are not upstream names. */
export function upstreamName(target: string): string {
  return target.replace(/^[a-z]+:\/\//, '').split(/[/?]/)[0];
}
