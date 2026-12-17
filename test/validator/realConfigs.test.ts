import { DEFAULT_LINT_OPTIONS } from '../../server/src/validation/rules/shared';
import { describe_, lintFixture } from '../helpers/lint';

/** Every fixture here passes `nginx -t` (nginx 1.31) — the linter must stay silent on them. */
const VALID_CONFIGS = [
  'debian/nginx.conf',
  'debian/sites-available/default',
  'debian/sites-available/app.example.com',
  'debian/sites-available/php.example.com',
  'debian/conf.d/performance.conf',
  'debian/snippets/ssl-params.conf',
  'debian/snippets/fastcgi-php.conf',
  'debian/fastcgi_params',
  'debian/mime.types',
  'docker/default.conf',
  'docker/spa.conf',
  'docker/templates/default.conf.template',
  'ansible/roles/nginx/templates/vhost.conf.j2',
  'stream/nginx.conf',
  'stream/stream.d.conf',
  'openresty.conf',
  'nginx-openresty-full.conf',
  'nginx-openresty-tables.conf',
  'mail.conf',
  'kitchen-sink.conf',
];

describe('real-world configs produce no diagnostics', () => {
  it.each(VALID_CONFIGS)('%s', (fixture) => {
    expect(describe_(lintFixture(fixture, { missingCertificates: false, tls: { ...DEFAULT_LINT_OPTIONS.tls, enabled: false } }))).toEqual([]);
  });
});
