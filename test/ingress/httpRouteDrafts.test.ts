import * as path from 'path';
import { pathToFileURL } from 'url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { parse } from 'yaml';
import { createIngressMigrationReport } from '../../server/src/ingress/report';

interface Route {
  readonly text: string;
  readonly metadata: { readonly name: string; readonly namespace?: string };
  readonly spec: {
    readonly hostnames?: readonly string[];
    readonly rules: readonly { readonly matches?: readonly { readonly path: { readonly type: string; readonly value: string } }[]; readonly backendRefs?: readonly { readonly name: string; readonly port?: number }[] }[];
  };
}

function report(...manifests: readonly string[]): string {
  const root = path.resolve('report-workspace');
  return createIngressMigrationReport([root], manifests.map((text, index) => TextDocument.create(pathToFileURL(path.join(root, `manifest-${index}.yaml`)).toString(), 'yaml', 1, text)));
}

function routes(...manifests: readonly string[]): Route[] {
  return [...report(...manifests).matchAll(/```yaml\n([\s\S]*?)```/g)].map((match) => ({ ...(parse(match[1]) as Omit<Route, 'text'>), text: match[1] }));
}

function ingress(spec: string, annotations = ''): string {
  return `apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: shop\n${annotations ? `  annotations:\n${annotations}` : ''}spec:\n  ingressClassName: nginx\n${spec}`;
}

function rule(host: string | undefined, service: string, port = 'number: 8080', route = '/'): string {
  return `  - ${host ? `host: "${host}"\n    ` : ''}http: {paths: [{path: ${route}, pathType: Prefix, backend: {service: {name: ${service}, port: {${port}}}}}]}\n`;
}

const service = (name: string, port: number, namespace = ''): string =>
  `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${name}\n${namespace ? `  namespace: ${namespace}\n` : ''}spec:\n  ports: [{name: http, port: ${port}, targetPort: 3000}]\n`;

