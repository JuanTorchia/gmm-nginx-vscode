import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileTail, INITIAL_BYTES, logPaths } from '../../client/src/logs';

describe('nginx logs', () => {
  it('reads error_log and access_log paths, skipping targets that are not files', () => {
    const text = [
      'error_log /var/log/nginx/error.log warn;',
      'http {',
      '  access_log logs/access.log main;',
      '  access_log "/var/log/nginx/quoted.log";',
      '  access_log off;',
      '  error_log stderr;',
      '  access_log syslog:server=unix:/dev/log;',
      '  error_log memory:32m debug;',
      '  access_log /var/log/nginx/$host.log;',
      '  access_log logs/access.log combined;',
      '}',
    ].join('\n');
    expect(logPaths(text)).toEqual(['/var/log/nginx/error.log', 'logs/access.log', '/var/log/nginx/quoted.log']);
  });

  describe('FileTail', () => {
    let dir: string;
    let file: string;
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-log-'));
      file = path.join(dir, 'error.log');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true }));

    it('starts with the end of the file, then returns what is appended', () => {
      fs.writeFileSync(file, 'x'.repeat(INITIAL_BYTES + 10));
      const tail = new FileTail(file);
      expect(tail.read()).toBe('x'.repeat(INITIAL_BYTES));
      expect(tail.read()).toBe('');
      fs.appendFileSync(file, 'new line\n');
      expect(tail.read()).toBe('new line\n');
    });

    it('starts over when the file is rotated', () => {
      fs.writeFileSync(file, 'old old old\n');
      const tail = new FileTail(file);
      tail.read();
      fs.writeFileSync(file, 'new\n');
      expect(tail.read()).toBe('new\n');
    });

    it('waits for a file that does not exist yet', () => {
      const tail = new FileTail(file);
      expect(tail.read()).toBe('');
      fs.writeFileSync(file, 'first\n');
      expect(tail.read()).toBe('first\n');
    });
  });
});
