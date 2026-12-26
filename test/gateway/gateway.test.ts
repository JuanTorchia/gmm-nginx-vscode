import { TextDocument } from 'vscode-languageserver-textdocument';
import { isGatewayYaml, provideGatewayCompletions, provideGatewayHover, scanGatewayDocument, validateGatewayDocument } from '../../server/src/gateway';

function scan(text: string, name = 'gateway.yaml') {
  const document = TextDocument.create(`file:///workspace/${name}`, 'yaml', 1, text);
  return { document, state: scanGatewayDocument(document) };
}

describe('Gateway API support', () => {
  const tlsGateway = (apiVersion: string, kind: string) => `${apiVersion}\n${kind}
metadata:
  name: edge
spec:
  gatewayClassName: example
  listeners:
    - name: https
      protocol: HTTPS
      port: 443
`;

  it('recognizes inline comments on Gateway API discriminators and keeps TLS diagnostics', () => {
    const variants = [
      ['apiVersion: gateway.networking.k8s.io/v1', 'kind: Gateway'],
      ['apiVersion: gateway.networking.k8s.io/v1 # stable API', 'kind: Gateway'],
      ['apiVersion: gateway.networking.k8s.io/v1', 'kind: Gateway # edge entry point'],
      ['apiVersion: gateway.networking.k8s.io/v1 # stable API', 'kind: Gateway # edge entry point'],
    ];
    for (const [apiVersion, kind] of variants) {
      const text = tlsGateway(apiVersion, kind);
      expect(isGatewayYaml(text)).toBe(true);
      const state = scan(text).state;
      expect(state.resources).toHaveLength(1);
      expect(validateGatewayDocument(state, [state]).map((item) => item.code))
        .toContain('gateway-tls-certificate-required');
    }
  });

  it('handles quoted discriminators, YAML document separators, and negative lookalikes', () => {
    expect(isGatewayYaml(tlsGateway(
      'apiVersion: "gateway.networking.k8s.io/v1" # stable API',
      "kind: 'Gateway' # edge entry point",
    ))).toBe(true);
    expect(isGatewayYaml(`--- # first document
apiVersion: v1
kind: Service
---
apiVersion: gateway.networking.k8s.io/v1 # stable API
kind: Gateway # edge entry point
... # explicit document end
`)).toBe(true);
    for (const text of [
      '# apiVersion: gateway.networking.k8s.io/v1\n# kind: Gateway\n',
      'apiVersion: example.io/v1 # gateway.networking.k8s.io/v1\nkind: Gateway\n',
      'apiVersion: gateway.networking.k8s.io/v1\nkind: Service # Gateway\n',
      'apiVersion: gateway.networking.k8s.io/v1#not-a-comment\nkind: Gateway\n',
      'apiVersion:gateway.networking.k8s.io/v1\nkind:Gateway\n',
      'apiVersion: "gateway.networking.k8s.io/v1 # not a comment"\nkind: Gateway\n',
      'apiVersion: gateway.networking.k8s.io/v1\n---\nkind: Gateway\n',
      'apiVersion: *missing\nkind: Gateway\n',
    ]) expect(isGatewayYaml(text)).toBe(false);
  });

  it('detects v1 and v1beta1 resources and provides official-schema intelligence', () => {
    const text = `apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: edge
spec:
  gatewayClassName: example
  listeners:
    - name: web
      protocol: HTTP
      port: 80
---
apiVersion: gateway.networking.k8s.io/v1beta1
kind: ReferenceGrant
metadata:
  name: allow
`;
    const { document, state } = scan(text);
    expect(state.resources.map((resource) => resource.kind)).toEqual(['Gateway', 'ReferenceGrant']);
    const hover = provideGatewayHover(state, document, { line: 5, character: 5 });
    expect(hover?.contents).toEqual(expect.objectContaining({ value: expect.stringContaining('Gateway API v1.7.0 schema') }));
    const completions = provideGatewayCompletions(state, document, { line: 4, character: 2 });
    expect(completions.some((item) => item.label === 'spec')).toBe(false);

    const partial = scan('apiVersion: gateway.networking.k8s.io/v1\nkind: HTTPRoute\nmetadata:\n  name: route\nspec:\n  ', 'partial.yaml');
    expect(provideGatewayCompletions(partial.state, partial.document, { line: 5, character: 2 }).map((item) => item.label))
      .toEqual(expect.arrayContaining(['parentRefs', 'hostnames', 'rules']));
  });

  it('accepts a complete workspace without semantic diagnostics', () => {
    const gateway = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge, namespace: app }
spec:
  gatewayClassName: example
  listeners:
    - name: https
      hostname: app.example.com
      protocol: HTTPS
      port: 443
      tls:
        certificateRefs:
          - name: app-cert
`, 'gateway.yaml').state;
    const service = scan(`apiVersion: v1
kind: Service
metadata: { name: api, namespace: app }
spec:
  ports:
    - port: 8080
`, 'service.yaml').state;
    const route = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: api, namespace: app }
spec:
  parentRefs:
    - name: edge
      sectionName: https
  hostnames: [app.example.com]
  rules:
    - matches:
        - path: { type: PathPrefix, value: /api }
      backendRefs:
        - name: api
          port: 8080
`, 'route.yaml').state;
    const workspace = [gateway, service, route];
    expect(validateGatewayDocument(gateway, workspace)).toEqual([]);
    expect(validateGatewayDocument(route, workspace)).toEqual([]);
  });

  it('reports broken parents, listeners, hostnames, backends, grants, filters, TLS, and duplicate matches', () => {
    const gateway = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge, namespace: app }
spec:
  gatewayClassName: example
  listeners:
    - name: secure
      hostname: good.example.com
      protocol: HTTPS
      port: 443
`, 'gateway.yaml').state;
    const route = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: broken, namespace: app }
spec:
  parentRefs:
    - name: missing
    - name: edge
      sectionName: absent
    - name: edge
      sectionName: secure
  hostnames: [bad.example.com]
  rules:
    - matches: [{ path: { type: PathPrefix, value: / } }]
      filters:
        - type: RequestRedirect
        - type: URLRewrite
      backendRefs:
        - name: api
          namespace: other
          port: 9000
    - matches: [{ path: { type: PathPrefix, value: / } }]
`, 'route.yaml').state;
    const codes = [...validateGatewayDocument(gateway, [gateway, route]), ...validateGatewayDocument(route, [gateway, route])].map((item) => item.code);
    expect(codes).toEqual(expect.arrayContaining([
      'gateway-tls-certificate-required',
      'gateway-parent-not-found',
      'gateway-section-not-found',
      'gateway-hostname-not-covered',
      'gateway-backend-not-found',
      'gateway-reference-grant-required',
      'gateway-filter-config-missing',
      'gateway-filter-conflict',
      'gateway-duplicate-route-match',
    ]));
  });

  it('parses Helm scalar templates without treating them as missing workspace references', () => {
    const state = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: {{ .Values.name }}
spec:
  parentRefs:
    - name: {{ .Values.gateway }}
`, 'route.yaml').state;
    expect(state.resources).toHaveLength(1);
    expect(validateGatewayDocument(state, [state])).toEqual([]);
  });

  it('matches wildcard hostnames across several labels, as Gateway API v1.7.1 defines', () => {
    // https://github.com/kubernetes-sigs/gateway-api/blob/v1.7.1/apis/v1/httproute_types.go#L77-L95
    const cases: readonly (readonly [listener: string, route: string, covered: boolean])[] = [
      ['*.example.com', '*.example.com', true],
      ['*.example.com', 'test.example.com', true],
      ['*.example.com', 'foo.test.example.com', true],
      ['*.example.com', 'example.com', false],
      ['*.example.com', 'test.example.net', false],
      ['*.example.com', 'badexample.com', false],
      ['test.example.com', '*.example.com', true],
      ['foo.test.example.com', '*.example.com', true],
      ['example.com', '*.example.com', false],
      ['*.example.com', '*.test.example.com', true],
      ['*.test.example.com', '*.example.com', true],
      ['*.example.com', '*.example.net', false],
    ];
    for (const [listener, hostname, covered] of cases) {
      const state = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge }
spec:
  gatewayClassName: example
  listeners:
    - { name: web, hostname: "${listener}", protocol: HTTP, port: 80 }
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: app }
spec:
  parentRefs: [{ name: edge }]
  hostnames: ["${hostname}"]
`).state;
      const codes = validateGatewayDocument(state, [state]).map((item) => String(item.code));
      expect({ case: `${listener} and ${hostname}`, codes: codes }).toEqual({ case: `${listener} and ${hostname}`, codes: covered ? [] : ['gateway-hostname-not-covered'] });
    }
  });

  it('requires certificates and warns about options alone on listeners that terminate TLS', () => {
    // https://github.com/kubernetes-sigs/gateway-api/blob/v1.7.1/apis/v1/gateway_types.go#L672
    const warning = ['2 gateway-tls-options-only'];
    const error = ['1 gateway-tls-certificate-required'];
    const cases: readonly (readonly [protocol: string, tls: string, expected: readonly string[]])[] = [
      ['HTTPS', '{ options: { example.com/certificate: edge } }', warning],
      ['HTTPS', '{ mode: Terminate, options: { example.com/certificate: edge } }', warning],
      ['TLS', '{ mode: Terminate, options: { example.com/certificate: edge } }', warning],
      ['HTTPS', '{ certificateRefs: [{ name: edge }] }', []],
      ['HTTPS', '{ certificateRefs: [{ name: edge }], options: { example.com/certificate: edge } }', []],
      ['TLS', '{ mode: Passthrough }', []],
      ['TLS', '{ mode: Passthrough, options: { example.com/certificate: edge } }', []],
      ['HTTPS', '{ options: {} }', error],
      ['HTTPS', '{ certificateRefs: [], options: {} }', error],
      ['TLS', '{ mode: Terminate }', error],
    ];
    for (const [protocol, tls, expected] of cases) {
      const state = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge }
spec:
  gatewayClassName: example
  listeners:
    - name: secure
      protocol: ${protocol}
      port: 443
      tls: ${tls}
`).state;
      const codes = validateGatewayDocument(state, [state]).map((item) => `${item.severity} ${item.code}`);
      expect({ case: `${protocol} ${tls}`, codes: codes }).toEqual({ case: `${protocol} ${tls}`, codes: expected });
    }
  });
});
