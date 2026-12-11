import * as fs from 'fs';

export const INITIAL_BYTES = 64 * 1024;

// error_log /var/log/nginx/error.log warn;   access_log logs/access.log main;
const LOG_DIRECTIVE = /^\s*(?:error_log|access_log)\s+("[^"]+"|'[^']+'|[^\s;]+)/gm;

/** Paths of `error_log` / `access_log` in a config, without `off`, `syslog:`, `stderr`, `memory:` or variable targets. */
export function logPaths(text: string): string[] {
  const paths = [...text.matchAll(LOG_DIRECTIVE)]
    .map((match) => match[1].replace(/^["']|["']$/g, ''))
    .filter((target) => target !== 'off' && target !== 'stderr' && !target.startsWith('syslog:') && !target.startsWith('memory:') && !target.includes('$'));
  return [...new Set(paths)];
}

/** Reads a growing log file: first its last [INITIAL_BYTES], then whatever is appended; starts over when it is rotated. */
export class FileTail {
  private position: number | undefined;

  constructor(private readonly file: string) {}

  read(): string {
    let length: number;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the log file the user chose to follow
      length = fs.statSync(this.file).size;
    } catch {
      this.position = 0;
      return '';
    }
    if (this.position === undefined) this.position = Math.max(0, length - INITIAL_BYTES);
    if (length < this.position) this.position = 0;
    if (length === this.position) return '';
    const buffer = Buffer.alloc(length - this.position);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the log file the user chose to follow
    const fd = fs.openSync(this.file, 'r');
    try {
      fs.readSync(fd, buffer, 0, buffer.length, this.position);
    } finally {
      fs.closeSync(fd);
    }
    this.position = length;
    return buffer.toString('utf8');
  }
}
