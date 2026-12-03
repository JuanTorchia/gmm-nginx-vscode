import { isIP } from 'net';
import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver-types';
import { Directive, NginxDocument, Token } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { readReferencedFile } from '../../navigation/workspaceFiles';
import { checkCipherList, ciphersuitesNotInProfile } from '../tls/ciphers';
import { dhParamBitsFromName, dhParamBitsFromPem } from '../tls/dhparam';
import { getTlsProfile, GUIDELINE_VERSION, TlsProfile } from '../tls/profiles';
import { isLocalFileReference } from './missingCertificateRule';
import { Codes, diagnostic, Rule, RuleContext, withQuickFix } from './shared';

const DEPRECATED_PROTOCOLS = new Set(['SSLv2', 'SSLv3', 'TLSv1', 'TLSv1.1']);
const HSTS = 'strict-transport-security';
const MIN_DH_BITS = 2048;

/**
 * TLS settings checked against the Mozilla Server Side TLS profile selected in
 * `nginx.tls.profile` (docs/tls-lint.md). Only server-side `ssl_*` directives
 * are checked; `proxy_ssl_*` and friends configure nginx as a client.
 */
export const tlsRule: Rule = (context) => {
  const { tls } = context.options;
  if (!tls.enabled) return [];
  const profile = getTlsProfile(tls.profile);
  const checker = new TlsChecker(context, profile);
  return checker.run().filter((d) => !tls.disabledRules.includes(String(d.code)));
};

class TlsChecker {
  private readonly diagnostics: Diagnostic[] = [];
  private readonly profileLabel: string;

  constructor(
    private readonly context: RuleContext,
    private readonly profile: TlsProfile
  ) {
    this.profileLabel = `Mozilla ${profile.name} profile (guideline ${GUIDELINE_VERSION})`;
  }

  run(): Diagnostic[] {
    const { document, contexts } = this.context;
    for (const directive of walkDirectives(document.directives)) {
      if (contexts.contextOf(directive).opaque) continue;
      // A `$` (an envsubst placeholder of a `.conf.template`, or an nginx variable)
      // means the value is only known at runtime, so there is nothing to check.
      if (directive.args.some((arg) => arg.value.includes('$'))) continue;
      switch (directive.name) {
        case 'ssl_protocols':
          this.checkProtocols(directive);
          break;
        case 'ssl_ciphers':
          this.checkCiphers(directive);
          break;
        case 'ssl_conf_command':
          this.checkCiphersuites(directive);
          break;
        case 'ssl_prefer_server_ciphers':
          this.checkPreferServerCiphers(directive);
          break;
        case 'ssl_dhparam':
          this.checkDhparam(directive);
          break;
        case 'ssl_session_ticket_key':
          this.report(directive.nameToken.range, Codes.tlsSessionTickets, DiagnosticSeverity.Information,
            'ssl_session_ticket_key keeps the same ticket keys until they are replaced by hand, which weakens forward secrecy. Since 1.23.2 nginx rotates its own keys; drop the directive or rotate the files regularly.');
          break;
        case 'ssl_stapling':
          this.checkStapling(directive);
          break;
        case 'add_header':
          this.checkHstsMaxAge(directive);
          break;
        case 'server':
          this.checkHstsPresence(directive);
          break;
      }
    }
    return this.diagnostics;
  }

  private checkProtocols(directive: Directive): void {
    if (directive.args.length === 0) return;
    const values = directive.args.map((arg) => arg.value);
    const range = spanOf(directive.args);
    const fix = { title: `Use the ${this.profile.name} profile protocols: ${this.profile.protocols.join(' ')}`, range, newText: this.profile.protocols.join(' ') };
    const weak = values.filter((value) => DEPRECATED_PROTOCOLS.has(value));
    if (weak.length > 0) {
      this.report(range, Codes.tlsWeakProtocol, DiagnosticSeverity.Warning,
        `${listOf(weak)} ${weak.length > 1 ? 'are' : 'is'} deprecated (RFC 8996). The ${this.profileLabel} allows ${this.profile.protocols.join(' ')}.`, fix);
    }
    const outside = values.filter((value) => !DEPRECATED_PROTOCOLS.has(value) && !this.profile.protocols.includes(value));
    if (outside.length > 0) {
      this.report(range, Codes.tlsProtocolNotInProfile, DiagnosticSeverity.Information,
        `${listOf(outside)} ${outside.length > 1 ? 'are' : 'is'} not in the ${this.profileLabel}, which allows ${this.profile.protocols.join(' ')}.`, fix);
    }
  }

