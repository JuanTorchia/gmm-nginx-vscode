import { CodeAction, CodeActionKind, Diagnostic } from 'vscode-languageserver-types';
import { GATEWAY_API_RELEASE, GATEWAY_RULE_IDS, GATEWAY_SOURCE } from '../gateway';
import { getIngressCatalog } from '../ingress/catalog';
import { INGRESS_RULE_IDS, INGRESS_SOURCE } from '../ingress/providers';
import { Codes, DIAGNOSTIC_SOURCE } from '../validation/rules/shared';

export const REPORT_FALSE_POSITIVE_COMMAND = 'nginx.reportFalsePositive';

const NEW_ISSUE_URL = 'https://github.com/JuanTorchia/gmm-nginx-vscode/issues/new';
const NGINX_RULES: ReadonlySet<unknown> = new Set(Object.values(Codes));
const INGRESS_RULES: ReadonlySet<unknown> = new Set(INGRESS_RULE_IDS);
const GATEWAY_RULES: ReadonlySet<unknown> = new Set(GATEWAY_RULE_IDS);
const SOURCES: ReadonlySet<unknown> = new Set([DIAGNOSTIC_SOURCE, INGRESS_SOURCE, GATEWAY_SOURCE]);

export interface ReportVersions {
  readonly extension: string;
  /** Undefined when neither `nginx.version` nor `nginx -v` gave one. */
  readonly nginx?: string;
}

/** One action per rule. Never preferred, and carries only the rule ID: messages can quote the file. */
export function provideFalsePositiveReports(diagnostics: readonly Diagnostic[]): CodeAction[] {
  const byRule = new Map<string, Diagnostic[]>();
  for (const target of diagnostics) {
    if (!SOURCES.has(target.source) || !isRuleId(target.code)) continue;
    byRule.set(target.code, [...(byRule.get(target.code) ?? []), target]);
  }
  return [...byRule].map(([rule, targets]) => {
    const title = `Report false positive (${rule})`;
    return {
      title,
      kind: CodeActionKind.QuickFix,
      diagnostics: targets,
      command: { title, command: REPORT_FALSE_POSITIVE_COMMAND, arguments: [rule] },
    };
  });
}

/** The prefilled issue form, or undefined when `rule` is not a rule of this linter. */
export function falsePositiveIssueUrl(rule: unknown, versions: ReportVersions): string | undefined {
  if (!isRuleId(rule)) return undefined;
  // The keys are the field IDs of .github/ISSUE_TEMPLATE/false_positive.yml.
  const query = new URLSearchParams({ template: 'false_positive.yml', rule, 'extension-version': versions.extension });
  const target = targetVersion(rule, versions.nginx);
  if (target) query.set('target-version', target);
  return `${NEW_ISSUE_URL}?${query.toString()}`;
}

/** Kubernetes rules check against the bundled catalogs, not against the local nginx. */
function targetVersion(rule: string, nginx: string | undefined): string | undefined {
  if (INGRESS_RULES.has(rule)) return `ingress-nginx ${getIngressCatalog().version}`;
  if (GATEWAY_RULES.has(rule)) return `Gateway API ${GATEWAY_API_RELEASE}`;
  return nginx && `nginx ${nginx}`;
}

function isRuleId(value: unknown): value is string {
  return NGINX_RULES.has(value) || INGRESS_RULES.has(value) || GATEWAY_RULES.has(value);
}
