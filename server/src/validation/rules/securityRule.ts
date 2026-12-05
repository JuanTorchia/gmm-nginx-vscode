import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver-types';
import { Directive, NginxDocument, Token } from '../../parser/ast';
import { walkDirectives } from '../../parser/parser';
import { findRedos } from '../regex/redos';
import { Codes, diagnostic, Rule, RuleContext } from './shared';

const REGEX_MODIFIERS = new Set(['~', '~*']);
const HANDLERS = new Set(['fastcgi_pass', 'proxy_pass', 'uwsgi_pass', 'scgi_pass', 'grpc_pass']);
/** Request headers a client controls, as nginx variables. */
const CLIENT_HOST = /:\/\/\$\{?(host|http_host|http_x_forwarded_host)\b/;
const CLIENT_HOST_REDIRECT = /:\/\/\$\{?(http_host|http_x_forwarded_host)\b/;
const REDIRECT_CODES = new Set(['301', '302', '303', '307', '308']);
/** A pattern that ends in a file extension match: `\.php`, `\.(php|phtml)`. */
const TRAILING_EXTENSION = /\\\.(?:\w+|\([\w|?:]+\))$/;
const HSTS = 'strict-transport-security';
const IF_REGEX_OPERATORS = new Set(['~', '~*', '!~', '!~*']);
/** `scheme://host[:port]` of a literal *_pass URL. */
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, linear in the argument length
const PASS_URL = /^(?:https?|grpcs?):\/\/([^/:$?]+)(?::\d+)?(?:[/?]|$)/;
// eslint-disable-next-line security/detect-unsafe-regex -- anchored, bounded repetition
const IP_ADDRESS = /^(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:.]+\])$/;

/**
 * Static security checks of common nginx misconfigurations (docs/security-lint.md).
 * Each check only fires when the whole relevant scope is in the file: an
 * `include` in the way means the answer lives elsewhere, so nothing is reported.
 */
export const securityRule: Rule = (context) => {
  const { security } = context.options;
  if (!security.enabled) return [];
  return new SecurityChecker(context).run().filter((d) => !security.disabledRules.includes(String(d.code)));
};

class SecurityChecker {
  private readonly diagnostics: Diagnostic[] = [];

  constructor(private readonly context: RuleContext) {}

  run(): Diagnostic[] {
    const { document, contexts } = this.context;
    for (const directive of walkDirectives(document.directives)) {
      const where = contexts.contextOf(directive);
      if (where.opaque) continue;
      if (where.family === 'http') this.checkHttp(directive);
      if (directive.name === 'allow' && (where.family === 'http' || where.family === 'stream')) this.checkAllow(directive);
    }
    for (const http of this.httpScopes()) this.checkDefaultServer(http);
    this.checkRegexes();
    return this.diagnostics;
  }

  private checkHttp(directive: Directive): void {
    switch (directive.name) {
      case 'location':
        this.checkAlias(directive);
        this.checkUnanchoredRegex(directive);
        break;
      case 'add_header':
        this.checkContentType(directive);
        break;
      case 'proxy_pass':
        this.checkProxyHost(directive);
        this.checkStaleDns(directive);
        break;
      case 'grpc_pass':
      case 'uwsgi_pass':
        this.checkStaleDns(directive);
        break;
      case 'autoindex':
        // Inside a location it is a deliberate download listing; on a whole server it exposes everything.
        if (directive.args[0]?.value === 'on' && (!directive.parent || directive.parent.name === 'http' || directive.parent.name === 'server')) {
          this.report(directive.args[0].range, Codes.secAutoindex, DiagnosticSeverity.Information,
            `autoindex on lists every file of every directory in this ${directive.parent?.name ?? 'config'}, including backups, dumps and files never meant to be linked. Turn it off here and enable it only in a location that holds public downloads.`);
        }
        break;
      case 'rewrite':
      case 'return':
        this.checkRedirectHost(directive);
        this.checkHttpsDowngrade(directive);
        break;
      case 'server_tokens':
        if (directive.args[0]?.value === 'on') {
          this.report(directive.args[0].range, Codes.secServerTokens, DiagnosticSeverity.Information,
            'server_tokens on puts the exact nginx version in error pages and the Server header, which helps match the server against known vulnerabilities. Use "server_tokens off".');
        }
        break;
      case 'if':
        this.checkIfInLocation(directive);
        break;
      case 'valid_referers':
        this.checkValidReferers(directive);
        break;
    }
    if (directive.block && !directive.block.raw) {
      this.checkHeaderInheritance(directive);
      this.checkCors(directive);
    }
  }

