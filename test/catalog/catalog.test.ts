import { getCatalog } from '../../server/src/catalog/catalog';
import { ContextResolver, variantsForContext } from '../../server/src/catalog/context';
import { parseSyntax } from '../../server/src/catalog/syntax';
import { parseNginx, walkDirectives } from '../../server/src/parser/parser';

describe('syntax arity', () => {
  it.each([
    ['proxy_pass URL;', 'proxy_pass', 1, 1],
    ['add_header name value [always];', 'add_header', 2, 3],
    ['server_name name ...;', 'server_name', 1, Infinity],
    ['error_page code ... [=[response]] uri;', 'error_page', 2, Infinity],
    ['location [ = | ~ | ~* | ^~ ] uri { ... }', 'location', 1, 2],
    ['access_log path [format [buffer=size] [gzip[=level]] [flush=time] [if=condition]];', 'access_log', 1, 6],
    ['server address [parameters];', 'server', 1, Infinity],
    ['events { ... }', 'events', 0, 0],
    ['stub_status;', 'stub_status', 0, 0],
    ["perl module::function|'sub { ... }';", 'perl', 1, 1],
    ["perl_set $variable module::function|'sub { ... }';", 'perl_set', 2, 2],
  ])('%s', (syntax, name, min, max) => {
    expect(parseSyntax(syntax, name).arity).toEqual({ min, max });
  });

  it('detects blocks and keyword choices', () => {
    expect(parseSyntax('http { ... }', 'http').block).toBe(true);
    expect(parseSyntax('gzip on | off;', 'gzip').choices).toEqual(['on', 'off']);
    expect(parseSyntax('auth_basic string | off;', 'auth_basic').choices).toBeUndefined();
  });
});

describe('catalog', () => {
  const catalog = getCatalog();

  it('covers the official directive index', () => {
    expect([...catalog.all()].length).toBeGreaterThan(800);
    expect(catalog.get('proxy_pass').map((v) => v.family).sort()).toEqual(['http', 'stream']);
  });

  it('accepts the argument nginx still takes in stub_status (required before 1.7.5)', () => {
    expect(catalog.get('stub_status').map((v) => v.arity)).toEqual([{ min: 0, max: 1 }]);
  });

  it('merges syntax forms of one module', () => {
    const [ret] = catalog.get('return').filter((v) => v.family === 'http');
    expect(ret!.arity).toEqual({ min: 1, max: 2 });
  });

  it('knows which blocks hold directives', () => {
    expect(catalog.isContainerContext('upstream')).toBe(true);
    expect(catalog.isContainerContext('map')).toBe(false);
  });
});

describe('context resolution', () => {
  const catalog = getCatalog();
  const contextOf = (text: string, name: string) => {
    const doc = parseNginx(text, 'u');
    const directive = [...walkDirectives(doc.directives)].find((d) => d.name === name)!;
    return new ContextResolver(catalog, doc).contextOf(directive);
  };

  it('resolves http, stream and if contexts', () => {
    expect(contextOf('events {}\nhttp { server { location / { if ($a) { return 1; } } } }', 'return')).toMatchObject({
      family: 'http',
      names: ['if in location', 'if'],
    });
    expect(contextOf('events {}\nstream { server { listen 1; } }', 'listen')).toMatchObject({ family: 'stream', names: ['server'] });
    expect(contextOf('events { use epoll; }', 'use').names).toEqual(['events']);
  });

  it('treats map, types and unknown blocks as opaque', () => {
    expect(contextOf('events {}\nhttp { map $a $b { default 1; } }', 'default').opaque).toBe(true);
    expect(contextOf('events {}\nhttp { foo { bar 1; } }', 'bar').opaque).toBe(true);
  });

  it('infers the family of include fragments', () => {
    const stream = contextOf('upstream db { server 10.0.0.1:5432; }\nserver { listen 5432; proxy_pass db; }', 'listen');
    expect(stream.family).toBe('stream');
    const http = contextOf('server { listen 80; location / { root /x; } }', 'listen');
    expect(http.family).toBe('http');
  });

  it('filters variants by context', () => {
    const doc = parseNginx('events {}\nhttp { upstream u { server a; } }', 'u');
    const server = [...walkDirectives(doc.directives)].find((d) => d.name === 'server')!;
    const allowed = variantsForContext(catalog.get('server'), new ContextResolver(catalog, doc).contextOf(server));
    expect(allowed.map((v) => v.module)).toEqual(['ngx_http_upstream_module']);
  });
});
