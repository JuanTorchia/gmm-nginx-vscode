import * as fs from 'fs';
import * as path from 'path';
import { Diagnostic } from 'vscode-languageserver-types';
import { falsePositiveIssueUrl, provideFalsePositiveReports } from '../../server/src/codeactions/falsePositiveReport';
import { GATEWAY_RULE_IDS } from '../../server/src/gateway';
import { INGRESS_RULE_IDS, validateIngressYaml } from '../../server/src/ingress/providers';
import { scanIngressYaml } from '../../server/src/ingress/scanner';
import { Codes } from '../../server/src/validation/rules/shared';
import { lint } from '../helpers/lint';

const VERSIONS = { extension: '1.2.3', nginx: '1.26.2' };
const PRIVATE = 'events {}\nhttp {\n  server {\n    server_name intranet.corp.example;\n    proxy_pas http://10.1.2.3:8080;\n    location / { proxy_pass backend-secret; }\n  }\n}\n';
const PRIVATE_INGRESS = `apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: private-shop
  annotations:
    nginx.ingress.kubernetes.io/backend-protocol: "secret-value"
spec:
  ingressClassName: nginx
`;
const ALL_RULES = [...Object.values(Codes), ...INGRESS_RULE_IDS, ...GATEWAY_RULE_IDS];

function query(rule: string, versions: Parameters<typeof falsePositiveIssueUrl>[1] = VERSIONS): Record<string, string> {
  return Object.fromEntries(new URL(falsePositiveIssueUrl(rule, versions)!).searchParams);
}

describe('report false positive', () => {
  it('offers one action per rule and never marks it as preferred', () => {
    const diagnostics = lint(PRIVATE);
    const actions = provideFalsePositiveReports([...diagnostics, ...diagnostics]);
    expect(actions.map((action) => action.title).sort()).toEqual([
      'Report false positive (proxy-pass-scheme)',
      'Report false positive (unknown-directive)',
    ]);
    for (const action of actions) {
      expect(action.diagnostics).toHaveLength(2);
      expect(action.isPreferred).toBeUndefined();
      expect(action.edit).toBeUndefined();
    }
  });

  it('passes only the rule ID to the command', () => {
    const diagnostics = [...lint(PRIVATE), ...validateIngressYaml(scanIngressYaml(PRIVATE_INGRESS, 'file:///home/user/ingress.yaml'))];
    expect(JSON.stringify(diagnostics)).toMatch(/proxy_pas/);
    const commands = provideFalsePositiveReports(diagnostics).map((action) => action.command);
    expect(commands.map((command) => command?.arguments?.[0]).sort()).toEqual([
      'ingress-nginx-invalid-value',
      'ingress-nginx-retired',
      'proxy-pass-scheme',
      'unknown-directive',
    ]);
    expect(commands.every((command) => command?.arguments?.length === 1)).toBe(true);
    expect(JSON.stringify(commands)).not.toMatch(/intranet|proxy_pas|10\.1\.2\.3|secret|private|home/);
  });

  it('ignores diagnostics of other tools and unknown codes', () => {
    const [own] = lint(PRIVATE);
    const foreign: Diagnostic[] = [{ ...own, source: 'nginx -t' }, { ...own, source: 'yaml' }, { ...own, code: 'secret.example' }, { ...own, code: undefined }];
    expect(provideFalsePositiveReports(foreign)).toEqual([]);
  });

  it('builds a URL with only the rule and the two versions, for every rule', () => {
    for (const rule of ALL_RULES) {
      const url = new URL(falsePositiveIssueUrl(rule, VERSIONS)!);
      expect(url.origin + url.pathname).toBe('https://github.com/JuanTorchia/gmm-nginx-vscode/issues/new');
      expect(query(rule)).toEqual({
        template: 'false_positive.yml',
        rule,
        'extension-version': '1.2.3',
        'target-version': expect.stringMatching(/^(nginx 1\.26\.2|ingress-nginx controller-v[\d.]+|Gateway API v[\d.]+)$/),
      });
    }
  });

  it('reports the catalog release for Kubernetes rules and leaves out an unknown nginx version', () => {
    expect(query('syntax')['target-version']).toBe('nginx 1.26.2');
    expect(query('ingress-nginx-invalid-value')['target-version']).toMatch(/^ingress-nginx controller-v/);
    expect(query('gateway-filter-invalid')['target-version']).toMatch(/^Gateway API v/);
    expect(query('syntax', { extension: '1.2.3' })).toEqual({ template: 'false_positive.yml', rule: 'syntax', 'extension-version': '1.2.3' });
  });

  it('refuses anything that is not a rule ID', () => {
    for (const value of ['/etc/nginx/nginx.conf', 'syntax&body=x', undefined, ['syntax'], { rule: 'syntax' }]) {
      expect(falsePositiveIssueUrl(value, VERSIONS)).toBeUndefined();
    }
  });

  it.each([
    ['ingress/providers.ts', /'(ingress-nginx-[a-z-]+)'/g, INGRESS_RULE_IDS],
    ['gateway/index.ts', /'(gateway-[a-z-]+)'/g, GATEWAY_RULE_IDS],
  ])('knows every rule ID used in %s', (file, pattern, ids) => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../server/src', file), 'utf8');
    expect(new Set([...source.matchAll(pattern)].map((match) => match[1]))).toEqual(new Set(ids));
  });

  it('prefills fields that exist in the issue form', () => {
    const form = fs.readFileSync(path.resolve(__dirname, '../../.github/ISSUE_TEMPLATE/false_positive.yml'), 'utf8');
    const ids = [...form.matchAll(/^ {4}id: (.+)$/gm)].map((match) => match[1]);
    expect(ids).toEqual(expect.arrayContaining(['rule', 'extension-version', 'target-version']));
  });
});
