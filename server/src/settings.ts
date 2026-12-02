import { DEFAULT_LINT_OPTIONS, LintOptions } from './validation/rules/shared';

/** Server-side settings mirroring the `nginx.*` contributes.configuration entries. */
export interface ServerSettings {
  readonly validationEnabled: boolean;
  readonly completionEnabled: boolean;
  readonly certViewCodeLens: boolean;
  readonly lint: LintOptions;
}

export const DEFAULT_SETTINGS: ServerSettings = {
  validationEnabled: true,
  completionEnabled: true,
  certViewCodeLens: true,
  lint: DEFAULT_LINT_OPTIONS,
};

/** Normalizes the raw `nginx` configuration section sent by the client. */
export function parseServerSettings(config: unknown): ServerSettings {
  if (!isRecord(config)) return DEFAULT_SETTINGS;
  const validate = isRecord(config.validate) ? config.validate : {};
  const completion = isRecord(config.completion) ? config.completion : {};
  const certView = isRecord(config.certView) ? config.certView : {};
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
    },
  };
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
