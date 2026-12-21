import * as fs from 'fs';
import * as path from 'path';

const vscode = {
  workspace: { isTrusted: false, saveAll: jest.fn(), getConfiguration: jest.fn(() => ({ get: () => undefined })) },
  window: { showWarningMessage: jest.fn(), showQuickPick: jest.fn() },
};
jest.mock('vscode', () => vscode, { virtual: true });
jest.mock('child_process', () => ({ execFile: jest.fn(), spawn: jest.fn() }));

import { execFile, spawn } from 'child_process';
import { followLog, testConfiguration } from '../../client/src/nginxTools';
import { untrustedConfiguration } from '../../client/src/workspaceTrust';

describe('Workspace Trust', () => {
  beforeEach(() => jest.clearAllMocks());

  it('declares limited support and restricts the settings that choose what runs', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8'));
    const untrusted = manifest.capabilities?.untrustedWorkspaces;
    expect(untrusted?.supported).toBe('limited');
    expect(untrusted.description).toBeTruthy();
    expect(untrusted.restrictedConfigurations).toEqual(['nginx.executablePath', 'nginx.testRunner', 'nginx.dockerImage', 'nginx.dockerContainer']);
    for (const key of untrusted.restrictedConfigurations) expect(manifest.contributes.configuration.properties[key]).toBeDefined();
  });

  it('does not run nginx -t in an untrusted workspace', async () => {
    await testConfiguration(undefined, {} as never, { clear: jest.fn() } as never);
    expect(vscode.workspace.saveAll).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('untrusted'));
  });

  it('does not follow logs in an untrusted workspace', async () => {
    await followLog();
    expect(vscode.window.showQuickPick).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('untrusted'));
  });

  it('turns off the CVE check that runs nginx -v when no version is configured', () => {
    const params = { items: [{ section: 'nginx' }, { section: 'other' }] };
    expect(untrustedConfiguration(params, [{ version: '', cve: { enable: true } }, { cve: { enable: true } }])).toEqual([
      { version: '', cve: { enable: false } },
      { cve: { enable: true } },
    ]);
    expect(untrustedConfiguration(params, [{ version: '1.26.2', cve: { enable: true } }, null])).toEqual([
      { version: '1.26.2', cve: { enable: true } },
      null,
    ]);
  });
});
