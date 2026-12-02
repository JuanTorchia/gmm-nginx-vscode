import * as path from 'path';
import { pathToFileURL } from 'url';
import { provideCertificateLenses, OPEN_IN_CERTVIEW_COMMAND } from '../../server/src/codelens/certificateLens';
import { provideDefinition } from '../../server/src/navigation/definitionProvider';
import { provideDocumentLinks } from '../../server/src/navigation/documentLinkProvider';
import { createPathResolver, globToRegExp, PathResolver, uriToPath } from '../../server/src/navigation/pathResolver';
import { isNginxFileName, findUpstreamDefinitions } from '../../server/src/navigation/upstreamIndex';
import { parseNginx } from '../../server/src/parser/parser';
import { fixturePath, readFixture } from '../helpers/lint';

const WS = fixturePath('workspace');
const NGINX = path.join(WS, 'etc/nginx');
const rel = (file: string): string => path.relative(WS, file).split(path.sep).join('/');

describe('path resolution', () => {
  const resolver = new PathResolver(path.join(NGINX, 'sites-enabled/api.conf'), [WS]);

  it('resolves relative paths against the nginx prefix', () => {
    expect(resolver.prefixDirectory()).toBe(NGINX);
    expect(resolver.resolve('mime.types').map(rel)).toEqual(['etc/nginx/mime.types']);
  });

  it('expands globs in sorted order', () => {
    expect(resolver.resolve('conf.d/*.conf').map(rel)).toEqual(['etc/nginx/conf.d/gzip.conf', 'etc/nginx/conf.d/upstreams.conf']);
    expect(resolver.resolve('conf.d/[u]*.conf').map(rel)).toEqual(['etc/nginx/conf.d/upstreams.conf']);
  });

  it('maps absolute production paths into the workspace', () => {
    expect(resolver.resolve('/etc/nginx/sites-enabled/*').map(rel)).toEqual(['etc/nginx/sites-enabled/api.conf']);
    expect(resolver.resolve('/etc/nginx/conf.d/gzip.conf').map(rel)).toEqual(['etc/nginx/conf.d/gzip.conf']);
  });

  it('prefers the workspace copy over the same path on this machine', () => {
    // POSIX view of whatever path the resolver builds, so the fake disk works on Windows too.
    const posix = (p: string): string => p.replace(/^[a-zA-Z]:/, '').replace(/\\/g, '/');
    const files = ['/etc/nginx/nginx.conf', '/etc/nginx/conf.d/live.conf', '/ws/nginx.conf', '/ws/conf.d/copy.conf'];
    const dirs: Record<string, string[]> = { '/': ['etc', 'ws'], '/etc': ['nginx'], '/etc/nginx': ['conf.d'], '/etc/nginx/conf.d': ['live.conf'], '/ws': ['conf.d'], '/ws/conf.d': ['copy.conf'] };
    const fakeFs = {
      isFile: (p: string) => files.includes(posix(p)),
      isDirectory: (p: string) => posix(p) in dirs,
      list: (p: string) => dirs[posix(p)] ?? [],
    };
    const copy = new PathResolver(path.resolve('/ws/nginx.conf'), [path.resolve('/ws')], fakeFs);
    expect(copy.resolve('/etc/nginx/conf.d/*.conf').map(posix)).toEqual(['/ws/conf.d/copy.conf']);
    const live = new PathResolver(path.resolve('/etc/nginx/nginx.conf'), [], fakeFs);
    expect(live.resolve('/etc/nginx/conf.d/*.conf').map(posix)).toEqual(['/etc/nginx/conf.d/live.conf']);
  });

  it('does not match a bare mask against the workspace root', () => {
    expect(new PathResolver(path.join(WS, 'x.conf'), [WS]).resolve('/opt/*.conf')).toEqual([]);
  });

  it('returns nothing for missing files', () => {
    expect(resolver.resolve('missing/*.conf')).toEqual([]);
    expect(resolver.resolve('/nowhere/file.conf')).toEqual([]);
  });

  it('converts globs and URIs', () => {
    expect(globToRegExp('*.c[!x]nf').test('a.conf')).toBe(true);
    expect(globToRegExp('a?.conf').test('ab.conf')).toBe(true);
    expect(globToRegExp('a[.conf').test('a[.conf')).toBe(true);
    expect(uriToPath('untitled:1')).toBeUndefined();
    expect(createPathResolver('untitled:1', [])).toBeUndefined();
  });
});