  /** Reflecting any Origin (or `*`) together with credentials lets every site read authenticated responses. */
  private checkCors(block: Directive): void {
    const headers = (block.block?.children ?? []).filter((d) => d.name === 'add_header');
    const credentials = headers.find((d) => headerName(d) === 'access-control-allow-credentials' && d.args[1]?.value.toLowerCase() === 'true');
    const origin = headers.find((d) => headerName(d) === 'access-control-allow-origin');
    const value = origin?.args[1];
    if (!credentials || !value || !/^(?:\*|\$\{?http_origin\}?)$/.test(value.value)) return;
    this.report(value.range, Codes.secCorsCredentials, DiagnosticSeverity.Warning,
      value.value === '*'
        ? 'Access-Control-Allow-Origin "*" with Access-Control-Allow-Credentials true: browsers reject this pair, and the usual "fix" of echoing $http_origin lets any site read authenticated responses. Allow a fixed list of origins with a map.'
        : 'Echoing $http_origin with Access-Control-Allow-Credentials true lets any website read responses with the user\'s cookies. Check the origin against an allow list with a map and send only allowed values.');
  }

  /** An HTTPS server that redirects to http:// sends users (and their cookies) back to plain text. */
  private checkHttpsDowngrade(directive: Directive): void {
    const server = enclosing(directive, 'server');
    if (!server || !listensWithTls(server) || listensPlain(server)) return;
    const { args } = directive;
    const target = directive.name === 'rewrite' ? args[1] : args.length === 2 && REDIRECT_CODES.has(args[0].value) ? args[1] : undefined;
    if (!target || !target.value.startsWith('http://')) return;
    this.report(target.range, Codes.secHttpsDowngrade, DiagnosticSeverity.Warning,
      'This HTTPS server redirects to http://, so the next request (with its cookies) travels unencrypted and can be read or changed on the way. Redirect to https:// or to $scheme://.');
  }

  /** nginx resolves a host name in a literal *_pass URL once, at startup or reload. */
  private checkStaleDns(directive: Directive): void {
    const url = directive.args[0];
    const host = url && !url.value.includes('$') ? PASS_URL.exec(url.value)?.[1] : undefined;
    if (!host || !host.includes('.') || IP_ADDRESS.test(host) || this.upstreamNames().has(host)) return;
    this.report(url.range, Codes.secStaleDns, DiagnosticSeverity.Information,
      `nginx resolves ${host} only when it starts or reloads and keeps that address afterwards; when the name moves (cloud load balancers, containers, failover) requests keep going to the old address. Use an upstream with "server ${host} resolve;" and a resolver (nginx 1.27.3+), or a variable in ${directive.name} with a resolver.`);
  }

  private upstreamNamesCache: Set<string> | undefined;

  private upstreamNames(): Set<string> {
    this.upstreamNamesCache ??= new Set(
      [...walkDirectives(this.context.document.directives)].filter((d) => d.name === 'upstream' && d.args[0]).map((d) => d.args[0].value)
    );
    return this.upstreamNamesCache;
  }

  /** Regexes that backtrack exponentially let one crafted request hold a worker. */
  private checkRegexes(): void {
    const { document, contexts } = this.context;
    for (const directive of walkDirectives(document.directives)) {
      if (contexts.contextOf(directive).opaque && directive.parent?.name !== 'map') continue;
      for (const token of regexTokens(directive)) {
        const pattern = token.value.replace(/^~\*?/, '');
        const finding = findRedos(pattern);
        if (!finding) continue;
        this.report(token.range, Codes.secRedos, DiagnosticSeverity.Warning,
          finding.reason === 'nested'
            ? `"${finding.fragment}" repeats a group that can itself repeat over the same text, so a long non-matching request makes PCRE try exponentially many ways (ReDoS). Remove the inner repetition or use a possessive quantifier ("++", "*+") or an atomic group "(?>…)".`
            : `"${finding.fragment}" repeats alternatives that can match the same text, so a long non-matching request makes PCRE try exponentially many ways (ReDoS). Make the alternatives exclusive or use an atomic group "(?>…)".`);
      }
    }
  }

