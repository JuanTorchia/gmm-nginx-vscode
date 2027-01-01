import { Diagnostic } from 'vscode-languageserver-types';
import { Catalog } from '../catalog/catalog';
import { ContextResolver } from '../catalog/context';
import { NginxDocument } from '../parser/ast';
import { PathResolver } from '../navigation/pathResolver';
import { certificateRule } from './rules/certificateRule';
import { directiveRule } from './rules/directiveRule';
import { duplicateRule } from './rules/duplicateRule';
import { missingCertificateRule } from './rules/missingCertificateRule';
import { nestedLocationRule } from './rules/nestedLocationRule';
import { proxyPassRule } from './rules/proxyPassRule';
import { referenceRule } from './rules/referenceRule';
import { LintOptions, Rule } from './rules/shared';
import { structureRule } from './rules/structureRule';
import { securityRule } from './rules/securityRule';
import { tlsRule } from './rules/tlsRule';
import { cveRule } from './rules/cveRule';
import { unusedUpstreamRule } from './rules/unusedUpstreamRule';
import { applySuppressions } from './suppression';
import { looksLikeNginx } from './nginxShape';

const RULES: readonly Rule[] = [structureRule, directiveRule, duplicateRule, nestedLocationRule, proxyPassRule, referenceRule, missingCertificateRule, tlsRule, securityRule, cveRule, certificateRule, unusedUpstreamRule];

/** Runs every validation rule over a parsed document. */
export function validate(
  document: NginxDocument,
  catalog: Catalog,
  options: LintOptions,
  paths?: PathResolver,
  now: Date = new Date()
): Diagnostic[] {
  const contexts = new ContextResolver(catalog, document);
  if (!looksLikeNginx(document, catalog, contexts)) return [];
  const context = { document, catalog, contexts, options, paths, now };
  return applySuppressions(RULES.flatMap((rule) => rule(context)), document.comments);
}
