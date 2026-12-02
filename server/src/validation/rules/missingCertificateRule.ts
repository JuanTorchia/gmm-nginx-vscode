import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { walkDirectives } from '../../parser/parser';
import { Codes, diagnostic, Rule } from './shared';

/** Directives whose single argument is a certificate, key or CA bundle on disk. */
export const CERTIFICATE_FILE_DIRECTIVES: ReadonlySet<string> = new Set([
  'ssl_certificate',
  'ssl_certificate_key',
  'ssl_trusted_certificate',
  'ssl_client_certificate',
  'proxy_ssl_certificate',
  'proxy_ssl_certificate_key',
  'proxy_ssl_trusted_certificate',
  'grpc_ssl_certificate',
  'grpc_ssl_certificate_key',
  'grpc_ssl_trusted_certificate',
  'uwsgi_ssl_certificate',
  'uwsgi_ssl_certificate_key',
  'uwsgi_ssl_trusted_certificate',
]);

/** Values that are not filesystem paths: variables, inline PEM and engine/store keys. */
export function isLocalFileReference(value: string): boolean {
  return value.length > 0 && !value.includes('$') && !/^(?:data|engine|store):/.test(value);
}

/** Information diagnostic for certificate files that cannot be found locally. */
export const missingCertificateRule: Rule = ({ document, options, paths }) => {
  if (!options.missingCertificates || !paths) return [];
  const diagnostics: Diagnostic[] = [];
  for (const directive of walkDirectives(document.directives)) {
    if (!CERTIFICATE_FILE_DIRECTIVES.has(directive.name) || directive.args.length !== 1) continue;
    const file = directive.args[0];
    if (!isLocalFileReference(file.value) || paths.resolve(file.value).length > 0) continue;
    diagnostics.push(
      diagnostic(
        file.range,
        `File not found: ${file.value}. Searched next to the config and in the workspace. Turn off "nginx.validate.missingCertificates" if it exists only on the server.`,
        Codes.missingCertificate,
        DiagnosticSeverity.Information
      )
    );
  }
  return diagnostics;
};