  /** `location /files { alias /data/; }` serves /files../secret as /data/../secret. */
  private checkAlias(location: Directive): void {
    const children = location.block?.children ?? [];
    const alias = children.find((d) => d.name === 'alias');
    if (!alias || alias.args.length !== 1 || location.args.length === 0) return;
    const prefix = location.args.length === 1 ? location.args[0] : location.args[0].value === '^~' ? location.args[1] : undefined;
    if (!prefix || prefix.value.startsWith('@') || prefix.value.endsWith('/')) return;
    const target = alias.args[0].value;
    if (!target.endsWith('/') || target.includes('$')) return;
    this.report(prefix.range, Codes.secAliasTraversal, DiagnosticSeverity.Warning,
      `This location has no trailing "/" but its alias does, so a request for "${prefix.value}../" resolves to the parent of ${target} (path traversal). End the location with "/" as well: location ${prefix.value}/.`);
  }

  /** `location ~ \.php { fastcgi_pass … }` also matches /uploads/avatar.php.png. */
  private checkUnanchoredRegex(location: Directive): void {
    const [modifier, pattern] = location.args;
    if (!modifier || !pattern || !REGEX_MODIFIERS.has(modifier.value) || !TRAILING_EXTENSION.test(pattern.value)) return;
    const children = location.block?.children ?? [];
    if (!children.some((d) => HANDLERS.has(d.name))) return;
    this.report(pattern.range, Codes.secUnanchoredRegex, DiagnosticSeverity.Information,
      `"${pattern.value}" is not anchored, so it also matches paths that only contain the extension, such as /uploads/image.${/\\\.\(?(?:\?:)?(\w+)/.exec(pattern.value)?.[1]}.png, and hands them to the backend. Anchor it: "${pattern.value}$".`);
  }

  private checkContentType(directive: Directive): void {
    if (directive.args[0]?.value.toLowerCase() !== 'content-type') return;
    this.report(directive.args[0].range, Codes.secAddHeaderContentType, DiagnosticSeverity.Information,
      'add_header Content-Type adds a second Content-Type header next to the one nginx already sends, and browsers may pick either. Set the type with default_type or a types block instead.');
  }

  private checkProxyHost(directive: Directive): void {
    const match = CLIENT_HOST.exec(directive.args[0]?.value ?? '');
    if (!match) return;
    this.report(directive.args[0].range, Codes.secHostSpoofing, DiagnosticSeverity.Warning,
      `proxy_pass picks its upstream from $${match[1]}, which the client sets: a forged Host header sends the request to any server nginx can reach. Proxy to a fixed upstream instead.`);
  }

  private checkRedirectHost(directive: Directive): void {
    const { args } = directive;
    const target = directive.name === 'rewrite' ? args[1] : args.length === 2 && REDIRECT_CODES.has(args[0].value) ? args[1] : undefined;
    const match = target && CLIENT_HOST_REDIRECT.exec(target.value);
    if (!target || !match) return;
    this.report(target.range, Codes.secHostSpoofing, DiagnosticSeverity.Information,
      `This redirect copies $${match[1]} verbatim from the request, so a forged header sends users to another site (for example through a poisoned cache). Use $host, which nginx validates, or the site's own name.`);
  }

  /** Inside `if` in a location, only an `if` that ends the request or rewrites with `last` is predictable. */
  private checkIfInLocation(directive: Directive): void {
    if (directive.parent?.name !== 'location' || !directive.block || endsRequest(directive)) return;
    if (directive.block.children.every((d) => d.name === 'rewrite' && d.args[d.args.length - 1]?.value === 'last')) return;
    this.report(directive.nameToken.range, Codes.secIfInLocation, DiagnosticSeverity.Information,
      '"if" inside a location creates an implicit nested location, so directives in it can be skipped or applied in surprising ways. Only "return" and "rewrite … last" are reliable here; move the rest to a map, a separate location or try_files.');
  }

