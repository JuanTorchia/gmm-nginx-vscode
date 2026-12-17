import { getCatalog } from '../../server/src/catalog/catalog';
import { enclosingBlock, provideCompletions } from '../../server/src/completion/completionProvider';
import { parseNginx } from '../../server/src/parser/parser';

/** Completes at the `|` marker. */
function complete(textWithCursor: string) {
  const offset = textWithCursor.indexOf('|');
  if (offset === -1 || textWithCursor.indexOf('|', offset + 1) !== -1) throw new Error('Expected exactly one cursor marker');
  const text = textWithCursor.slice(0, offset) + textWithCursor.slice(offset + 1);
  const before = text.slice(0, offset).split('\n');
  const position = { line: before.length - 1, character: before[before.length - 1]!.length };
  return provideCompletions(parseNginx(text, 'u'), getCatalog(), position, before[before.length - 1]!);
}

const labels = (items: { label: string }[]): string[] => items.map((item) => item.label);

describe('directive completion', () => {
  it('offers only directives valid in the enclosing context', () => {
    const inLocation = labels(complete('events {}\nhttp {\n server {\n  location / {\n   |\n  }\n }\n}'));
    expect(inLocation).toEqual(expect.arrayContaining(['proxy_pass', 'try_files', 'if']));
    expect(inLocation).not.toContain('server_name');
    expect(inLocation).not.toContain('worker_processes');

    const inEvents = labels(complete('events {\n  |\n}\nhttp {}'));
    expect(inEvents).toEqual(expect.arrayContaining(['worker_connections', 'use']));
    expect(inEvents).not.toContain('listen');

    const inUpstream = labels(complete('events {}\nhttp { upstream u {\n  |\n} }'));
    expect(inUpstream).toEqual(expect.arrayContaining(['server', 'keepalive', 'least_conn']));
  });

  it('uses the stream vocabulary inside stream', () => {
    const items = complete('events {}\nstream {\n server {\n  |\n }\n}');
    expect(labels(items)).toContain('proxy_pass');
    expect(labels(items)).not.toContain('location');
  });

  it('builds snippets for blocks, choices and simple directives', () => {
    const items = complete('events {}\nhttp {\n  |\n}');
    const byLabel = (label: string) => items.find((item) => item.label === label)!;
    expect(byLabel('server').insertText).toBe('server {\n\t$0\n}');
    expect(byLabel('upstream').insertText).toBe('upstream $1 {\n\t$0\n}');
    expect(byLabel('gzip').insertText).toBe('gzip ${1|on,off|};');
    expect(byLabel('root').insertText).toBe('root $1;');
    expect(byLabel('gzip').documentation).toMatchObject({ kind: 'markdown' });
  });

  it('sorts NGINX Plus-only directives after open source ones', () => {
    const items = complete('events {}\nhttp {\n  |\n}');
    expect(items.find((item) => item.label === 'keyval_zone')!.sortText!.startsWith('1')).toBe(true);
  });

  it('offers nothing inside map blocks or Lua code', () => {
    expect(complete('events {}\nhttp { map $a $b {\n  |\n} }')).toEqual([]);
    expect(complete('events {}\nhttp { server { location / { content_by_lua_block {\n  |\n} } } }')).toEqual([]);
  });

  it('offers OpenResty *_by_lua_block directives in their valid contexts', () => {
    const inLocation = complete('events {}\nhttp { server { location / {\n  |\n} } }');
    expect(inLocation.find((i) => i.label === 'content_by_lua_block')?.insertText).toBe('content_by_lua_block {\n\t$0\n}');
    expect(inLocation.find((i) => i.label === 'set_by_lua_block')?.insertText).toBe('set_by_lua_block $1 {\n\t$0\n}');
    expect(labels(inLocation)).not.toContain('init_by_lua_block');
    expect(labels(inLocation)).not.toContain('preread_by_lua_block');

    const inUpstream = labels(complete('events {}\nhttp { upstream u {\n  |\n} }'));
    expect(inUpstream).toContain('balancer_by_lua_block');
    expect(inUpstream).not.toContain('content_by_lua_block');

    const inStream = labels(complete('events {}\nstream {\n  |\n}'));
    expect(inStream).toContain('preread_by_lua_block');
    expect(inStream).not.toContain('set_by_lua_block');
  });
});

describe('value completion', () => {
  it('offers keyword values', () => {
    expect(labels(complete('events {}\nhttp {\n  gzip |\n}'))).toEqual(['on', 'off']);
  });

  it('offers upstream names with the right scheme', () => {
    const text = 'events {}\nhttp {\n upstream api { server a; }\n server { location / {\n  proxy_pass |\n } }\n}';
    expect(labels(complete(text))).toEqual(['http://api']);
    const stream = 'events {}\nstream {\n upstream db { server a:1; }\n server {\n  proxy_pass |\n }\n}';
    expect(labels(complete(stream))).toEqual(['db']);
  });

  it('returns nothing in the middle of unknown arguments', () => {
    expect(complete('events {}\nhttp {\n  root /var/|\n}')).toEqual([]);
  });
});

describe('enclosingBlock', () => {
  it('handles unclosed blocks while typing', () => {
    const doc = parseNginx('http {\n server {\n  ', 'u');
    expect(enclosingBlock(doc.directives, { line: 2, character: 2 })!.name).toBe('server');
  });
});
