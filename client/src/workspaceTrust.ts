import { window, workspace } from 'vscode';

/** nginx -t loads the config's modules and Docker runs what the settings name, so both wait for Workspace Trust. */
export function trusted(): boolean {
  if (workspace.isTrusted) return true;
  void window.showWarningMessage('nginx -t and log following run nginx or Docker, so they are disabled in untrusted workspaces.');
  return false;
}

interface ConfigurationParams {
  readonly items: readonly { readonly section?: string }[];
}

/**
 * Without nginx.version the server runs `nginx -v` for the CVE check. In an untrusted
 * workspace that check is turned off instead; a configured version keeps it on.
 */
export function untrustedConfiguration(params: ConfigurationParams, results: unknown[]): unknown[] {
  return results.map((value, index) => {
    if (params.items[index]?.section !== 'nginx' || !isRecord(value)) return value;
    if (typeof value.version === 'string' && value.version.trim() !== '') return value;
    return { ...value, cve: { ...(isRecord(value.cve) ? value.cve : {}), enable: false } };
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