describe('go to definition', () => {
  const file = path.join(NGINX, 'sites-enabled/api.conf');
  const doc = parseNginx(readFixture('workspace/etc/nginx/sites-enabled/api.conf'), pathToFileURL(file).toString());
  const context = { paths: new PathResolver(file, [WS]), workspaceRoots: [WS] };

  it('jumps from proxy_pass to an upstream in another file', () => {
    const [location] = provideDefinition(doc, { line: 5, character: 30 }, context);
    expect(rel(uriToPath(location!.uri)!)).toBe('etc/nginx/conf.d/upstreams.conf');
    expect(location!.range.start).toEqual({ line: 0, character: 9 });
  });

  it('jumps to an upstream in the same file first', () => {
    const local = parseNginx('upstream u { server a; }\nserver { location / { proxy_pass http://u; } }', 'file:///x.conf');
    expect(provideDefinition(local, { line: 1, character: 37 }, { workspaceRoots: [] })).toEqual([
      { uri: 'file:///x.conf', range: { start: { line: 0, character: 9 }, end: { line: 0, character: 10 } } },
    ]);
  });

  it('jumps to named locations', () => {
    const [location] = provideDefinition(doc, { line: 6, character: 25 }, context);
    expect(location!.range.start.line).toBe(9);
  });

  it('opens every file an include glob matches', () => {
    const main = parseNginx(readFixture('workspace/etc/nginx/nginx.conf'), 'u');
    const targets = provideDefinition(main, { line: 4, character: 15 }, { paths: new PathResolver(path.join(NGINX, 'nginx.conf'), [WS]), workspaceRoots: [WS] });
    expect(targets.map((t) => rel(uriToPath(t.uri)!))).toEqual(['etc/nginx/conf.d/gzip.conf', 'etc/nginx/conf.d/upstreams.conf']);
  });

  it('returns nothing for variables, addresses and directive names', () => {
    const other = parseNginx('location / { proxy_pass http://127.0.0.1:8080; }\nlocation /b { proxy_pass $up; }', 'u');
    expect(provideDefinition(other, { line: 0, character: 30 }, { workspaceRoots: [WS] })).toEqual([]);
    expect(provideDefinition(other, { line: 1, character: 27 }, { workspaceRoots: [WS] })).toEqual([]);
    expect(provideDefinition(other, { line: 0, character: 15 }, { workspaceRoots: [WS] })).toEqual([]);
  });

  it('indexes only nginx files', () => {
    expect(isNginxFileName('/a/nginx.conf')).toBe(true);
    expect(isNginxFileName('/a/sites-enabled/default')).toBe(true);
    expect(isNginxFileName('/a/readme.md')).toBe(false);
    expect(findUpstreamDefinitions('nope', [WS])).toEqual([]);
  });
});

describe('document links and CertView lenses', () => {
  const file = fixturePath('certs/site.conf');
  const doc = parseNginx(readFixture('certs/site.conf'), pathToFileURL(file).toString());
  const paths = new PathResolver(file, [fixturePath('.')]);

  it('links certificates and single-file includes', () => {
    const links = provideDocumentLinks(doc, paths);
    expect(links.map((l) => path.basename(uriToPath(l.target!)!))).toEqual(['example.pem']);
    const main = parseNginx(readFixture('workspace/etc/nginx/nginx.conf'), 'u');
    const includeLinks = provideDocumentLinks(main, new PathResolver(path.join(NGINX, 'nginx.conf'), [WS]));
    expect(includeLinks.map((l) => path.basename(uriToPath(l.target!)!))).toEqual(['mime.types', 'api.conf']);
    expect(provideDocumentLinks(doc, undefined)).toEqual([]);
  });

  it('offers Open in CertView for existing certificates only', () => {
    const lenses = provideCertificateLenses(doc, paths);
    expect(lenses).toHaveLength(1);
    expect(lenses[0]!.command).toMatchObject({ command: OPEN_IN_CERTVIEW_COMMAND, title: '$(shield) Open in CertView' });
    expect(path.basename(uriToPath(lenses[0]!.command!.arguments![0] as string)!)).toBe('example.pem');
    const missing = parseNginx('ssl_certificate /none.pem;\nssl_certificate $var;', pathToFileURL(file).toString());
    expect(provideCertificateLenses(missing, paths)).toEqual([]);
    expect(provideCertificateLenses(doc, undefined)).toEqual([]);
  });
});