  private checkCiphers(directive: Directive): void {
    if (directive.args.length !== 1) return;
    const [arg] = directive.args;
    const { weak, notInProfile } = checkCipherList(arg.value, this.profile.ciphers);
    if (weak.length > 0) {
      const details = weak.map(({ cipher, reason }) => `${cipher} (${reason})`).join(', ');
      this.report(arg.range, Codes.tlsWeakCipher, DiagnosticSeverity.Warning, `Weak ciphers enabled: ${details}.`);
    }
    if (notInProfile.length > 0) {
      this.report(arg.range, Codes.tlsCipherNotInProfile, DiagnosticSeverity.Information,
        `Not in the ${this.profileLabel}: ${notInProfile.join(', ')}. The profile uses ${this.profile.ciphers.join(':')}.`);
    }
  }

  private checkCiphersuites(directive: Directive): void {
    if (directive.args.length !== 2 || directive.args[0].value.toLowerCase() !== 'ciphersuites') return;
    const arg = directive.args[1];
    const outside = ciphersuitesNotInProfile(arg.value, this.profile.ciphersuites);
    if (outside.length === 0) return;
    this.report(arg.range, Codes.tlsCipherNotInProfile, DiagnosticSeverity.Information,
      `TLS 1.3 ciphersuites not in the ${this.profileLabel}: ${outside.join(', ')}. The profile uses ${this.profile.ciphersuites.join(':')}.`);
  }

  private checkPreferServerCiphers(directive: Directive): void {
    if (directive.args.length !== 1) return;
    const [arg] = directive.args;
    const expected = this.profile.serverPreferredOrder ? 'on' : 'off';
    if (arg.value.toLowerCase() === expected) return;
    const reason = this.profile.serverPreferredOrder
      ? 'the server should choose the cipher'
      : 'every cipher it allows is strong, so the client picks the fastest one for its hardware';
    this.report(arg.range, Codes.tlsPreferServerCiphers, DiagnosticSeverity.Information,
      `The ${this.profileLabel} uses "ssl_prefer_server_ciphers ${expected}": ${reason}.`,
      { title: `Set ssl_prefer_server_ciphers ${expected}`, range: arg.range, newText: expected });
  }

  private checkDhparam(directive: Directive): void {
    if (directive.args.length !== 1) return;
    const [arg] = directive.args;
    if (!isLocalFileReference(arg.value)) return;
    const bits = this.dhParamBits(arg.value);
    const minimum = this.profile.dhParamSize ?? MIN_DH_BITS;
    if (bits === undefined || bits >= minimum) return;
    this.report(arg.range, Codes.tlsWeakDhparam, DiagnosticSeverity.Warning,
      `DH parameters of ${bits} bits are weak; use at least ${minimum} bits (Mozilla recommends the RFC 7919 ffdhe${minimum} group).`);
  }

  private dhParamBits(reference: string): number | undefined {
    const { paths } = this.context;
    const [file] = paths?.resolve(reference) ?? [];
    const text = file && paths ? readReferencedFile(file, paths.workspaceRoots) : undefined;
    return (text ? dhParamBitsFromPem(text) : undefined) ?? dhParamBitsFromName(reference);
  }

  private checkStapling(directive: Directive): void {
    if (directive.args[0]?.value !== 'on') return;
    const resolves = (d: Directive): boolean =>
      d.name === 'resolver' || d.name === 'ssl_stapling_file' || (d.name === 'ssl_stapling_responder' && hasIpHost(d.args[0]?.value));
    // A fragment's outer blocks live in another file.
    let unknown = this.context.contexts.isFragment;
    let level = directive.parent;
    for (;;) {
      const siblings = childrenOf(this.context.document, level);
      if (siblings.some(resolves)) return;
      if (siblings.some((d) => d.name === 'include')) unknown = true;
      if (!level) break;
      level = level.parent;
    }
    if (unknown) return;
    // Stapling enabled for a whole http block may be paired with a resolver in each server.
    const scope = childrenOf(this.context.document, directive.parent);
    if ([...walkDirectives(scope)].some(resolves)) return;
    this.report(directive.nameToken.range, Codes.tlsOcspNoResolver, DiagnosticSeverity.Warning,
      'ssl_stapling is on but no "resolver" is set, so nginx cannot resolve the OCSP responder and staples nothing. Add a resolver (or ssl_stapling_file).');
  }

