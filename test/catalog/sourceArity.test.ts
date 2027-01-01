import { getCatalog } from '../../server/src/catalog/catalog';
import snapshot from '../fixtures/nginx-source-arity.json';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { arityFromFlags, parseHandlers, parseSourceFile, uniqueDirectives } = require('../../scripts/generate-source-arity.cjs');

/**
 * Directives in the nginx source that nginx.org does not document: debug or
 * platform-specific event tuning, and obsolete switches nginx still parses.
 * They are reported as unknown on purpose. A new entry here needs a reason.
 */
const UNDOCUMENTED = [
  'http degradation', 'http degrade',
  'main devpoll_changes', 'main devpoll_events', 'main epoll_events', 'main eventport_events',
  'main kqueue_changes', 'main kqueue_events',
  'http gzip_hash', 'http gzip_no_buffer', 'http gzip_window', 'http postpone_gzipping',
  'http http2_pool_size', 'http http2_streams_index_size',
  'http open_file_cache_events', 'http post_action', 'http ssi_ignore_recycled_buffers', 'http uwsgi_string',
  'stream proxy_downstream_buffer', 'stream proxy_upstream_buffer',
];

describe('catalog against the nginx source (ngx_command_t flags)', () => {
  const catalog = getCatalog();
  const directives = snapshot.directives.map((d) => ({ ...d, max: d.max ?? Infinity }));

  const variantsFor = (d: (typeof directives)[number]) => {
    const variants = catalog.get(d.name);
    const sameFamily = variants.filter((v) => v.family === d.family);
    return sameFamily.length > 0 ? sameFamily : variants;
  };

  it('documents every directive the source defines, except the known undocumented ones', () => {
    const missing = directives.filter((d) => variantsFor(d).length === 0).map((d) => `${d.family} ${d.name}`);
    expect(missing.sort()).toEqual([...UNDOCUMENTED].sort());
  });

  it('accepts every argument count nginx accepts', () => {
    const stricter = directives.flatMap((d) => {
      const variants = variantsFor(d).filter((v) => v.block === d.block);
      if (variants.length === 0) return [];
      const min = Math.min(...variants.map((v) => v.arity.min));
      const max = Math.max(...variants.map((v) => v.arity.max));
      // An open-ended mask (NGX_CONF_1MORE, NGX_CONF_ANY) only says the handler reads the rest;
      // the documented parameter list is the real limit.
      const tooFew = min > d.min;
      const tooMany = Number.isFinite(d.max) && max < d.max;
      return tooFew || tooMany ? [`${d.family} ${d.name}: catalog ${min}..${max}, nginx ${d.min}..${d.max}`] : [];
    });
    expect(stricter).toEqual([]);
  });
});

describe('source arity extraction', () => {
  it('maps argument masks to counts', () => {
    expect(arityFromFlags('NGX_HTTP_SRV_CONF|NGX_HTTP_LOC_CONF|NGX_CONF_NOARGS|NGX_CONF_TAKE1')).toEqual({ min: 0, max: 1 });
    expect(arityFromFlags('NGX_HTTP_MAIN_CONF|NGX_CONF_TAKE13')).toEqual({ min: 1, max: 3 });
    expect(arityFromFlags('NGX_MAIL_SRV_CONF|NGX_CONF_FLAG')).toEqual({ min: 1, max: 1 });
    expect(arityFromFlags('NGX_HTTP_LOC_CONF|NGX_CONF_BLOCK|NGX_CONF_1MORE')).toEqual({ min: 1, max: null });
    expect(arityFromFlags('NGX_MAIN_CONF|NGX_CONF_BLOCK|NGX_CONF_NOARGS')).toEqual({ min: 0, max: 0 });
  });

  it('reads command tables through comments and assigns them to their module', () => {
    const source = `
static ngx_command_t  ngx_mail_proxy_commands[] = {
    { ngx_string("proxy"),
      NGX_MAIL_MAIN_CONF|NGX_MAIL_SRV_CONF|NGX_CONF_FLAG,
      ngx_conf_set_flag_slot, NGX_MAIL_SRV_CONF_OFFSET, 0, NULL },
    { ngx_string("proxy_timeout"),
      NGX_MAIL_MAIN_CONF
                        |NGX_MAIL_SRV_CONF|NGX_CONF_TAKE1,
      ngx_conf_set_msec_slot, NGX_MAIL_SRV_CONF_OFFSET, 0, NULL },
      ngx_null_command
};
ngx_module_t  ngx_mail_proxy_module = {
    NGX_MODULE_V1,
    &ngx_mail_proxy_module_ctx,            /* module context */
    ngx_mail_proxy_commands,               /* module directives */
    NGX_MAIL_MODULE,                       /* module type */
};`;
    expect(parseSourceFile(source, 'src/mail/ngx_mail_proxy_module.c')).toEqual([
      { name: 'proxy', module: 'ngx_mail_proxy_module', family: 'mail', min: 1, max: 1, block: false, handler: 'ngx_conf_set_flag_slot' },
      { name: 'proxy_timeout', module: 'ngx_mail_proxy_module', family: 'mail', min: 1, max: 1, block: false, handler: 'ngx_conf_set_msec_slot' },
    ]);
  });

  it('tells directives that refuse a repetition from those that only refuse some values', () => {
    const source = `
char *
ngx_conf_set_flag_slot(ngx_conf_t *cf, ngx_command_t *cmd, void *conf)
{
    if (*fp != NGX_CONF_UNSET) {
        return "is duplicate";
    }
}

static char *
ngx_http_set_rate_slot(ngx_conf_t *cf, ngx_command_t *cmd,
    void *conf)
{
    return ngx_conf_set_flag_slot(cf, cmd, conf);
}

static char *
ngx_http_limit_req(ngx_conf_t *cf, ngx_command_t *cmd, void *conf)
{
    for (i = 0; i < n; i++) {
        if (shm_zone == limits[i].shm_zone) {
            return "is duplicate";
        }
    }
}

static char *
ngx_http_index(ngx_conf_t *cf, ngx_command_t *cmd, void *conf)
{
    return NGX_CONF_OK;
}
`;
    const command = (name: string, handler: string): object => ({ name, family: 'http', handler });
    const commands = [
      command('gzip', 'ngx_conf_set_flag_slot'),
      command('limit_rate', 'ngx_http_set_rate_slot'),
      command('limit_req', 'ngx_http_limit_req'),
      command('index', 'ngx_http_index'),
    ];
    expect(uniqueDirectives(commands, new Map(parseHandlers(source)))).toEqual({ main: [], http: ['gzip', 'limit_rate'], stream: [], mail: [] });
  });
});
