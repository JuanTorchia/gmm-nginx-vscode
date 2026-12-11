import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  dockerContainerCommand,
  dockerImageCommand,
  errorLocation,
  errorMessage,
  isMainConfig,
  localCommand,
  mapContainerPath,
} from '../../client/src/configTest';

describe('nginx -t', () => {
  const config = path.join(path.sep, 'srv', 'site', 'nginx.conf');

  it('runs a local nginx on the config from its folder', () => {
    const command = localCommand('/usr/sbin/nginx', config);
    expect(command).toMatchObject({
      command: '/usr/sbin/nginx',
      args: ['-t', '-c', config],
      cwd: path.dirname(config),
      subject: 'nginx.conf',
    });
    expect(command.localPath('/srv/site/conf.d/app.conf')).toBe('/srv/site/conf.d/app.conf');
  });

  it('mounts the config folder read-only in a Docker image without network', () => {
    const command = dockerImageCommand('nginx:stable-alpine', config);
    expect(command.command).toBe('docker');
    expect(command.args).toEqual([
      'run', '--rm', '--network', 'none',
      '-v', `${path.dirname(config)}:/etc/nginx:ro`,
      'nginx:stable-alpine', 'nginx', '-t', '-c', '/etc/nginx/nginx.conf',
    ]);
    expect(command.localPath('/etc/nginx/conf.d/app.conf')).toBe(path.join(path.dirname(config), 'conf.d', 'app.conf'));
  });

  it('runs docker exec in a running container and maps /etc/nginx to the project when it has a config', () => {
    const withConfig = dockerContainerCommand('web', path.dirname(config));
    expect(withConfig).toMatchObject({ command: 'docker', args: ['exec', 'web', 'nginx', '-t'], subject: 'web' });
    expect(withConfig.localPath('/etc/nginx/nginx.conf')).toBe(config);
    expect(dockerContainerCommand('web', undefined).localPath('/etc/nginx/nginx.conf')).toBeUndefined();
  });

  it('keeps container paths outside /etc/nginx only when they exist locally', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-t-'));
    const file = path.join(dir, 'extra.conf');
    fs.writeFileSync(file, '');
    expect(mapContainerPath(file, '/srv/site')).toBe(file);
    expect(mapContainerPath('/opt/missing.conf', '/srv/site')).toBeUndefined();
    expect(mapContainerPath('/etc/nginxfoo/a.conf', '/srv/site')).toBeUndefined();
    fs.rmSync(dir, { recursive: true });
  });

  it('finds the file and line nginx blames', () => {
    const output = [
      'nginx: [emerg] unknown directive "foo" in /etc/nginx/conf.d/app.conf:12',
      'nginx: configuration file /etc/nginx/nginx.conf test failed',
    ].join('\n');
    expect(errorLocation(output)).toEqual({
      path: '/etc/nginx/conf.d/app.conf',
      line: 12,
      message: 'unknown directive "foo"',
      severity: 'emerg',
    });
    expect(errorLocation('nginx: the configuration file /etc/nginx/nginx.conf syntax is ok')).toBeUndefined();
  });

  it('describes the blamed line', () => {
    expect(errorMessage({ path: '/a.conf', line: 3, message: 'unknown directive "foo"', severity: 'emerg' })).toBe(
      'nginx -t: unknown directive "foo"'
    );
  });

  it('only treats configs with a top-level events, http or stream block as loadable on their own', () => {
    expect(isMainConfig('user nginx;\nevents {}\nhttp {\n}\n')).toBe(true);
    expect(isMainConfig('stream {\n}\n')).toBe(true);
    expect(isMainConfig('server {\n    listen 80;\n}\n')).toBe(false);
    expect(isMainConfig('    http {\n}')).toBe(false);
  });
});
