import { Catalog } from '../catalog/catalog';
import { ContextResolver } from '../catalog/context';
import { NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { isThirdPartyDirective } from './thirdParty';

/**
 * `conf.d/*.conf` also matches Apache, Dovecot, rspamd or syslog-ng files. When
 * most statement names are not nginx directives the file is not an nginx config
 * and gets no diagnostics at all, instead of a wall of false errors. Entries of
 * `map`, `types` and other opaque blocks are not directives and are not counted.
 */
export function looksLikeNginx(document: NginxDocument, catalog: Catalog, contexts: ContextResolver): boolean {
  let total = 0;
  let known = 0;
  for (const directive of walkDirectives(document.directives)) {
    if (contexts.contextOf(directive).opaque) continue;
    total++;
    // Dovecot's `ssl = required` shares its name with a directive; only `location` takes a leading `=`.
    if (directive.args[0]?.value === '=' && directive.name !== 'location') continue;
    if (catalog.has(directive.name) || isThirdPartyDirective(directive.name)) known++;
  }
  return known * 2 >= total;
}
