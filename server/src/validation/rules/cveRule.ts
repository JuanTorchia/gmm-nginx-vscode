import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { walkDirectives } from '../../parser/parser';
import { ADVISORIES, Advisory, fixedVersionsText, isAffected, parseVersion, triggerOf } from '../cve/advisories';
import { Codes, diagnostic, Rule } from './shared';

const MAX_LISTED = 5;

/**
 * Known vulnerabilities of the nginx version in use (`nginx.version`, or the one
 * `nginx -v` reports). An advisory that needs a feature (HTTP/2, resolver, mp4, …)
 * is reported on the first directive that turns it on; the rest affect every
 * config and are reported together on the first line of a main config.
 */
export const cveRule: Rule = ({ document, contexts, options }) => {
  const { cve, security } = options;
  if (!cve.enabled || !security.enabled || security.disabledRules.includes(Codes.secCve) || !cve.version) return [];
  const version = parseVersion(cve.version);
  if (!version) return [];
  const affected = ADVISORIES.filter((advisory) => isAffected(version, advisory));
  if (affected.length === 0) return [];

  const directives = [...walkDirectives(document.directives)];
  const diagnostics: Diagnostic[] = [];
  const general: Advisory[] = [];
  for (const advisory of affected) {
    const trigger = triggerOf(advisory);
    if (!trigger) {
      general.push(advisory);
      continue;
    }
    const target = directives.find(trigger);
    if (!target) continue;
    diagnostics.push(
      diagnostic(
        target.nameToken.range,
        `nginx ${cve.version} is affected by ${label(advisory)} (${advisory.title}), which applies because this config uses "${target.name}". Fixed in ${fixedVersionsText([advisory])}.`,
        Codes.secCve,
        DiagnosticSeverity.Warning
      )
    );
  }
  const first = document.directives[0];
  if (general.length > 0 && first && !contexts.isFragment) {
    const listed = general.slice(0, MAX_LISTED).map((advisory) => `${label(advisory)} (${advisory.title})`);
    const more = general.length > MAX_LISTED ? ` and ${general.length - MAX_LISTED} more` : '';
    diagnostics.push(
      diagnostic(
        first.nameToken.range,
        `nginx ${cve.version} has ${general.length} known ${general.length === 1 ? 'vulnerability' : 'vulnerabilities'} that affect every config: ${listed.join('; ')}${more}. Upgrade to ${fixedVersionsText(general)}.`,
        Codes.secCve,
        DiagnosticSeverity.Warning
      )
    );
  }
  return diagnostics;
};

function label(advisory: Advisory): string {
  return advisory.cves.length > 0 ? advisory.cves.join(', ') : 'an nginx security advisory';
}