  private checkValidReferers(directive: Directive): void {
    const none = directive.args.find((arg) => arg.value === 'none');
    if (!none) return;
    this.report(none.range, Codes.secValidReferersNone, DiagnosticSeverity.Information,
      '"none" accepts requests without a Referer header, which any client can send, so this check does not stop hotlinking or cross-site requests on its own.');
  }

  /** Access rules apply as a set per level: `allow` without `deny all` lets everyone through. */
  private checkAllow(allow: Directive): void {
    // The rest of a fragment's top level is in the file that includes it.
    if (!allow.parent && this.context.contexts.isFragment) return;
    const siblings = childrenOf(this.context.document, allow.parent);
    if (siblings.find((d) => d.name === 'allow') !== allow) return;
    if (siblings.some((d) => d.name === 'include' || (d.name === 'deny' && d.args[0]?.value === 'all'))) return;
    if (siblings.some((d) => d.name === 'allow' && d.args[0]?.value === 'all')) return;
    this.report(allow.nameToken.range, Codes.secAllowWithoutDeny, DiagnosticSeverity.Warning,
      'allow without a final "deny all" restricts nothing: addresses that match no rule are allowed anyway. Add "deny all;" after the allow rules.');
  }

  /** With add_header on its own level, a block drops every add_header of the levels above. */
  private checkHeaderInheritance(block: Directive): void {
    const children = block.block?.children ?? [];
    const own = children.filter((d) => d.name === 'add_header');
    if (own.length === 0 || children.some((d) => d.name === 'include') || this.inheritMode(block) !== 'on') return;
    // An `if` that returns answers with a short response (a CORS preflight, an error): the headers above rarely matter there.
    if (block.name === 'if' && endsRequest(block)) return;
    const inherited = this.inheritedHeaders(block.parent);
    if (!inherited) return;
    const names = new Set(own.map(headerName));
    const lost = [...new Set(inherited.map(headerName))].filter((name) => name && !names.has(name) && name !== HSTS);
    if (lost.length === 0) return;
    const original = inherited.map((d) => d.args[0]?.value ?? '').filter((name) => lost.includes(name.toLowerCase()));
    this.report(own[0].nameToken.range, Codes.secAddHeaderInheritance, DiagnosticSeverity.Information,
      `add_header in this ${block.name} replaces the headers set above, so its responses lose ${[...new Set(original)].join(', ')}. Repeat them here (or use "add_header_inherit merge" on nginx 1.29.3+).`);
  }

  /** The add_header list a level hands down, or undefined when it is unknown or empty. */
  private inheritedHeaders(level: Directive | undefined): readonly Directive[] | undefined {
    for (;;) {
      const children = childrenOf(this.context.document, level);
      if (children.some((d) => d.name === 'include')) return undefined;
      const own = children.filter((d) => d.name === 'add_header');
      if (own.length > 0) return own;
      if (!level) return undefined;
      level = level.parent;
    }
  }

  private inheritMode(block: Directive | undefined): string {
    for (let level = block; ; level = level.parent) {
      const setting = childrenOf(this.context.document, level).find((d) => d.name === 'add_header_inherit');
      if (setting) return setting.args[0]?.value ?? 'on';
      if (!level) return 'on';
    }
  }

  /** Bodies of the `http` blocks: a fragment may not hold every server of its port. */
  private httpScopes(): (readonly Directive[])[] {
    const { document, contexts } = this.context;
    return [...walkDirectives(document.directives)]
      .filter((d) => d.name === 'http' && d.block && !contexts.contextOf(d).opaque)
      .map((d) => d.block!.children);
  }

