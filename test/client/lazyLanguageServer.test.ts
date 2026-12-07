// Jest has no mock for the `vscode` module; the helper only needs it for its defaults.
jest.mock('vscode', () => ({ workspace: {} }), { virtual: true });

import { createStartOnce, startWhenNginxAppears } from '../../client/src/lazyLanguageServer';

type FakeDoc = { languageId: string; getText?(): string };

function setup(openDocs: FakeDoc[]) {
  let onOpen: ((d: FakeDoc) => void) | undefined;
  let onChange: ((event: { document: FakeDoc }) => void) | undefined;
  const dispose = jest.fn();
  const start = jest.fn();
  const context = { subscriptions: [] as { dispose(): void }[] };
  startWhenNginxAppears(context as never, start, {
    textDocuments: () => openDocs,
    onDidOpenTextDocument: (listener) => {
      onOpen = listener;
      return { dispose };
    },
    onDidChangeTextDocument: (listener) => {
      onChange = listener;
      return { dispose };
    },
  });
  return { start, dispose, context, open: (d: FakeDoc) => onOpen?.(d), change: (d: FakeDoc) => onChange?.({ document: d }) };
}

describe('startWhenNginxAppears', () => {
  it('starts immediately when an nginx document is already open', () => {
    const { start, context } = setup([{ languageId: 'plaintext' }, { languageId: 'nginx' }]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(context.subscriptions).toHaveLength(0);
  });

  it('waits while only other languages are open', () => {
    const { start, open } = setup([{ languageId: 'properties' }]);
    open({ languageId: 'ini' });
    expect(start).not.toHaveBeenCalled();
  });

  it('starts once when the first nginx document opens and stops listening', () => {
    const { start, dispose, open, context } = setup([]);
    expect(context.subscriptions).toHaveLength(2);
    open({ languageId: 'nginx' });
    expect(start).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalled();
  });

  it('starts for an ingress-nginx YAML document but ignores unrelated YAML', () => {
    const { start, open } = setup([]);
    open({ languageId: 'yaml', getText: () => 'kind: Service\nmetadata:\n  name: api\n' });
    expect(start).not.toHaveBeenCalled();
    open({ languageId: 'yaml', getText: () => 'kind: Ingress\nmetadata:\n  annotations:\n    nginx.ingress.kubernetes.io/rewrite-target: /\n' });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('ignores an ingress annotation host embedded in an unrelated URL', () => {
    const { start, open } = setup([]);
    open({
      languageId: 'yaml',
      getText: () => 'kind: ConfigMap\ndata:\n  homepage: https://example.com/nginx.ingress.kubernetes.io/rewrite-target\n',
    });
    expect(start).not.toHaveBeenCalled();
  });

  it('starts when an initially blank YAML document becomes an nginx Ingress', () => {
    const { start, change } = setup([]);
    change({ languageId: 'yaml', getText: () => 'kind: Ingress\nspec:\n  ingressClassName: nginx\n' });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('starts for a Gateway API YAML document', () => {
    const { start, open } = setup([]);
    open({ languageId: 'yaml', getText: () => 'apiVersion: gateway.networking.k8s.io/v1\nkind: HTTPRoute\n' });
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe('createStartOnce', () => {
  it('runs the start action once and shares its result', async () => {
    const start = jest.fn().mockResolvedValue(true);
    const server = createStartOnce(start);
    expect(server.hasStarted()).toBe(false);
    const [first, second] = await Promise.all([server.start(), server.start()]);
    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
    expect(server.hasStarted()).toBe(true);
  });
});
