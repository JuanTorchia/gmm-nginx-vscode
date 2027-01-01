import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver-types';
import { Catalog, Family } from '../../catalog/catalog';
import { variableDocs } from '../../catalog/variables';
import { tokenRange, variableDefinitionToken } from '../../navigation/references';
import { Directive, Token } from '../../parser/ast';
import { ConfigDirective, wholeConfig } from '../wholeConfig';
import { Codes, diagnostic, Rule } from './shared';

/**
 * Names that nothing in the configuration defines: variables, shared memory zones
 * and log formats. Only checked when the whole configuration is in sight.
 */
export const referenceRule: Rule = ({ document, catalog, contexts, paths }) => {
  const config = wholeConfig(document, catalog, contexts, paths);
  if (!config) return [];
  const own = config.filter(({ included, where }) => !included && !where.opaque);
  return [...unknownZones(config, own), ...unknownLogFormats(config, own), ...unknownVariables(config, own, catalog)];
};

interface ZoneUser {
  /** Directive that creates the zone, and the parameter that names it. */
  readonly definedBy: string;
  readonly parameter: string;
  readonly nameOf: (directive: Directive) => Token | undefined;
}

const cacheZone = (protocol: string): ZoneUser => ({
  definedBy: `${protocol}_cache_path`,
  parameter: 'keys_zone=',
  nameOf: ({ args }) => (args[0]?.value === 'off' ? undefined : args[0]),
});

const ZONE_USERS: ReadonlyMap<string, ZoneUser> = new Map([
  ['limit_req', { definedBy: 'limit_req_zone', parameter: 'zone=', nameOf: ({ args }) => args.find((arg) => arg.value.startsWith('zone=')) }],
  ['limit_conn', { definedBy: 'limit_conn_zone', parameter: 'zone=', nameOf: ({ args }) => args[0] }],
  ...['proxy', 'fastcgi', 'uwsgi', 'scgi'].map((protocol): [string, ZoneUser] => [`${protocol}_cache`, cacheZone(protocol)]),
]);

function unknownZones(config: readonly ConfigDirective[], own: readonly ConfigDirective[]): Diagnostic[] {
  return own.flatMap(({ directive, where }) => {
    const user = ZONE_USERS.get(directive.name);
    const token = user?.nameOf(directive);
    if (!user || !token || token.value.includes('$')) return [];
    const name = token.value.replace(/^zone=/, '');
    const defined = config.some(({ directive: other }) =>
      other.name === user.definedBy && other.args.some((arg) => arg.value.startsWith(user.parameter) && arg.value.slice(user.parameter.length).split(':')[0] === name));
    if (defined) return [];
    return [diagnostic(token.range, `Unknown zone "${name}": no ${user.definedBy} in the ${where.family} configuration defines it with "${user.parameter}${name}:size".`, Codes.unknownZone)];
  });
}

function unknownLogFormats(config: readonly ConfigDirective[], own: readonly ConfigDirective[]): Diagnostic[] {
  const defined = new Set(config.filter(({ directive }) => directive.name === 'log_format').map(({ directive }) => directive.args[0]?.value.toLowerCase()));
  return own.flatMap(({ directive, where }) => {
    const [target, format] = directive.args;
    if (directive.name !== 'access_log' || !format || target.value === 'off' || format.value.includes('$')) return [];
    if (defined.has(format.value.toLowerCase()) || (format.value.toLowerCase() === 'combined' && where.family === 'http')) return [];
    const hint = format.value.includes('=') ? ' The format name comes before the other parameters.' : '';
    return [diagnostic(format.range, `Unknown log format "${format.value}": no log_format defines it.${hint}`, Codes.unknownLogFormat)];
  });
}

/** In the nginx source but not on nginx.org. */
const UNDOCUMENTED_VARIABLES = new Set([
  'grpc_internal_trailers', 'proxy_internal_body_length', 'proxy_internal_chunked',
  'upstream_cache_etag', 'upstream_cache_last_modified', 'server_name', 'ssl_client_escaped_cert',
]);

