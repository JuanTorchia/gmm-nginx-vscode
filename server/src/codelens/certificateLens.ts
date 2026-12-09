import { pathToFileURL } from 'url';
import { CodeLens } from 'vscode-languageserver-types';
import { certificateValidTo, daysLeft } from '../certificates/analysis';
import { CertificateLoader } from '../certificates/certificateLoader';
import { NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { PathResolver } from '../navigation/pathResolver';
import { isLocalFileReference } from '../validation/rules/missingCertificateRule';

/** Client command that hands a certificate file to the CertView extension. */
export const OPEN_IN_CERTVIEW_COMMAND = 'nginx.openInCertView';

const CERTIFICATE_DIRECTIVES = new Set([
  'ssl_certificate',
  'ssl_trusted_certificate',
  'ssl_client_certificate',
  'proxy_ssl_certificate',
  'proxy_ssl_trusted_certificate',
  'grpc_ssl_certificate',
  'grpc_ssl_trusted_certificate',
  'uwsgi_ssl_certificate',
  'uwsgi_ssl_trusted_certificate',
]);

/**
 * "Open in CertView" above certificate directives whose file exists locally,
 * with the expiry of readable certificates. The client drops these lenses when
 * CertView is not installed.
 */
export function provideCertificateLenses(
  document: NginxDocument,
  paths: PathResolver | undefined,
  loader?: CertificateLoader,
  now: Date = new Date()
): CodeLens[] {
  if (!paths) return [];
  const lenses: CodeLens[] = [];
  for (const directive of walkDirectives(document.directives)) {
    if (!CERTIFICATE_DIRECTIVES.has(directive.name) || directive.args.length !== 1) continue;
    const argument = directive.args[0];
    if (!isLocalFileReference(argument.value)) continue;
    const [file] = paths.resolve(argument.value);
    if (!file) continue;
    lenses.push({
      range: directive.nameToken.range,
      command: {
        title: `$(shield) Open in CertView${isServedCertificate(directive.name) ? expiryNote(loader, argument.value, now) : ''}`,
        command: OPEN_IN_CERTVIEW_COMMAND,
        arguments: [pathToFileURL(file).toString()],
      },
    });
  }
  return lenses;
}

/** Trusted/client CA bundles hold many unrelated certificates; only a served certificate has one expiry. */
function isServedCertificate(name: string): boolean {
  return !/(?:trusted|client)_certificate$/.test(name);
}

function expiryNote(loader: CertificateLoader | undefined, reference: string, now: Date): string {
  const leaf = loader?.certificates(reference)?.certificates[0];
  if (!leaf) return '';
  const days = daysLeft(leaf, now);
  if (certificateValidTo(leaf).getTime() <= now.getTime()) return ' · expired';
  return days === 0 ? ' · expires today' : ` · expires in ${days} day${days === 1 ? '' : 's'}`;
}
