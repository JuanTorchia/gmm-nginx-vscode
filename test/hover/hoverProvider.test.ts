import { getCatalog } from '../../server/src/catalog/catalog';
import { provideHover } from '../../server/src/hover/hoverProvider';
import { parseNginx } from '../../server/src/parser/parser';

const hoverText = (text: string, line: number, character: number): string | undefined => {
  const hover = provideHover(parseNginx(text, 'u'), getCatalog(), { line, character });
  return hover ? (hover.contents as { value: string }).value : undefined;
};

describe('hover', () => {
  it('shows syntax, default, context, module link and docs', () => {
    const value = hoverText('events {}\nhttp {\n  gzip on;\n}', 2, 3)!;
    expect(value).toContain('```nginx\ngzip on | off;\n```');
    expect(value).toContain('**Default:** `gzip off;`');
    expect(value).toContain('**Context:** `http`, `server`, `location`, `if in location`');
    expect(value).toContain('[ngx_http_gzip_module](https://nginx.org/en/docs/http/ngx_http_gzip_module.html#gzip)');
  });

  it('shows the variant for the current context', () => {
    const value = hoverText('events {}\nstream { server { proxy_pass db; } }', 1, 20)!;
    expect(value).toContain('ngx_stream_proxy_module');
    expect(value).not.toContain('ngx_http_proxy_module');
  });

  it('marks NGINX Plus directives and versions', () => {
    expect(hoverText('events {}\nhttp { keyval_zone zone=a:1m; }', 1, 8)).toContain('NGINX Plus only');
    expect(hoverText('events {}\nhttp { aio on; }', 1, 8)).toContain('since 0.8.11');
  });

  it('returns null on arguments and unknown directives', () => {
    expect(hoverText('events {}\nhttp { gzip on; }', 1, 13)).toBeUndefined();
    expect(hoverText('events {}\nhttp { foo on; }', 1, 8)).toBeUndefined();
  });

  it('documents OpenResty *_by_lua_block directives for http and stream contexts', () => {
    const httpHover = hoverText('events {}\nhttp { server { location / { content_by_lua_block { ngx.say(1) } } } }', 1, 32)!;
    expect(httpHover).toContain('ngx_http_lua_module');
    expect(httpHover).toContain('OpenResty');
    expect(httpHover).not.toContain('ngx_stream_lua_module');

    const streamHover = hoverText('events {}\nstream { server { content_by_lua_block { ngx.say(1) } } }', 1, 22)!;
    expect(streamHover).toContain('ngx_stream_lua_module');
    expect(streamHover).not.toContain('ngx_http_lua_module');

    const setHover = hoverText('events {}\nhttp { server { location / { set_by_lua_block $res { return 1 } } } }', 1, 32)!;
    expect(setHover).toContain('set_by_lua_block $res { ... }');
  });
});