  private checkHstsMaxAge(directive: Directive): void {
    if (directive.args.length < 2 || directive.args[0].value.toLowerCase() !== HSTS) return;
    const value = directive.args[1];
    const match = /max-age\s*=\s*"?(\d+)/i.exec(value.value);
    if (!match || Number(match[1]) >= this.profile.hstsMinAge) return;
    const start = value.text.search(/max-age\s*=\s*"?\d/i);
    const digits = /\d+/.exec(value.text.slice(start));
    const fix = start >= 0 && digits ? {
      title: `Set max-age=${this.profile.hstsMinAge}`,
      range: shift(value.range, start + digits.index, digits[0].length),
      newText: String(this.profile.hstsMinAge),
    } : undefined;
    this.report(value.range, Codes.tlsHstsShortMaxAge, DiagnosticSeverity.Information,
      `HSTS max-age=${match[1]} is below the ${this.profileLabel} minimum of ${this.profile.hstsMinAge} seconds (2 years).`, fix);
  }

  private checkHstsPresence(server: Directive): void {
    const { block } = server;
    if (!block || server.args.length > 0 || block.raw || !this.isHttpServer(server) || !terminatesTls(block.children)) return;
    // Includes may add the header; a server that rejects every handshake never answers HTTP.
    if (block.children.some((d) => d.name === 'include' || (d.name === 'ssl_reject_handshake' && d.args[0]?.value === 'on'))) return;
    if ([...walkDirectives(block.children)].some(setsHstsAlways)) return;
    const own = block.children.filter((d) => d.name === 'add_header');
    let inherited: readonly Directive[];
    if (own.length > 0) inherited = own;
    else {
      // Without its own add_header the server inherits the enclosing ones, which may be in another file.
      if (!server.parent) return;
      const outer = server.parent.block?.children ?? [];
      if (outer.some((d) => d.name === 'include')) return;
      inherited = outer.filter((d) => d.name === 'add_header');
    }
    if (!inherited.some(isHsts)) {
      this.report(server.nameToken.range, Codes.tlsHstsMissing, DiagnosticSeverity.Information,
        `This HTTPS server sends no Strict-Transport-Security header. The ${this.profileLabel} recommends add_header Strict-Transport-Security "max-age=${this.profile.hstsMinAge}" always;`);
      return;
    }
    this.checkHstsDroppedInside(block.children);
  }

  /** A nested block with its own add_header stops inheriting the server's HSTS header. */
  private checkHstsDroppedInside(children: readonly Directive[]): void {
    for (const child of children) {
      if (!child.block || child.block.raw) continue;
      const own = child.block.children.filter((d) => d.name === 'add_header');
      if (own.length > 0 && !own.some(isHsts)) {
        if (child.block.children.some((d) => d.name === 'include')) continue;
        this.report(own[0].nameToken.range, Codes.tlsHstsMissing, DiagnosticSeverity.Information,
          `add_header in this ${child.name} replaces the inherited headers, so its responses lose Strict-Transport-Security. Repeat the HSTS add_header here.`);
        continue;
      }
      if (own.length === 0) this.checkHstsDroppedInside(child.block.children);
    }
  }

  private isHttpServer(server: Directive): boolean {
    const where = this.context.contexts.contextOf(server);
    if (where.family !== 'http') return false;
    return where.names.includes('http') || (where.names.length === 0 && !server.parent);
  }

  private report(range: Range, code: string, severity: DiagnosticSeverity, message: string, fix?: { title: string; range: Range; newText: string }): void {
    const created = diagnostic(range, message, code, severity);
    this.diagnostics.push(fix ? withQuickFix(created, fix) : created);
  }
}

function childrenOf(document: NginxDocument, block: Directive | undefined): readonly Directive[] {
  return block ? (block.block?.children ?? []) : document.directives;
}

function terminatesTls(children: readonly Directive[]): boolean {
  return children.some(
    (d) =>
      (d.name === 'listen' && d.args.slice(1).some((arg) => arg.value === 'ssl' || arg.value === 'quic')) ||
      (d.name === 'ssl' && d.args[0]?.value === 'on')
  );
}

function isHsts(directive: Directive): boolean {
  return directive.args[0]?.value.toLowerCase() === HSTS;
}

/** headers-more sets the header regardless of add_header inheritance. */
function setsHstsAlways(directive: Directive): boolean {
  return directive.name === 'more_set_headers' && directive.args.some((arg) => /^strict-transport-security\s*:/i.test(arg.value));
}

function hasIpHost(url: string | undefined): boolean {
  const host = /^https?:\/\/(\[[^\]]+\]|[^/:]+)/i.exec(url ?? '')?.[1];
  return host !== undefined && isIP(host.replace(/^\[|\]$/g, '')) !== 0;
}

function spanOf(tokens: readonly Token[]): Range {
  return { start: tokens[0].range.start, end: tokens[tokens.length - 1].range.end };
}

/** A sub-range of a single-line token. */
function shift(range: Range, offset: number, length: number): Range {
  const character = range.start.character + offset;
  return { start: { line: range.start.line, character }, end: { line: range.start.line, character: character + length } };
}

function listOf(items: readonly string[]): string {
  return items.length === 1 ? items[0] : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}