  /** Without default_server, requests for unknown names land on whichever server comes first. */
  private checkDefaultServer(scope: readonly Directive[]): void {
    if (scope.some((d) => d.name === 'include')) return;
    const servers = scope.filter((d) => d.name === 'server' && d.block && !d.block.raw);
    const byAddress = new Map<string, { servers: Directive[]; hasDefault: boolean }>();
    for (const server of servers) {
      const children = server.block!.children;
      if (children.some((d) => d.name === 'include')) return;
      const listens = children.filter((d) => d.name === 'listen');
      if (listens.length === 0) return;
      for (const listen of listens) {
        const address = listenAddress(listen);
        if (!address) return;
        const entry = byAddress.get(address) ?? { servers: [], hasDefault: false };
        if (!entry.servers.includes(server)) entry.servers.push(server);
        if (listen.args.some((arg) => arg.value === 'default_server' || arg.value === 'default')) entry.hasDefault = true;
        byAddress.set(address, entry);
      }
    }
    const reported = new Set<Directive>();
    for (const [address, { servers: sharing, hasDefault }] of byAddress) {
      if (hasDefault || sharing.length < 2 || reported.has(sharing[0])) continue;
      reported.add(sharing[0]);
      this.report(sharing[0].nameToken.range, Codes.secNoDefaultServer, DiagnosticSeverity.Information,
        `${sharing.length} servers listen on ${address} and none is marked default_server, so requests for any other host name are answered by this one. Add a catch-all "server { listen ${address} default_server; return 444; }" or mark the intended one.`);
    }
  }

  private report(range: Range, code: string, severity: DiagnosticSeverity, message: string): void {
    this.diagnostics.push(diagnostic(range, message, code, severity));
  }
}

/** Arguments of a directive that nginx compiles as PCRE. */
function regexTokens(directive: Directive): Token[] {
  const { name, args } = directive;
  if (name === 'location' && args.length >= 2 && REGEX_MODIFIERS.has(args[0].value)) return [args[1]];
  if (name === 'location' && args.length === 1 && /^~\*?\S/.test(args[0].value) && args[0].value !== '~') return [];
  if (name === 'rewrite' && args[0]) return [args[0]];
  if ((name === 'server_name' || name === 'valid_referers') && args.length > 0) return args.filter((arg) => arg.value.startsWith('~'));
  if (name === 'if') {
    const operator = args.findIndex((arg) => IF_REGEX_OPERATORS.has(arg.value));
    const pattern = operator >= 0 ? args[operator + 1] : undefined;
    return pattern ? [{ ...pattern, value: pattern.value.replace(/\)$/, '') }] : [];
  }
  if (directive.parent?.name === 'map' && args.length >= 1 && directive.name.startsWith('~')) {
    return [{ ...directive.nameToken, value: directive.name }];
  }
  return [];
}

function enclosing(directive: Directive, name: string): Directive | undefined {
  for (let level = directive.parent; level; level = level.parent) if (level.name === name) return level;
  return undefined;
}

function listensWithTls(server: Directive): boolean {
  return (server.block?.children ?? []).some((d) => d.name === 'listen' && d.args.some((arg) => arg.value === 'ssl' || arg.value === 'quic'));
}

function listensPlain(server: Directive): boolean {
  return (server.block?.children ?? []).some((d) => d.name === 'listen' && !d.args.some((arg) => arg.value === 'ssl' || arg.value === 'quic'));
}

function childrenOf(document: NginxDocument, block: Directive | undefined): readonly Directive[] {
  return block ? (block.block?.children ?? []) : document.directives;
}

/** An `if` whose body answers the request itself with `return`. */
function endsRequest(block: Directive): boolean {
  return block.block?.children.some((d) => d.name === 'return') ?? false;
}

function headerName(directive: Directive): string {
  return directive.args[0]?.value.toLowerCase() ?? '';
}

/** `address:port` of a listen, or undefined for unix sockets and runtime values. */
function listenAddress(listen: Directive): string | undefined {
  const value = listen.args[0]?.value;
  if (!value || value.includes('$') || value.startsWith('unix:')) return undefined;
  if (/^\d+$/.test(value)) return `*:${value}`;
  if (value.startsWith('[')) return /\]:\d+$/.test(value) ? value : `${value}:80`;
  return /:\d+$/.test(value) ? value : `${value}:80`;
}
