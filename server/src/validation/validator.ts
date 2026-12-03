import { Diagnostic } from 'vscode-languageserver-types';
import { Catalog } from '../catalog/catalog';
import { ContextResolver } from '../catalog/context';
import { NginxDocument } from '../parser/ast';
import { PathResolver } from '../navigation/pathResolver';
import { directiveRule } from './rules/directiveRule';
import { missingCertificateRule } from './rules/missingCertificateRule';
import { proxyPassRule } from './rules/proxyPassRule';
import { LintOptions, Rule } from './rules/shared';
import { structureRule } from './rules/structureRule';
import { tlsRule } from './rules/tlsRule';
import { applySuppressions } from './suppression';
import { looksLikeNginx } from './nginxShape';

const RULES: readonly Rule[] = [structureRule, directiveRule, proxyPassRule, missingCertificateRule, tlsRule];

/** Runs every validation rule over a parsed document. */
export function validate(
  document: NginxDocument,
  catalog: Catalog,
  options: LintOptions,
  paths?: PathResolver
): Diagnostic[] {
  const contexts = new ContextResolver(catalog, document);
  if (!looksLikeNginx(document, catalog, contexts)) return [];
  const context = { document, catalog, contexts, options, paths };
  return applySuppressions(RULES.flatMap((rule) => rule(context)), document.comments);
}
