import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { Position, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { getIngressCatalog } from '../../server/src/ingress/catalog';
import {
  provideIngressCodeActions,
  provideIngressCompletions,
  provideIngressHover,
  validateIngressYaml,
} from '../../server/src/ingress/providers';
import { createIngressMigrationReport } from '../../server/src/ingress/report';
import { scanIngressYaml } from '../../server/src/ingress/scanner';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'ingress', name), 'utf8');

describe('ingress-nginx YAML support', () => {
  it('loads every documented annotation with a migration mapping for all targets', () => {
    const catalog = getIngressCatalog();
    expect(catalog.version).toBe('controller-v1.15.1');
    expect(catalog.annotations).toHaveLength(131);
    expect(catalog.annotations.every((entry) => entry.migration.gatewayApi && entry.migration.traefik && entry.migration.f5 && entry.migration.haproxy)).toBe(true);
    expect(catalog.haproxyMigrationSource).toContain('nginx-20260512.csv');
    expect(catalog.haproxyMigrationSourceSha256).toHaveLength(64);
    expect(catalog.annotations.find((entry) => entry.name.endsWith('/proxy-body-size'))?.migration.haproxy.portability).toBe('none');
    expect(catalog.annotations.find((entry) => entry.name.endsWith('/auth-type'))?.migration.haproxy.portability).toBe('none');
    expect(catalog.annotations.find((entry) => entry.name.endsWith('/default-backend'))?.migration.haproxy.portability).toBe('none');
    expect(catalog.annotations.find((entry) => entry.name.endsWith('/rewrite-target'))?.migration.haproxy.equivalent).toContain('haproxy.org/path-rewrite');
  });

  it('detects the official multi-document example and ignores a non-Ingress resource', () => {
    const document = scanIngressYaml(fixture('official-example.yaml'), 'file:///workspace/official-example.yaml');
    expect(document.ingresses).toHaveLength(1);
    expect(document.ingresses[0]).toMatchObject({ name: 'my-ingress', namespace: 'my-ns', kind: 'Ingress' });
    expect(document.annotations).toHaveLength(6);
    expect(document.annotations.some((annotation) => annotation.name.endsWith('/not-an-ingress'))).toBe(false);
  });

  it('recognizes a popular-chart style values ingress without flagging arbitrary values', () => {
    const ingress = scanIngressYaml(fixture('helm-values.yaml'), 'file:///workspace/values.yaml');
    expect(ingress.ingresses).toHaveLength(1);
    expect(ingress.annotations).toHaveLength(2);

    const unrelated = scanIngressYaml('service:\n  annotations:\n    nginx.ingress.kubernetes.io/rewrite-target: /\n', 'file:///workspace/values.yaml');
    expect(unrelated.ingresses).toHaveLength(0);
  });

  it('does not treat ingress-looking keys outside metadata.annotations as annotations', () => {
    const misplaced = scanIngressYaml(
      'apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: clean\nspec:\n  ingressClassName: other\n  nginx.ingress.kubernetes.io/rewrite-target: /\n',
      'file:///workspace/misplaced.yaml'
    );
    expect(misplaced.ingresses).toHaveLength(0);

    const embedded = scanIngressYaml(
      'apiVersion: v1\nkind: ConfigMap\ndata:\n  manifest: |\n    apiVersion: networking.k8s.io/v1\n    kind: Ingress\n    metadata:\n      annotations:\n        nginx.ingress.kubernetes.io/rewrite-target: /\n',
      'file:///workspace/configmap.yaml'
    );
    expect(embedded.ingresses).toHaveLength(0);
  });

  it('reports retirement once, risky snippets, misspellings, deprecations, and invalid values', () => {
    const text = `apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  name: bad\n  annotations:\n    nginx.ingress.kubernetes.io/configuration-snippet: |\n      add_header X-Test yes;\n    nginx.ingress.kubernetes.io/proxy-read-timeot: "5"\n    nginx.ingress.kubernetes.io/whitelist-source-range: "not-a-cidr"\n    nginx.ingress.kubernetes.io/use-regex: yes\nspec:\n  ingressClassName: nginx\n`;
    const diagnostics = validateIngressYaml(scanIngressYaml(text, 'file:///workspace/bad.yaml'));
    expect(diagnostics.filter((item) => item.code === 'ingress-nginx-retired')).toHaveLength(1);
    expect(diagnostics.some((item) => item.code === 'ingress-nginx-risky-snippet')).toBe(true);
    expect(diagnostics.some((item) => item.code === 'ingress-nginx-unknown-annotation' && typeof item.message === 'string' && item.message.includes('proxy-read-timeout'))).toBe(true);
    expect(diagnostics.some((item) => item.code === 'ingress-nginx-deprecated-annotation')).toBe(true);
    expect(diagnostics.some((item) => item.code === 'ingress-nginx-invalid-value' && typeof item.message === 'string' && item.message.includes('true'))).toBe(true);
  });

  it('handles quoted values with YAML comments', () => {
    const text = 'apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  annotations:\n    nginx.ingress.kubernetes.io/use-regex: "true" # intentional\n';
    const diagnostics = validateIngressYaml(scanIngressYaml(text, 'file:///workspace/comment.yaml'));
    expect(diagnostics.filter((item) => item.code === 'ingress-nginx-invalid-value')).toHaveLength(0);
  });

  it('provides scoped hover, completion, and the mapping code action only on annotations', () => {
    const text = fixture('official-example.yaml');
    const document = scanIngressYaml(text, 'file:///workspace/official-example.yaml');
    const use = document.annotations[0];
    const hover = provideIngressHover(document, use.keyRange.start);
    expect(hover?.contents).toEqual(expect.objectContaining({ value: expect.stringContaining('Gateway API') }));
    expect(provideIngressHover(document, Position.create(0, 0))).toBeNull();
    expect(provideIngressCompletions(document, Position.create(6, 9), '    nginx')).toHaveLength(131);
    expect(provideIngressCompletions(document, Position.create(6, 4), '    prox')).toHaveLength(0);
    expect(provideIngressCodeActions(document, use.keyRange)[0].command?.command).toBe('nginx.openIngressMigrationGuide');
    expect(provideIngressCodeActions(document, Range.create(0, 0, 0, 3))).toHaveLength(0);
  });

  it('builds a Markdown workspace report with inventory, risk, command, and post idea', () => {
    const root = path.resolve('report-workspace');
    const uri = pathToFileURL(path.join(root, 'official-example.yaml')).toString();
    const open = TextDocument.create(uri, 'yaml', 1, fixture('official-example.yaml'));
    const report = createIngressMigrationReport([root], [open]);
    expect(report).toContain('Ingress resources: **1**');
    expect(report).toContain('configuration-snippet');
    expect(report).toContain('ingress2gateway print --input-file');
    expect(report).toContain('Generated HTTPRoute drafts');
    expect(report).toContain('kind: HTTPRoute');
    expect(report).toContain('Gateway API semantic validation');
    expect(report).toContain('Post idea for juanchi.dev');
  });
});

