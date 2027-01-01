import { pathToFileURL } from 'url';
import { Catalog } from '../catalog/catalog';
import { ContextResolver, DirectiveContext } from '../catalog/context';
import { includePatternOf } from '../navigation/references';
import { PathResolver } from '../navigation/pathResolver';
import { readNginxFile } from '../navigation/upstreamIndex';
import { Directive, NginxDocument } from '../parser/ast';
import { parseNginx } from '../parser/parser';
import { HARMLESS_INCLUDE } from './rules/unusedUpstreamRule';
import { isThirdPartyDirective } from './thirdParty';

const MAX_INCLUDED_FILES = 50;
/** Files rendered before nginx reads them: the rest of the configuration may be added then. */
const TEMPLATE_FILE = /\.(?:j2|jinja2?|template|tmpl|tpl|erb|in)$/i;
const GLOB_OR_VARIABLE = /[*?[$]/;

export interface ConfigDirective {
  readonly directive: Directive;
  /** Where the directive sits; for included files, as seen from the file itself. */
  readonly where: DirectiveContext;
  readonly included: boolean;
}

/**
 * Every directive of the configuration, when the document is the main file and
 * everything it includes can be read. Undefined when something nginx would load
 * is out of sight: the document is a fragment or a template, an `include` is a
 * mask (the server may hold more files than the workspace) or is not found, or a
 * module that nginx.org does not document may define names of its own.
 */
export function wholeConfig(document: NginxDocument, catalog: Catalog, contexts: ContextResolver, paths: PathResolver | undefined): ConfigDirective[] | undefined {
  if (contexts.isFragment || TEMPLATE_FILE.test(document.uri)) return undefined;
  const result: ConfigDirective[] = [];
  const visited = new Set<string>();

  const collect = (source: NginxDocument, inside: ContextResolver, included: boolean): boolean => {
    if (source.errors.length > 0) return false;
    const visit = (directives: readonly Directive[]): boolean =>
      directives.every((directive) => {
        const where = inside.contextOf(directive);
        result.push({ directive, where, included });
        const pattern = includePatternOf(directive);
        if (pattern !== undefined) return include(pattern);
        if (!where.opaque && !isOfficial(directive, catalog)) return false;
        return visit(directive.block?.children ?? []);
      });
    return visit(source.directives);
  };

  const include = (pattern: string): boolean => {
    if (GLOB_OR_VARIABLE.test(pattern)) return false;
    const file = paths?.resolve(pattern)[0];
    const text = file === undefined ? undefined : readNginxFile(file);
    if (file === undefined || text === undefined) return HARMLESS_INCLUDE.test(pattern);
    if (visited.has(file)) return true;
    visited.add(file);
    if (visited.size > MAX_INCLUDED_FILES) return false;
    const parsed = parseNginx(text, pathToFileURL(file).toString());
    return collect(parsed, new ContextResolver(catalog, parsed), true);
  };

  return collect(document, contexts, false) ? result : undefined;
}

function isOfficial(directive: Directive, catalog: Catalog): boolean {
  if (directive.block?.raw || isThirdPartyDirective(directive.name)) return false;
  return catalog.get(directive.name).some((variant) => !variant.thirdParty);
}
