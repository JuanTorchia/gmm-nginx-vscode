/**
 * Screenshot capture for the README, run with `npm run demo:capture` under Xvfb.
 * Not part of the test run: index.ts only loads this file when NGINX_DEMO_CAPTURE is set.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const DEMO = process.env.NGINX_DEMO_WORKSPACE ?? path.resolve(__dirname, '../../../../docs/demo');
const OUT = path.resolve(__dirname, '../../../../docs/images/frames');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function shot(name: string): void {
  fs.mkdirSync(OUT, { recursive: true });
  execFileSync('import', ['-window', 'root', path.join(OUT, `${name}.png`)]);
}

async function open(relative: string, line = 0, character = 0): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(path.join(DEMO, relative));
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  const position = new vscode.Position(line, character);
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  return editor;
}

async function type(text: string, frame?: string): Promise<void> {
  for (const ch of text) {
    await vscode.commands.executeCommand('type', { text: ch });
    await sleep(60);
  }
  await vscode.commands.executeCommand('editor.action.triggerSuggest');
  await sleep(900);
  if (frame) shot(frame);
}

suite('demo capture', () => {
  suiteSetup(async () => {
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await sleep(3000);
  });

  // A fresh editor per scene, so no hover or suggestion widget leaks into the next shot.
  setup(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('syntax highlighting and outline', async () => {
    await open('sites-available/app.conf', 13, 0);
    await vscode.commands.executeCommand('outline.focus');
    await sleep(2500);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    shot('01-highlighting');
  });

  test('diagnostics', async () => {
    await open('sites-available/broken.conf', 6, 20);
    await sleep(2500);
    await vscode.commands.executeCommand('workbench.actions.view.problems');
    await sleep(1500);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(1500);
    shot('02-diagnostics');
    await vscode.commands.executeCommand('workbench.action.closePanel');
  });

  test('hover documentation', async () => {
    await open('sites-available/app.conf', 17, 12);
    await sleep(1000);
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(2000);
    shot('03-hover');
  });

  test('context-aware completion', async () => {
    const editor = await open('sites-available/app.conf', 20, 0);
    await sleep(800);
    await vscode.commands.executeCommand('type', { text: '        ' });
    shot('04-completion-0');
    await type('pr', '04-completion-1');
    await type('oxy_re', '04-completion-2');
    await type('ad_', '04-completion-3');
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
    await sleep(400);
    await vscode.commands.executeCommand('type', { text: '90s' });
    await vscode.commands.executeCommand('cursorEnd');
    await sleep(800);
    shot('04-completion-4');
    await vscode.commands.executeCommand('workbench.action.files.revert');
    void editor;
  });

  test('formatting', async () => {
    await open('sites-available/messy.conf', 0, 0);
    await sleep(1500);
    shot('05-format-0');
    await vscode.commands.executeCommand('editor.action.formatDocument');
    await sleep(1500);
    shot('05-format-1');
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  test('go to upstream', async () => {
    await open('sites-available/app.conf', 17, 32);
    await sleep(1000);
    await vscode.commands.executeCommand('editor.action.peekDefinition');
    await sleep(2500);
    shot('06-peek-upstream');
    await vscode.commands.executeCommand('closeReferenceSearch');
  });

  test('open certificate in CertView', async () => {
    await open('sites-available/app.conf', 13, 4);
    await sleep(2500);
    shot('07-certview-lens');
    if (!vscode.extensions.getExtension('gmm.certview')) return;
    await vscode.commands.executeCommand('nginx.openInCertView', vscode.Uri.file(path.join(DEMO, 'ssl/example.pem')).toString());
    await sleep(4000);
    shot('08-certview-open');
  });
});
