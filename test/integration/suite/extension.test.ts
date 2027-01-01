import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const EXAMPLES = path.resolve(__dirname, '../../../../examples');
const EXTENSION_ID = 'gmm.gmm-nginx-vscode';

/** Opens a fixture; files whose name does not say nginx are switched to the nginx language. */
async function open(relative: string): Promise<vscode.TextDocument> {
  let doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, relative)));
  if (doc.languageId !== 'nginx') doc = await vscode.languages.setTextDocumentLanguage(doc, 'nginx');
  await vscode.window.showTextDocument(doc);
  return doc;
}

async function openExample(relative: string): Promise<vscode.TextDocument> {
  let doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(EXAMPLES, relative)));
  if (relative.endsWith('.conf') && doc.languageId !== 'nginx') {
    doc = await vscode.languages.setTextDocumentLanguage(doc, 'nginx');
  }
  await vscode.window.showTextDocument(doc);
  return doc;
}

async function waitFor<T>(probe: () => T | Thenable<T>, done: (value: T) => boolean, timeoutMs = 15000): Promise<T> {
  const start = Date.now();
  let value = await probe();
  while (!done(value) && Date.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    value = await probe();
  }
  return value;
}

suite('nginx extension', () => {
  suiteTeardown(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('detects nginx files by name and folder', async () => {
    assert.ok(vscode.extensions.getExtension(EXTENSION_ID), 'extension not found');
    for (const file of ['debian/nginx.conf', 'debian/sites-available/default', 'debian/conf.d/performance.conf', 'docker/templates/default.conf.template', 'ansible/roles/nginx/templates/vhost.conf.j2']) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, file)));
      assert.strictEqual(doc.languageId, 'nginx', file);
    }
  });

  test('keeps a multi-line Lua table inside its *_by_lua_block with the built-in Lua grammar', async () => {
    interface SyntaxToken {
      c: string;
      t: string;
    }
    const uri = vscode.Uri.file(path.join(FIXTURES, 'nginx-openresty-tables.conf'));
    const tokens = await vscode.commands.executeCommand<SyntaxToken[]>('_workbench.captureSyntaxTokens', uri);
    const braces = tokens.filter((token) => token.c === '}').map((token) => token.t);
    assert.deepStrictEqual(braces.slice(0, 4), [
      'source.nginx meta.embedded.block.lua source.lua string.quoted.double.lua',
      'source.nginx meta.embedded.block.lua source.lua punctuation.section.table.end.lua',
      'source.nginx meta.embedded.block.lua source.lua punctuation.section.table.end.lua',
      'source.nginx punctuation.section.block.end.nginx',
    ]);
    const proxyPass = tokens.find((token) => token.c === 'proxy_pass');
    assert.strictEqual(proxyPass?.t, 'source.nginx entity.name.function.directive.nginx');

    const fullUri = vscode.Uri.file(path.join(FIXTURES, 'nginx-openresty-full.conf'));
    const fullTokens = await vscode.commands.executeCommand<SyntaxToken[]>('_workbench.captureSyntaxTokens', fullUri);
    const setByLua = fullTokens.find((token) => token.c === 'set_by_lua_block');
    assert.strictEqual(setByLua?.t, 'source.nginx keyword.control.block.nginx');
    const computedVar = fullTokens.find((token) => token.c === '$computed_route');
    assert.strictEqual(computedVar?.t, 'source.nginx variable.other.nginx');
    const luaGreeting = fullTokens.find((token) => token.c === 'greeting');
    assert.ok(luaGreeting?.t.includes('meta.embedded.block.lua'), luaGreeting?.t);
  });

  test('reports no problems on a valid real-world config', async () => {
    const doc = await open('kitchen-sink.conf');
    const hovers = await waitFor(
      () => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(1, 3)),
      (h) => h.length > 0
    );
    assert.ok(hovers.length > 0, 'language server did not answer');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    // Only the information-level "certificate not found" hints, which this fixture's paths trigger.
    const problems = vscode.languages
      .getDiagnostics(doc.uri)
      .filter((d) => d.severity !== vscode.DiagnosticSeverity.Information);
    assert.deepStrictEqual(problems.map((d) => d.message), []);
  });

  test('reports errors in a broken config', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'nginx',
      content: 'events {}\nhttp {\n  server {\n    lisen 80;\n    location / { proxy_pass backend; }\n  }\n',
    });
    await vscode.window.showTextDocument(doc);
    const diagnostics = await waitFor(() => vscode.languages.getDiagnostics(doc.uri), (d) => d.length >= 3);
    const codes = diagnostics.map((d) => String(typeof d.code === 'object' ? d.code.value : d.code)).sort();
    assert.deepStrictEqual(codes, ['proxy-pass-scheme', 'syntax', 'unknown-directive']);
  });

  test('opens documented examples and reports their expected diagnostics', async () => {
    const production = await openExample('production-ready.conf');
    await waitFor(
      () => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', production.uri, new vscode.Position(4, 6)),
      (hovers) => hovers.length > 0
    );
    assert.deepStrictEqual(
      vscode.languages.getDiagnostics(production.uri).filter((item) => item.severity === vscode.DiagnosticSeverity.Error),
      []
    );

    const expectations: Array<[string, string]> = [
      ['diagnostics.conf', 'proxy-pass-scheme'],
      ['tls-security.conf', 'tls-weak-protocol'],
      ['ingress-nginx.yaml', 'ingress-nginx-risky-snippet'],
      ['gateway-api.yaml', 'gateway-tls-certificate-required'],
    ];
    for (const [file, code] of expectations) {
      const document = await openExample(file);
      const diagnostics = await waitFor(
        () => vscode.languages.getDiagnostics(document.uri),
        (items) => items.some((item) => String(typeof item.code === 'object' ? item.code.value : item.code) === code)
      );
      assert.ok(diagnostics.some((item) => String(typeof item.code === 'object' ? item.code.value : item.code) === code), file);
    }

    for (const file of ['certificate-checks.conf', 'proxy-conversion.conf']) {
      const document = await openExample(file);
      const symbols = await waitFor(
        () => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', document.uri),
        (items) => items.length > 0
      );
      assert.ok(symbols.length > 0, file);
    }
  });

  test('lints ingress-nginx annotations in YAML without touching other resources', async () => {
    const ingress = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, 'ingress/official-example.yaml')));
    assert.strictEqual(ingress.languageId, 'yaml');
    await vscode.window.showTextDocument(ingress);
    const diagnostics = await waitFor(
      () => vscode.languages.getDiagnostics(ingress.uri),
      (items) => items.some((item) => String(item.code) === 'ingress-nginx-retired')
    );
    assert.ok(diagnostics.some((item) => String(item.code) === 'ingress-nginx-risky-snippet'));

    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', ingress.uri, new vscode.Position(6, 20));
    const markdown = hovers.flatMap((hover) => hover.contents.map((content) => typeof content === 'string' ? content : 'value' in content ? content.value : '')).join('');
    assert.ok(markdown.includes('Gateway API'), markdown);

    const service = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: v1\nkind: Service\nmetadata:\n  annotations:\n    nginx.ingress.kubernetes.io/rewrite-target: "/"\n',
    });
    await vscode.window.showTextDocument(service);
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepStrictEqual(vscode.languages.getDiagnostics(service.uri), []);
  });

  test('completes annotation names only inside a recognized nginx Ingress', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: networking.k8s.io/v1\nkind: Ingress\nmetadata:\n  annotations:\n    nginx\nspec:\n  ingressClassName: nginx\n',
    });
    await vscode.window.showTextDocument(doc);
    const completions = await waitFor(
      () => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(4, 9)),
      (list) => list.items.some((item) => item.label === 'nginx.ingress.kubernetes.io/rewrite-target')
    );
    assert.ok(completions.items.some((item) => item.label === 'nginx.ingress.kubernetes.io/allowlist-source-range'));
  });

  test('validates and completes Gateway API YAML', async () => {
    const broken = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: gateway.networking.k8s.io/v1 # stable API\nkind: Gateway # edge entry point\nmetadata:\n  name: edge\nspec:\n  gatewayClassName: example\n  listeners:\n    - name: https\n      protocol: HTTPS\n      port: 443\n',
    });
    await vscode.window.showTextDocument(broken);
    const diagnostics = await waitFor(
      () => vscode.languages.getDiagnostics(broken.uri),
      (items) => items.some((item) => String(item.code) === 'gateway-tls-certificate-required')
    );
    assert.ok(diagnostics.some((item) => String(item.code) === 'gateway-tls-certificate-required'));

    const partial = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: gateway.networking.k8s.io/v1 # stable API\nkind: HTTPRoute # route\nmetadata:\n  name: route\nspec:\n  ',
    });
    await vscode.window.showTextDocument(partial);
    const completions = await waitFor(
      () => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', partial.uri, new vscode.Position(5, 2)),
      (list) => list.items.some((item) => item.label === 'rules')
    );
    assert.ok(completions.items.some((item) => item.label === 'parentRefs'));
  });

  test('lints TLS settings and fixes the protocols', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'nginx',
      content: 'events {}\nhttp {\n  ssl_protocols TLSv1 TLSv1.2;\n}\n',
    });
    await vscode.window.showTextDocument(doc);
    const [diagnostic] = await waitFor(() => vscode.languages.getDiagnostics(doc.uri), (d) => d.length > 0);
    assert.strictEqual(String(diagnostic?.code), 'tls-weak-protocol');
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, diagnostic.range);
    const fix = actions.find((action) => action.kind?.value === 'quickfix');
    assert.ok(fix?.edit, 'no quick fix offered');
    await vscode.workspace.applyEdit(fix.edit);
    assert.strictEqual(doc.lineAt(2).text, '  ssl_protocols TLSv1.2 TLSv1.3;');
  });

  test('suggests a misspelled directive and fixes only its name', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'nginx',
      content: 'events {}\nhttp {\n  server {\n    location / {\n      proxy_pas http://backend; # keep\n    }\n  }\n}\n',
    });
    await vscode.window.showTextDocument(doc);
    const diagnostic = await waitFor(
      () => vscode.languages.getDiagnostics(doc.uri),
      (items) => items.some((item) => String(item.code) === 'unknown-directive' && item.message.includes('proxy_pass'))
    ).then((items) => items.find((item) => String(item.code) === 'unknown-directive'));
    assert.ok(diagnostic, 'no directive typo diagnostic');
    assert.strictEqual(doc.getText(diagnostic.range), 'proxy_pas');

    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, diagnostic.range);
    const fix = actions.find((action) => action.title === 'Replace with "proxy_pass"');
    assert.ok(fix?.edit, 'no directive typo quick fix offered');
    await vscode.workspace.applyEdit(fix.edit);
    assert.strictEqual(doc.lineAt(4).text, '      proxy_pass http://backend; # keep');
  });

  test('offers to report a false positive after the fix, with only the rule ID', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'nginx',
      content: 'events {}\nhttp {\n  server {\n    server_name secret.example.com;\n    location / { proxy_pas http://backend; }\n  }\n}\n',
    });
    await vscode.window.showTextDocument(doc);
    const diagnostics = await waitFor(() => vscode.languages.getDiagnostics(doc.uri), (items) => items.some((item) => String(item.code) === 'unknown-directive'));
    const typo = diagnostics.find((item) => String(item.code) === 'unknown-directive');
    assert.ok(typo, 'no unknown-directive diagnostic');
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, typo.range, 'quickfix');
    // VS Code may append its own actions after the ones of the extension.
    assert.deepStrictEqual(actions.slice(0, 2).map((action) => action.title), ['Replace with "proxy_pass"', 'Report false positive (unknown-directive)']);
    assert.deepStrictEqual(actions.filter((action) => action.isPreferred).map((action) => action.title), ['Replace with "proxy_pass"']);
    assert.strictEqual(actions[1].command?.command, 'nginx.reportFalsePositive');
    assert.deepStrictEqual(actions[1].command?.arguments, ['unknown-directive']);
    assert.ok((await vscode.commands.getCommands()).includes('nginx.reportFalsePositive'));
  });

  test('completes, hovers, outlines and formats', async () => {
    const doc = await open('docker/default.conf');
    const completions = await waitFor(
      () => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', doc.uri, new vscode.Position(8, 8)),
      (list) => list.items.some((item) => item.label === 'proxy_pass')
    );
    const labels = completions.items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
    assert.ok(labels.includes('proxy_pass'), 'proxy_pass not offered inside location');
    assert.ok(!labels.includes('worker_processes'), 'main-context directive offered inside location');

    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(1, 6));
    const markdown = hovers.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : ''))).join('');
    assert.ok(markdown.includes('ngx_http_core_module'), markdown);

    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', doc.uri);
    assert.strictEqual(symbols[0]?.name, 'server');

    const messy = await vscode.workspace.openTextDocument({ language: 'nginx', content: 'events {}\nhttp {\nserver {\n# keep\nlisten 80;\n}\n}\n' });
    const edits = await waitFor(
      () => vscode.commands.executeCommand<vscode.TextEdit[] | undefined>('vscode.executeFormatDocumentProvider', messy.uri, { tabSize: 2, insertSpaces: true }),
      (result) => (result?.length ?? 0) > 0
    );
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.set(messy.uri, edits ?? []);
    await vscode.workspace.applyEdit(workspaceEdit);
    assert.strictEqual(messy.getText(), 'events {}\nhttp {\n  server {\n    # keep\n    listen 80;\n  }\n}\n');
  });

  test('follows include globs and upstreams across files', async () => {
    const main = await open('workspace/etc/nginx/nginx.conf');
    const includes = await vscode.commands.executeCommand<vscode.Location[]>('vscode.executeDefinitionProvider', main.uri, new vscode.Position(4, 15));
    assert.deepStrictEqual(includes.map((l) => path.basename(l.uri.fsPath)), ['gzip.conf', 'upstreams.conf']);

    const site = await open('workspace/etc/nginx/sites-enabled/api.conf');
    const upstream = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
      'vscode.executeDefinitionProvider',
      site.uri,
      new vscode.Position(5, 30)
    );
    const target = upstream[0] && ('targetUri' in upstream[0] ? upstream[0].targetUri : upstream[0].uri);
    assert.strictEqual(target && path.basename(target.fsPath), 'upstreams.conf');
  });

  test('renames an upstream used through a variable and explains when it cannot', async () => {
    const content = 'upstream rename_v1 { server 127.0.0.1; }\nmap $arg_v $rename_target { default rename_v1; }\nserver { location / { proxy_pass http://$rename_target; } }\n';
    const doc = await vscode.workspace.openTextDocument({ language: 'nginx', content });
    await vscode.window.showTextDocument(doc);
    const rename = () => vscode.commands.executeCommand<vscode.WorkspaceEdit>('vscode.executeDocumentRenameProvider', doc.uri, new vscode.Position(0, 12), 'rename_v2');
    await vscode.workspace.applyEdit(await rename());
    assert.strictEqual(doc.getText(), content.replace(/rename_v1/g, 'rename_v2'));

    const composed = new vscode.WorkspaceEdit();
    composed.insert(doc.uri, new vscode.Position(3, 0), 'server { location / { proxy_pass http://rename_$arg_v; } }\n');
    await vscode.workspace.applyEdit(composed);
    await assert.rejects(async () => rename(), /Cannot rename upstream "rename_v2": .*:4 /);
  });

  test('opens Caddy and Traefik conversions beside the nginx source', async () => {
    const source = await open('debian/sites-available/app.example.com');
    const sourceEditor = vscode.window.activeTextEditor!;
    sourceEditor.selection = new vscode.Selection(new vscode.Position(49, 4), new vscode.Position(49, 4));

    await vscode.commands.executeCommand('nginx.convertToCaddy');
    const caddy = vscode.window.activeTextEditor?.document;
    assert.ok(caddy?.getText().includes('reverse_proxy 127.0.0.1:3000'));
    assert.ok(caddy?.getText().includes('# TODO'));

    await vscode.window.showTextDocument(source);
    vscode.window.activeTextEditor!.selection = sourceEditor.selection;
    await vscode.commands.executeCommand('nginx.convertToTraefik');
    const traefik = vscode.window.activeTextEditor?.document;
    assert.strictEqual(traefik?.languageId, 'yaml');
    assert.ok(traefik?.getText().includes('http:\n  routers:'));
    assert.ok(traefik?.getText().includes('loadBalancer:'));
  });

  test('hides the CertView lens while CertView is not installed', async () => {
    const doc = await open('certs/site.conf');
    const links = await waitFor(
      () => vscode.commands.executeCommand<vscode.DocumentLink[]>('vscode.executeLinkProvider', doc.uri),
      (l) => l.length > 0
    );
    assert.strictEqual(links.length, 1);
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
    assert.deepStrictEqual(lenses.filter((lens) => lens.command?.command === 'nginx.openInCertView'), []);
  });

  test('summarizes the referenced certificate on hover', async () => {
    const doc = await open('certs/site.conf');
    const hovers = await waitFor(
      () => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(3, 22)),
      (h) => h.length > 0
    );
    const markdown = hovers.flatMap((h) => h.contents.map((c) => (typeof c === 'string' ? c : 'value' in c ? c.value : ''))).join('');
    assert.ok(markdown.includes('**Certificate** `example.pem`'), markdown);
    assert.ok(markdown.includes('DNS:www.example.test'), markdown);
    assert.ok(markdown.includes('command:nginx.openInCertView'), markdown);
  });

  test('maps nginx -t errors to a diagnostic on the blamed line', async function () {
    if (process.platform === 'win32') this.skip();
    const nginx = vscode.workspace.getConfiguration('nginx');
    await nginx.update('executablePath', path.join(FIXTURES, 'nginx-t', 'fake-nginx'), vscode.ConfigurationTarget.Global);
    try {
      const config = vscode.Uri.file(path.join(FIXTURES, 'nginx-t', 'nginx.conf'));
      // The error message waits for a click, so the command is not awaited.
      void vscode.commands.executeCommand('nginx.testConfiguration', config);
      const found = await waitFor(
        () => vscode.languages.getDiagnostics(config).filter((d) => d.source === 'nginx -t'),
        (d) => d.length > 0
      );
      assert.deepStrictEqual(
        found.map((d) => [d.range.start.line, d.message]),
        [[1, 'unknown directive "foo"']]
      );
    } finally {
      await nginx.update('executablePath', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