describe('HTTPRoute drafts of the migration report', () => {
  it('sends every host only to its own backend', () => {
    const text = ingress(`  rules:\n${rule('admin.example.com', 'admin')}${rule('www.example.com', 'web')}`);
    expect(routes(text).map((route) => [route.metadata.name, route.spec.hostnames, route.spec.rules.map((item) => item.backendRefs?.[0].name)])).toEqual([
      ['shop-admin.example.com', ['admin.example.com'], ['admin']],
      ['shop-www.example.com', ['www.example.com'], ['web']],
    ]);
    expect(report(text)).not.toContain('gateway-duplicate-route-match');
  });

  it('joins repeated hosts, keeps rules without host apart and keeps the name of a single route', () => {
    const drafts = routes(ingress(`  rules:\n${rule('a.example.com', 'one', undefined, '/one')}${rule('*.example.com', 'any')}${rule(undefined, 'all')}${rule('a.example.com', 'two', undefined, '/two')}`));
    expect(drafts.map((route) => [route.metadata.name, route.spec.hostnames, route.spec.rules.length])).toEqual([
      ['shop-a.example.com', ['a.example.com'], 2],
      ['shop-wildcard.example.com', ['*.example.com'], 1],
      ['shop-all-hosts', undefined, 1],
    ]);
    expect(routes(ingress(`  rules:\n${rule('a.example.com', 'one')}`))[0].metadata.name).toBe('shop-route');
  });

  it('gives different names to hosts that differ only in dots and dashes', () => {
    const names = routes(ingress(`  rules:\n${rule('a-b.com', 'one')}${rule('a.b.com', 'two')}`)).map((route) => route.metadata.name);
    expect(new Set(names).size).toBe(2);
  });

  it('resolves a named port from the Service of the same namespace, also in another file', () => {
    const [route] = routes(ingress(`  rules:\n${rule('a.example.com', 'api', 'name: http')}`), service('api', 9000, 'other'), service('api', 8080));
    expect(route.spec.rules[0].backendRefs).toEqual([{ name: 'api', port: 8080 }]);
    expect(route.text).not.toContain('NOT TRANSLATED');
  });

  it('marks a named port it cannot resolve instead of guessing', () => {
    const text = ingress(`  rules:\n${rule('a.example.com', 'api', 'name: http')}`);
    const [missing] = routes(text);
    expect(missing.spec.rules[0].backendRefs).toEqual([{ name: 'api' }]);
    expect(missing.text).toContain('# - path /: port "http" of Service default/api was not found in this workspace.');
    const [ambiguous] = routes(text, service('api', 8080), service('api', 9090));
    expect(ambiguous.spec.rules[0].backendRefs).toEqual([{ name: 'api' }]);
    expect(ambiguous.text).toContain('different numbers in this workspace (8080, 9090)');
  });

  it('drafts defaultBackend for unmatched paths, and for every host only without rules', () => {
    const backend = '  defaultBackend: {service: {name: fallback, port: {number: 80}}}\n';
    const drafts = routes(ingress(`${backend}  rules:\n${rule('a.example.com', 'root')}${rule('b.example.com', 'shop', undefined, '/shop')}`));
    expect(drafts.map((route) => [route.spec.hostnames?.[0], route.spec.rules.map((item) => item.backendRefs?.[0].name)])).toEqual([
      ['a.example.com', ['root']],
      ['b.example.com', ['shop', 'fallback']],
    ]);
    expect(drafts[1].spec.rules[1].matches).toBeUndefined();
    expect(routes(ingress(backend)).map((route) => [route.spec.hostnames, route.spec.rules])).toEqual([[undefined, [{ backendRefs: [{ name: 'fallback', port: 80 }] }]]]);
  });

  it('marks every ingress-nginx annotation, access control first', () => {
    const text = ingress(`  rules:\n${rule('a.example.com', 'one')}${rule('b.example.com', 'two')}`, [
      'proxy-body-size: 1g', 'auth-url: https://auth.example.com', 'whitelist-source-range: 10.0.0.0/8', 'made-up: "1"',
    ].map((line) => `    nginx.ingress.kubernetes.io/${line}\n`).join(''));
    for (const route of routes(text)) {
      expect([...route.text.matchAll(/^# - nginx\.ingress\.kubernetes\.io\/([\w-]+): (ACCESS CONTROL)?/gm)].map((match) => [match[1], match[2]])).toEqual([
        ['auth-url', 'ACCESS CONTROL'], ['whitelist-source-range', 'ACCESS CONTROL'], ['proxy-body-size', undefined], ['made-up', undefined],
      ]);
    }
    expect(report(text)).toContain('**Not translated: 4.**');
  });

  it('marks TLS only on the hosts it covers', () => {
    const text = ingress(`  tls: [{hosts: ["*.example.com"], secretName: wild}]\n  rules:\n${rule('a.example.com', 'one')}${rule('example.org', 'two')}`);
    const [covered, plain] = routes(text);
    expect(covered.text).toMatch(/# - TLS: .*Secret wild.*RequestRedirect/);
    expect(plain.text).not.toContain('TLS');
    const [noRedirect] = routes(text.replace('spec:', '  annotations:\n    nginx.ingress.kubernetes.io/ssl-redirect: "false"\nspec:'));
    expect(noRedirect.text).toMatch(/# - TLS: /);
    expect(noRedirect.text).not.toContain('redirects HTTP to HTTPS');
  });

  it('keeps the path of a backend that is not a Service and marks it', () => {
    const [route] = routes(ingress(`  rules:\n${rule('a.example.com', 'one')}  - host: a.example.com\n    http: {paths: [{path: /files, pathType: Prefix, backend: {resource: {kind: Bucket, name: files}}}]}\n`));
    expect(route.spec.rules[1]).toEqual({ matches: [{ path: { type: 'PathPrefix', value: '/files' } }] });
    expect(route.text).toContain('# - path /files: its backend is not');
  });

  it('keeps multi-line text inside the comments', () => {
    const [route] = routes(ingress(`  rules:\n${rule('a.example.com', 'one')}`, '    "nginx.ingress.kubernetes.io/x\\nkind: Secret": "1"\n'));
    expect(route.text).toContain('# - nginx.ingress.kubernetes.io/x kind: Secret');
  });
});
