import { TextDocument } from 'vscode-languageserver-textdocument';
import { provideGatewayCompletions, provideGatewayHover, scanGatewayDocument, validateGatewayDocument } from '../../server/src/gateway';

function scan(text: string, name = 'gateway.yaml') {
  const document = TextDocument.create(`file:///workspace/${name}`, 'yaml', 1, text);
  return { document, state: scanGatewayDocument(document) };
}

describe('Gateway API support', () => {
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
});
