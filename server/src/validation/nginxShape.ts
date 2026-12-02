import { Catalog } from '../catalog/catalog';
import { NginxDocument } from '../parser/ast';
import { walkDirectives } from '../parser/parser';
import { isThirdPartyDirective } from './thirdParty';

/**
 * `conf.d/*.conf` also matches Apache, Dovecot, rspamd or syslog-ng files. When
 * most statement names are not nginx directives the file is not an nginx config
 * and gets no diagnostics at all, instead of a wall of false errors.
 */
export function looksLikeNginx(document: NginxDocument, catalog: Catalog): boolean {
  let total = 0;
  let known = 0;
  for (const directive of walkDirectives(document.directives)) {
    if (directive.parent && !directive.parent.block?.children.length) continue;
    total++;
    if (catalog.has(directive.name) || isThirdPartyDirective(directive.name)) known++;
  }
  return known * 2 >= total;
}
