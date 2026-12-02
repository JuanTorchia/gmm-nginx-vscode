import { pathToFileURL } from 'url';
import { Location, Position } from 'vscode-languageserver-types';
import { NginxDocument } from '../parser/ast';
import { contains, directiveAt, walkDirectives } from '../parser/parser';
import { PathResolver } from './pathResolver';
import { includePatternOf, upstreamNameOf } from './references';
import { findUpstreamDefinitions } from './upstreamIndex';

export interface DefinitionContext {
  readonly paths?: PathResolver;
  readonly workspaceRoots: readonly string[];
}

/**
 * Go to definition for `include` (every file the path or glob matches), for
 * `proxy_pass http://name` and the other `*_pass` directives (the `upstream`
 * block, in this file or anywhere in the workspace), and for `@name` locations.
 */
export function provideDefinition(
  document: NginxDocument,
  position: Position,
  context: DefinitionContext
): Location[] {
  const directive = directiveAt(document.directives, position.line, position.character);
  const argument = directive?.args.find((arg) => contains(arg.range, position.line, position.character));
  if (!directive || !argument) return [];

  const include = includePatternOf(directive);
  if (include !== undefined) {
    return (context.paths?.resolve(include) ?? []).map((file) => ({
      uri: pathToFileURL(file).toString(),
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
    }));
  }

  if (argument.value.startsWith('@')) {
    return namedLocations(document, argument.value);
  }

  const upstream = upstreamNameOf(directive);
  if (!upstream || argument !== directive.args[0]) return [];
  const local = localUpstreams(document, upstream);
  if (local.length > 0) return local;
  const roots = [...context.workspaceRoots];
  if (context.paths) roots.push(context.paths.prefixDirectory());
  return findUpstreamDefinitions(upstream, roots);
}

function localUpstreams(document: NginxDocument, name: string): Location[] {
  return [...walkDirectives(document.directives)]
    .filter((d) => d.name === 'upstream' && d.block && d.args[0]?.value === name)
    .map((d) => ({ uri: document.uri, range: d.args[0].range }));
}

function namedLocations(document: NginxDocument, name: string): Location[] {
  return [...walkDirectives(document.directives)]
    .filter((d) => d.name === 'location' && d.block && d.args.length === 1 && d.args[0].value === name)
    .map((d) => ({ uri: document.uri, range: d.args[0].range }));
}
