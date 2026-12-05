import { CertificateOptions, DEFAULT_CERTIFICATE_OPTIONS } from './certificates/options';
import { DEFAULT_LINT_OPTIONS, LintOptions, SecurityLintOptions, TlsLintOptions } from './validation/rules/shared';
import { isTlsProfileName } from './validation/tls/profiles';

/** Server-side settings mirroring the `nginx.*` contributes.configuration entries. */
export interface ServerSettings {
  readonly validationEnabled: boolean;
  readonly completionEnabled: boolean;
  readonly certViewCodeLens: boolean;
  readonly lint: LintOptions;
  /** `nginx.version`: the version to check for known vulnerabilities; empty means ask `nginx -v`. */
  readonly nginxVersion: string;
  /** `nginx.executablePath`: the nginx binary `nginx -v` runs; empty means `nginx` from PATH. */
  readonly nginxExecutable: string;
  /** `nginx.inlayHints.parameterNames`: argument names before the arguments of `rewrite`, `add_header`, … */
  readonly parameterNameHints: boolean;
  /** `nginx.format.alignValues`: line up `map`/`geo`/`types` values when formatting. */
  readonly alignValues: boolean;
}

export const DEFAULT_SETTINGS: ServerSettings = {
  validationEnabled: true,
  completionEnabled: true,
  certViewCodeLens: true,
  lint: DEFAULT_LINT_OPTIONS,
  nginxVersion: '',
  nginxExecutable: '',
  parameterNameHints: true,
  alignValues: true,
};

/** Normalizes the raw `nginx` configuration section sent by the client. */
export function parseServerSettings(config: unknown): ServerSettings {
  if (!isRecord(config)) return DEFAULT_SETTINGS;
  const validate = isRecord(config.validate) ? config.validate : {};
  const completion = isRecord(config.completion) ? config.completion : {};
  const certView = isRecord(config.certView) ? config.certView : {};
  const tls = isRecord(config.tls) ? config.tls : {};
  const certificates = isRecord(config.certificates) ? config.certificates : {};
  const security = isRecord(config.security) ? config.security : {};
  const cve = isRecord(config.cve) ? config.cve : {};
  const inlayHints = isRecord(config.inlayHints) ? config.inlayHints : {};
  const format = isRecord(config.format) ? config.format : {};
  return {
    validationEnabled: readBoolean(validate.enable, DEFAULT_SETTINGS.validationEnabled),
    completionEnabled: readBoolean(completion.enable, DEFAULT_SETTINGS.completionEnabled),
    certViewCodeLens: readBoolean(certView.codeLens, DEFAULT_SETTINGS.certViewCodeLens),
    lint: {
      unknownDirectives: readBoolean(validate.unknownDirectives, DEFAULT_LINT_OPTIONS.unknownDirectives),
      missingCertificates: readBoolean(validate.missingCertificates, DEFAULT_LINT_OPTIONS.missingCertificates),
      ignoredDirectives: Array.isArray(validate.ignoredDirectives)
        ? validate.ignoredDirectives.filter((name): name is string => typeof name === 'string')
        : DEFAULT_LINT_OPTIONS.ignoredDirectives,
      tls: parseTlsOptions(tls),
      security: parseSecurityOptions(security),
      certificates: parseCertificateOptions(certificates),
      cve: { enabled: readBoolean(cve.enable, DEFAULT_LINT_OPTIONS.cve.enabled) },
    },
    nginxVersion: typeof config.version === 'string' ? config.version.trim() : '',
    nginxExecutable: typeof config.executablePath === 'string' ? config.executablePath.trim() : '',
    parameterNameHints: readBoolean(inlayHints.parameterNames, DEFAULT_SETTINGS.parameterNameHints),
    alignValues: readBoolean(format.alignValues, DEFAULT_SETTINGS.alignValues),
  };
}

function parseTlsOptions(tls: Record<string, unknown>): TlsLintOptions {
  const defaults = DEFAULT_LINT_OPTIONS.tls;
  const lint = isRecord(tls.lint) ? tls.lint : {};
  return {
    enabled: readBoolean(lint.enable, defaults.enabled),
    profile: isTlsProfileName(tls.profile) ? tls.profile : defaults.profile,
    disabledRules: readStrings(lint.disabledRules, defaults.disabledRules),
  };
}

function parseSecurityOptions(security: Record<string, unknown>): SecurityLintOptions {
  const defaults = DEFAULT_LINT_OPTIONS.security;
  const lint = isRecord(security.lint) ? security.lint : {};
  return {
    enabled: readBoolean(lint.enable, defaults.enabled),
    disabledRules: readStrings(lint.disabledRules, defaults.disabledRules),
  };
}

function parseCertificateOptions(certificates: Record<string, unknown>): CertificateOptions {
  const days = certificates.expiryWarningDays;
  return {
    diagnostics: readBoolean(certificates.diagnostics, DEFAULT_CERTIFICATE_OPTIONS.diagnostics),
    expiryWarningDays:
      typeof days === 'number' && Number.isFinite(days) && days >= 0 ? Math.floor(days) : DEFAULT_CERTIFICATE_OPTIONS.expiryWarningDays,
    allowOutsideWorkspace: readBoolean(certificates.allowOutsideWorkspace, DEFAULT_CERTIFICATE_OPTIONS.allowOutsideWorkspace),
  };
}

function readStrings(value: unknown, fallback: readonly string[]): readonly string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
