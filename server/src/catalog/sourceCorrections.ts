import type { CatalogEntry } from './catalog';

/**
 * Syntax forms nginx accepts (per the `ngx_command_t` flags in its source) that
 * nginx.org leaves out. Appended to the documented forms so valid configs do not
 * get argument-count errors; test/catalog/sourceArity.test.ts keeps them honest.
 */
const UNDOCUMENTED_FORMS: Readonly<Record<string, readonly string[]>> = {
  // NGX_CONF_NOARGS|NGX_CONF_TAKE1: the argument was required before 1.7.5 and is still accepted.
  stub_status: ['stub_status on;'],
  // NGX_CONF_TAKE12: a second `utf8` argument returns the strings in UTF-8.
  geoip_country: ['geoip_country file utf8;'],
  geoip_city: ['geoip_city file utf8;'],
  geoip_org: ['geoip_org file utf8;'],
  // Same handler as proxy_bind (ngx_http_upstream_bind_set_slot).
  tunnel_bind: ['tunnel_bind address transparent;'],
};

export function withUndocumentedForms(entry: CatalogEntry): CatalogEntry {
  const extra = UNDOCUMENTED_FORMS[entry.name];
  return extra ? { ...entry, syntax: [...entry.syntax, ...extra] } : entry;
}

/** Directives defined in the nginx source but missing from nginx.org. */
export const UNDOCUMENTED_DIRECTIVES: readonly CatalogEntry[] = [
  {
    name: 'proxy',
    module: 'ngx_mail_proxy_module',
    family: 'mail',
    syntax: ['proxy on | off;'],
    default: ['proxy off;'],
    contexts: ['mail', 'server'],
    url: 'https://nginx.org/en/docs/mail/ngx_mail_proxy_module.html',
    description:
      'Legacy switch from configurations where it turned on mail proxying. nginx still parses it (ngx_mail_proxy_module) but it has no effect: mail servers always proxy.',
  },
];
