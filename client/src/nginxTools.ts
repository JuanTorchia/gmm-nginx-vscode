import { ChildProcess, execFile, spawn } from 'child_process';
import * as path from 'path';
import {
  commands,
  Diagnostic,
  DiagnosticCollection,
  DiagnosticSeverity,
  EventEmitter,
  OutputChannel,
  Position,
  ProgressLocation,
  Pseudoterminal,
  QuickPickItem,
  Range,
  Selection,
  TextDocument,
  Uri,
  window,
  workspace,
} from 'vscode';
import {
  DEFAULT_DOCKER_IMAGE,
  dockerContainerCommand,
  dockerImageCommand,
  errorLocation,
  errorMessage,
  isMainConfig,
  localCommand,
  TestCommand,
  TestRunner,
} from './configTest';
import { FileTail, logPaths } from './logs';
import { trusted } from './workspaceTrust';

const TIMEOUT_MS = 30_000;
const POLL_MS = 500;
const OPEN_SETTINGS = 'Open Settings';
const SHOW_OUTPUT = 'Show Output';
const NGINX_CONFIG_GLOB = '**/{nginx.conf,*.nginx,*.nginxconf,*.conf}';
const EXCLUDE_GLOB = '**/node_modules/**';

interface ToolSettings {
  readonly runner: TestRunner;
  readonly nginxPath: string;
  readonly dockerImage: string;
  readonly dockerContainer: string;
}

function readSettings(): ToolSettings {
  const config = workspace.getConfiguration('nginx');
  const runner = config.get<string>('testRunner');
  return {
    runner: runner === 'docker-image' || runner === 'docker-container' ? runner : 'local',
    nginxPath: config.get<string>('executablePath', '').trim(),
    dockerImage: config.get<string>('dockerImage', '').trim() || DEFAULT_DOCKER_IMAGE,
    dockerContainer: config.get<string>('dockerContainer', '').trim(),
  };
}

/** The current file when nginx can load it on its own, otherwise the workspace's shortest-path `nginx.conf`. */
async function findMainConfig(current: Uri | undefined): Promise<Uri | undefined> {
  if (current?.scheme === 'file') {
    const document = await workspace.openTextDocument(current);
    if (document.languageId === 'nginx' && isMainConfig(document.getText())) return current;
  }
  const candidates = await workspace.findFiles('**/nginx.conf', EXCLUDE_GLOB);
  return candidates.sort((a, b) => a.fsPath.length - b.fsPath.length)[0];
}

/** Runs `nginx -t` locally, in a Docker image or in a running container, like the JetBrains plugin. */
export async function testConfiguration(target: Uri | undefined, output: OutputChannel, diagnostics: DiagnosticCollection): Promise<void> {
  if (!trusted()) return;
  await workspace.saveAll(false);
  diagnostics.clear();
  const settings = readSettings();
  if (settings.runner === 'docker-container' && settings.dockerContainer === '') {
    await missingSetup('Set nginx.dockerContainer to the name of the running container.');
    return;
  }
  const config = await findMainConfig(target ?? window.activeTextEditor?.document.uri);
  if (config === undefined && settings.runner !== 'docker-container') {
    await window.showWarningMessage(
      'No nginx configuration to test. Open a config with a top-level events or http block, or add an nginx.conf to the workspace.'
    );
    return;
  }
  const command = testCommand(settings, config?.fsPath);
  const result = await window.withProgress(
    { location: ProgressLocation.Notification, title: `nginx -t: testing ${command.subject}` },
    () => run(command)
  );
  output.appendLine(`$ ${command.command} ${command.args.join(' ')}`);
  output.appendLine(result.output || '(no output)');
  output.appendLine('');
  if (result.notFound) {
    await missingSetup(
      settings.runner === 'local'
        ? `${command.command} was not found. Install nginx, set nginx.executablePath, or run nginx -t in Docker with nginx.testRunner.`
        : 'docker was not found on PATH. Install it or set nginx.testRunner to local.'
    );
    return;
  }
  if (result.passed) {
    void window.showInformationMessage(`nginx -t: ${command.subject} is valid`);
    return;
  }
  const location = errorLocation(result.output);
  const local = location && command.localPath(location.path);
  const actions = [SHOW_OUTPUT];
  if (location && local) {
    const range = new Range(location.line - 1, 0, location.line - 1, Number.MAX_SAFE_INTEGER);
    const diagnostic = new Diagnostic(range, errorMessage(location).replace(/^nginx -t: /, ''), DiagnosticSeverity.Error);
    diagnostic.source = 'nginx -t';
    diagnostics.set(Uri.file(local), [diagnostic]);
    actions.unshift(`Go to ${path.basename(local)}:${location.line}`);
  }
  const choice = await window.showErrorMessage(`nginx -t: ${command.subject} has errors`, ...actions);
  if (choice === SHOW_OUTPUT) output.show(true);
  else if (choice && location && local) {
    const position = new Position(location.line - 1, 0);
    await window.showTextDocument(Uri.file(local), { selection: new Selection(position, position) });
  }
}

