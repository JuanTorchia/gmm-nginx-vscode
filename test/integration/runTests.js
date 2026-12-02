const fs = require('fs');
const path = require('path');
const { runTests } = require('@vscode/test-electron');

const demo = process.argv.includes('--demo');

async function main() {
  const extensionDevelopmentPath = [path.resolve(__dirname, '../../')];
  const extensionTestsPath = path.resolve(__dirname, './out/suite/index');
  const workspace = path.resolve(__dirname, demo ? '../../docs/demo' : '../fixtures');
  const launchArgs = [workspace, '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes'];

  if (demo) {
    // Screenshots use their own profile so the theme and layout never leak into test runs.
    const userDataDir = path.resolve(__dirname, '../../.vscode-test/demo-user-data');
    fs.mkdirSync(path.join(userDataDir, 'User'), { recursive: true });
    fs.writeFileSync(
      path.join(userDataDir, 'User', 'settings.json'),
      JSON.stringify({
        'workbench.colorTheme': 'Default Dark Modern',
        'window.newWindowDimensions': 'maximized',
        'window.zoomLevel': 0.5,
        'editor.minimap.enabled': false,
        'editor.fontSize': 15,
        'workbench.startupEditor': 'none',
        'workbench.tips.enabled': false,
        'chat.disableAIFeatures': true,
        'workbench.secondarySideBar.defaultVisibility': 'hidden',
        'editor.hover.delay': 100,
        'git.enabled': false,
        'editor.detectIndentation': false,
        'editor.tabSize': 4,
      })
    );
    launchArgs.push(`--user-data-dir=${userDataDir}`, '--disable-gpu', '--ozone-platform=x11');
    // Load a local CertView checkout next to this extension to capture the hand-off.
    if (process.env.CERTVIEW_PATH) extensionDevelopmentPath.push(path.resolve(process.env.CERTVIEW_PATH));
  } else {
    launchArgs.push('--disable-extensions');
  }

  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs,
      extensionTestsEnv: demo ? { NGINX_DEMO_CAPTURE: '1' } : {},
    });
  } catch (err) {
    console.error('Integration tests failed:', err);
    process.exit(1);
  }
}

main();