const VARIABLE = /\$(?:\{(\w+)\}|(\w+))/g;
const NAMED_CAPTURE = /\(\?(?:P?<|')([A-Za-z_]\w*)[>']/g;

/**
 * Directives whose arguments nginx compiles when it loads the configuration, which
 * is when an unknown variable stops it. Others keep the `$` as plain text
 * (`server_name`, `default_type`, `*_temp_path`) or only look it up per request.
 */
const EVALUATED: Readonly<Record<string, ReadonlySet<string>>> = {
  http: new Set([
    'access_log', 'add_header', 'add_trailer', 'alias', 'auth_basic', 'auth_basic_user_file', 'auth_request_set', 'charset',
    'early_hints', 'error_page', 'expires', 'hash', 'if', 'index', 'limit_conn_zone', 'limit_rate', 'limit_rate_after',
    'limit_req_zone', 'log_format', 'map', 'proxy_cookie_domain', 'proxy_cookie_flags', 'proxy_cookie_path', 'proxy_method',
    'proxy_redirect', 'proxy_set_body', 'return', 'rewrite', 'root', 'secure_link', 'secure_link_md5', 'set',
    'source_charset', 'split_clients', 'sub_filter', 'try_files',
    ...['fastcgi', 'grpc', 'memcached', 'proxy', 'scgi', 'uwsgi'].flatMap((protocol) =>
      ['bind', 'cache', 'cache_bypass', 'cache_key', 'limit_rate', 'no_cache', 'param', 'pass', 'set_header', 'ssl_certificate', 'ssl_certificate_key', 'ssl_name', 'store']
        .map((name) => `${protocol}_${name}`)),
  ]),
  stream: new Set([
    'hash', 'limit_conn_zone', 'log_format', 'map', 'pass', 'proxy_bind', 'proxy_download_rate', 'proxy_pass',
    'proxy_ssl_certificate', 'proxy_ssl_certificate_key', 'proxy_ssl_name', 'proxy_upload_rate', 'return', 'set', 'split_clients',
  ]),
};
/** Their first argument is a name or a pattern, not a value. */
const NAME_FIRST = /^(?:add_header|add_trailer|auth_request_set|log_format|rewrite|set|\w+_(?:param|set_header))$/;

function unknownVariables(config: readonly ConfigDirective[], own: readonly ConfigDirective[], catalog: Catalog): Diagnostic[] {
  // A module loaded at run time may add variables without using any directive of its own.
  if (config.some(({ directive }) => directive.name === 'load_module')) return [];
  const defined = new Set(config.flatMap(({ directive }) => definedVariables(directive, catalog)));
  return own.flatMap(({ directive, where }) =>
    evaluatedTokens(directive, where.family).flatMap((token) =>
      [...token.value.matchAll(VARIABLE)].flatMap((match) => {
        const name = match[1] ?? match[2];
        if (isPlaceholder(name) || defined.has(name.toLowerCase()) || isBuiltIn(name.toLowerCase(), where.family)) return [];
        // Escapes inside quotes shift the value against the source; mark the whole argument then.
        const offset = token.text.indexOf(match[0]);
        const range = (offset >= 0 && tokenRange(token, offset, match[0].length)) || token.range;
        return [diagnostic(range, `Unknown variable "$${name}": nginx does not define it and nothing in this configuration does. If a module compiled into your nginx provides it, silence this line with "# gmm-lint-disable-next-line ${Codes.unknownVariable}".`, Codes.unknownVariable, DiagnosticSeverity.Warning)];
      })));
}

/** Variables a directive creates, including the named captures of its regular expressions. */
function definedVariables(directive: Directive, catalog: Catalog): string[] {
  const tokens = [directive.nameToken, ...directive.args];
  const captures = tokens.flatMap((token) => [...token.value.matchAll(NAMED_CAPTURE)].map((match) => match[1]));
  const own = variableDefinitionToken(directive);
  // `auth_request_set $variable value;`, `js_var $variable;`, `keyval key $variable zone=name;`, …
  const documented = !own && catalog.get(directive.name).some((variant) => variant.syntax.some((line) => line.includes('$variable')));
  const created = own ? [own] : documented ? directive.args : [];
  return [...captures, ...created.filter((token) => token.value.startsWith('$')).map((token) => token.value.slice(1))].map((name) => name.toLowerCase());
}

function evaluatedTokens(directive: Directive, family: Family): readonly Token[] {
  if (!EVALUATED[family]?.has(directive.name)) return [];
  const { args } = directive;
  switch (directive.name) {
    case 'map':
      return [...args.slice(0, 1), ...directive.block!.children.filter((entry) => entry.name !== 'include').flatMap((entry) => entry.args)];
    case 'split_clients':
      return args.slice(0, 1);
    case 'if': {
      const pattern = args.findIndex((arg) => /^!?~\*?$/.test(arg.value));
      return pattern < 0 ? args : args.slice(0, pattern);
    }
    default:
      return (NAME_FIRST.test(directive.name) ? args.slice(1) : args).filter((arg) => !arg.value.startsWith('~'));
  }
}

/** Regex captures (`$1`) and names envsubst would replace before nginx starts (`$PORT`). */
function isPlaceholder(name: string): boolean {
  return /^\d/.test(name) || name === name.toUpperCase();
}

function isBuiltIn(name: string, family: Family): boolean {
  return UNDOCUMENTED_VARIABLES.has(name) || variableDocs(name).some((doc) => doc.family === family) || /^(?:http|arg|cookie|sent_http|sent_trailer|upstream_http|upstream_trailer|upstream_cookie)_$/.test(name);
}