function testCommand(settings: ToolSettings, config: string | undefined): TestCommand {
  switch (settings.runner) {
    case 'docker-image':
      return dockerImageCommand(settings.dockerImage, config as string);
    case 'docker-container':
      return dockerContainerCommand(settings.dockerContainer, config && path.dirname(config));
    default:
      return localCommand(settings.nginxPath || 'nginx', config as string);
  }
}

function run(command: TestCommand): Promise<{ passed: boolean; notFound: boolean; output: string }> {
  return new Promise((resolve) => {
    execFile(command.command, [...command.args], { cwd: command.cwd, timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`.trim();
      const code = (error as NodeJS.ErrnoException | null)?.code;
      resolve({ passed: error === null, notFound: code === 'ENOENT', output: output || (error?.message ?? '') });
    });
  });
}

async function missingSetup(message: string): Promise<void> {
  const choice = await window.showWarningMessage(`Cannot run nginx -t. ${message}`, OPEN_SETTINGS);
  if (choice === OPEN_SETTINGS) {
    await commands.executeCommand('workbench.action.openSettings', 'nginx.testRunner nginx.executablePath nginx.docker');
  }
}

type LogSource = { readonly kind: 'file'; readonly file: string } | { readonly kind: 'container'; readonly name: string };

/** Log files the workspace's nginx configs write to and that exist on this machine. */
async function configuredLogFiles(): Promise<string[]> {
  const files = new Set<string>();
  for (const uri of await workspace.findFiles(NGINX_CONFIG_GLOB, EXCLUDE_GLOB, 500)) {
    let document: TextDocument;
    try {
      document = await workspace.openTextDocument(uri);
    } catch {
      continue;
    }
    if (document.languageId !== 'nginx') continue;
    for (const target of logPaths(document.getText())) {
      const candidate = path.resolve(path.dirname(uri.fsPath), target);
      try {
        if ((await workspace.fs.stat(Uri.file(candidate))).type & 1) files.add(candidate);
      } catch {
        // Logs that only exist on the server are not offered.
      }
    }
  }
  return [...files];
}

/** Lets the user pick a log and follows it in a terminal tab, like the JetBrains NGINX Logs tool window. */
export async function followLog(): Promise<void> {
  if (!trusted()) return;
  const container = readSettings().dockerContainer;
  const items: (QuickPickItem & { source?: LogSource })[] = (await configuredLogFiles()).map((file) => ({
    label: path.basename(file),
    description: file,
    source: { kind: 'file', file },
  }));
  if (container) items.push({ label: `docker: ${container}`, description: 'docker logs --follow', source: { kind: 'container', name: container } });
  items.push({ label: 'Choose a log file…' });
  const picked = await window.showQuickPick(items, { title: 'Follow nginx Log' });
  if (!picked) return;
  let source = picked.source;
  if (!source) {
    const chosen = await window.showOpenDialog({ canSelectMany: false, openLabel: 'Follow', title: 'Select an nginx Log File' });
    if (!chosen?.[0]) return;
    source = { kind: 'file', file: chosen[0].fsPath };
  }
  const name = source.kind === 'file' ? `nginx log: ${path.basename(source.file)}` : `nginx log: docker: ${source.name}`;
  window.createTerminal({ name, pty: source.kind === 'file' ? fileTerminal(source.file) : containerTerminal(source.name) }).show();
}

// Terminals need CRLF line endings.
const toTerminal = (text: string): string => text.replace(/\r?\n/g, '\r\n');

function fileTerminal(file: string): Pseudoterminal {
  const write = new EventEmitter<string>();
  const tail = new FileTail(file);
  let timer: NodeJS.Timeout | undefined;
  const poll = (): void => {
    const text = tail.read();
    if (text) write.fire(toTerminal(text));
  };
  return {
    onDidWrite: write.event,
    open: (): void => {
      poll();
      timer = setInterval(poll, POLL_MS);
    },
    close: (): void => clearInterval(timer),
  };
}

function containerTerminal(container: string): Pseudoterminal {
  const write = new EventEmitter<string>();
  let child: ChildProcess | undefined;
  return {
    onDidWrite: write.event,
    open: (): void => {
      child = spawn('docker', ['logs', '--follow', '--tail', '200', container], { windowsHide: true });
      const forward = (chunk: Buffer): void => write.fire(toTerminal(chunk.toString('utf8')));
      child.stdout?.on('data', forward);
      child.stderr?.on('data', forward);
      child.on('error', () => write.fire('docker was not found on PATH.\r\n'));
    },
    close: (): void => {
      child?.kill();
    },
  };
}
