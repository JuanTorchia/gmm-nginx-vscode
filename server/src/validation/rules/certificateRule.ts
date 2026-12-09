import { X509Certificate } from 'crypto';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { certificateValidTo, chainProblem, commonName, daysLeft, sanCoversName, serverNameHosts, subjectAltNames } from '../../certificates/analysis';
import { CertificateLoader } from '../../certificates/certificateLoader';
import { Directive, Token } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { Codes, diagnostic, Rule, RuleContext } from './shared';

/** Prefixes of the `<prefix>_certificate` / `<prefix>_certificate_key` pairs nginx presents. */
const CERTIFICATE_PREFIXES = ['ssl', 'proxy_ssl', 'grpc_ssl', 'uwsgi_ssl'];

/**
 * Inspects the certificates and keys a config references (inside the workspace
 * only, unless allowed): expiry, key match, served chain and server names.
 */
export const certificateRule: Rule = (context) => {
  const { options, paths, document } = context;
  if (!options.certificates.diagnostics || !paths) return [];
  const loader = new CertificateLoader(paths, options.certificates);
  const diagnostics: Diagnostic[] = [];
  const blocks = [...walkDirectives(document.directives)].filter((d) => d.block && !d.block.raw);
  for (const group of [document.directives, ...blocks.map((d) => d.block!.children)]) {
    for (const prefix of CERTIFICATE_PREFIXES) diagnostics.push(...checkPairs(context, loader, group, prefix));
  }
  for (const server of blocks) diagnostics.push(...checkServerNames(context, loader, server));
  return diagnostics;
};

function single(directive: Directive): Token | undefined {
  return directive.args.length === 1 ? directive.args[0] : undefined;
}

/** nginx pairs the n-th certificate of a level with the n-th key of the same level. */
function checkPairs(context: RuleContext, loader: CertificateLoader, group: readonly Directive[], prefix: string): Diagnostic[] {
  const certificates = group.filter((d) => d.name === `${prefix}_certificate`);
  const keys = group.filter((d) => d.name === `${prefix}_certificate_key`);
  const diagnostics: Diagnostic[] = [];
  certificates.forEach((directive, index) => {
    const arg = single(directive);
    const loaded = arg && loader.certificates(arg.value);
    if (!arg || !loaded) return;
    const [leaf, ...rest] = loaded.certificates;
    diagnostics.push(...expiry(context, arg, leaf, 'Certificate'));
    for (const other of rest) diagnostics.push(...expiry(context, arg, other, `Chain certificate "${commonName(other)}"`));
    if (prefix === 'ssl') diagnostics.push(...chain(arg, loaded.certificates));
    const keyArg = keys[index] && single(keys[index]);
    if (keyArg) diagnostics.push(...keyMatch(loader, keyArg, leaf));
  });
  return diagnostics;
}

function expiry({ now, options }: RuleContext, arg: Token, certificate: X509Certificate, label: string): Diagnostic[] {
  const days = daysLeft(certificate, now);
  const validTo = certificateValidTo(certificate);
  const date = validTo.toISOString().slice(0, 10);
  const who = `(${commonName(certificate)})`;
  if (validTo.getTime() <= now.getTime()) {
    return [diagnostic(arg.range, `${label} expired on ${date} ${who}.`, Codes.certExpired, DiagnosticSeverity.Warning)];
  }
  if (days > options.certificates.expiryWarningDays) return [];
  const when = days === 0 ? 'today' : `in ${days} day${days === 1 ? '' : 's'}`;
  return [diagnostic(arg.range, `${label} expires ${when}, on ${date} ${who}.`, Codes.certExpiring, DiagnosticSeverity.Warning)];
}

function chain(arg: Token, certificates: readonly X509Certificate[]): Diagnostic[] {
  const problem = chainProblem(certificates);
  if (!problem) return [];
  if (problem.kind === 'order') {
    const expected = problem.expected.map((c) => `"${commonName(c)}"`).join(' → ');
    return [diagnostic(arg.range, `The certificates in this file are out of order; nginx sends them as written. Expected: ${expected}.`, Codes.certChainOrder, DiagnosticSeverity.Information)];
  }
  return [
    diagnostic(
      arg.range,
      `The issuer "${problem.missingIssuer}" is not in this file, so clients that do not already have the intermediate certificate cannot build the chain. Serve the full chain (leaf first, then intermediates), e.g. fullchain.pem.`,
      Codes.certChainIncomplete,
      DiagnosticSeverity.Information
    ),
  ];
}

function keyMatch(loader: CertificateLoader, keyArg: Token, leaf: X509Certificate): Diagnostic[] {
  const key = loader.privateKey(keyArg.value);
  if (!key || key.kind === 'invalid') return [];
  if (key.kind === 'encrypted') {
    return [diagnostic(keyArg.range, 'The private key is encrypted, so it cannot be checked against the certificate.', Codes.certKeyUnverifiable, DiagnosticSeverity.Information)];
  }
  if (leaf.checkPrivateKey(key.key)) return [];
  return [diagnostic(keyArg.range, `This private key does not belong to the certificate "${commonName(leaf)}"; nginx fails with "key values mismatch".`, Codes.certKeyMismatch, DiagnosticSeverity.Error)];
}

/** `server_name` entries of an http server that its certificates do not cover. */
function checkServerNames(context: RuleContext, loader: CertificateLoader, server: Directive): Diagnostic[] {
  if (server.name !== 'server' || server.args.length > 0) return [];
  const where = context.contexts.contextOf(server);
  if (where.family !== 'http' || !(where.names.includes('http') || (where.names.length === 0 && !server.parent))) return [];
  const children = server.block!.children;
  const own = children.filter((d) => d.name === 'ssl_certificate');
  // Certificates set at http level apply to servers that listen with TLS.
  const inherited = own.length === 0 && listensWithTls(children) ? (server.parent?.block?.children ?? []).filter((d) => d.name === 'ssl_certificate') : [];
  const leaves = [...own, ...inherited]
    .map((d) => single(d) && loader.certificates(single(d)!.value)?.certificates[0])
    .filter((c): c is X509Certificate => c !== undefined);
  if (leaves.length === 0) return [];
  const sans = leaves.map(subjectAltNames);
  const diagnostics: Diagnostic[] = [];
  for (const directive of children.filter((d) => d.name === 'server_name')) {
    for (const arg of directive.args) {
      const hosts = serverNameHosts(arg.value);
      if (!hosts || hosts.every((host) => sans.some((san) => sanCoversName(san, host)))) continue;
      const names = sans.flatMap((san) => [...san.dns, ...san.ip]);
      diagnostics.push(
        diagnostic(
          arg.range,
          `"${arg.value}" is not in the certificate's subject alternative names (${names.length > 0 ? names.join(', ') : 'none'}); browsers will reject it.`,
          Codes.certNameMismatch,
          DiagnosticSeverity.Warning
        )
      );
    }
  }
  return diagnostics;
}

function listensWithTls(children: readonly Directive[]): boolean {
  return children.some(
    (d) => (d.name === 'listen' && d.args.slice(1).some((a) => a.value === 'ssl' || a.value === 'quic')) || (d.name === 'ssl' && d.args[0]?.value === 'on')
  );
}
