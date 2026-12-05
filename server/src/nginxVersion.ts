import { execFile } from 'child_process';
import { parseVersion } from './validation/cve/advisories';

const TIMEOUT_MS = 5000;

/**
 * The nginx version to check for known vulnerabilities: the configured one, or
 * what `nginx -v` prints (`nginx version: nginx/1.26.2`, `openresty/1.25.3.2`).
 * Undefined when neither is available.
 */
export async function resolveNginxVersion(configured: string, executable: string): Promise<string | undefined> {
  if (configured) {
    const version = parseVersion(configured);
    return version ? version.join('.') : undefined;
  }
  return detectNginxVersion(executable || 'nginx');
}

const detected = new Map<string, Promise<string | undefined>>();

/** Runs `<executable> -v` once per executable; nginx prints the version on stderr. */
export function detectNginxVersion(executable: string): Promise<string | undefined> {
  let pending = detected.get(executable);
  if (!pending) {
    pending = new Promise((resolve) => {
      execFile(executable, ['-v'], { timeout: TIMEOUT_MS, windowsHide: true }, (error, stdout, stderr) => {
        resolve(error ? undefined : versionFromOutput(`${stderr}\n${stdout}`));
      });
    });
    detected.set(executable, pending);
  }
  return pending;
}

export function versionFromOutput(output: string): string | undefined {
  const match = /version:\s*\S*?\/(\d+\.\d+\.\d+)/.exec(output);
  return match?.[1];
}
