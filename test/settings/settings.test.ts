import { DEFAULT_SETTINGS, parseServerSettings } from '../../server/src/settings';

describe('settings', () => {
  it('falls back to defaults', () => {
    expect(parseServerSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(parseServerSettings({ validate: 'x' })).toEqual(DEFAULT_SETTINGS);
    expect(parseServerSettings({ tls: { profile: 'old', lint: 'x' } })).toEqual(DEFAULT_SETTINGS);
    expect(parseServerSettings({ certificates: { expiryWarningDays: -1, diagnostics: 'no' } })).toEqual(DEFAULT_SETTINGS);
  });

  it('reads nested nginx.* settings', () => {
    expect(
      parseServerSettings({
        validate: { enable: false, unknownDirectives: false, missingCertificates: false, ignoredDirectives: ['foo', 3] },
        completion: { enable: false },
        certView: { codeLens: false },
        tls: { profile: 'modern', lint: { enable: false, disabledRules: ['tls-session-tickets', 1] } },
        security: { lint: { enable: false, disabledRules: ['sec-if-in-location', null] } },
        certificates: { diagnostics: false, expiryWarningDays: 14.7, allowOutsideWorkspace: true },
        cve: { enable: false },
        version: ' 1.26.2 ',
        executablePath: '/usr/sbin/nginx',
        inlayHints: { parameterNames: false },
        format: { alignValues: false },
      })
    ).toEqual({
      validationEnabled: false,
      completionEnabled: false,
      certViewCodeLens: false,
      lint: {
        unknownDirectives: false,
        missingCertificates: false,
        ignoredDirectives: ['foo'],
        tls: { enabled: false, profile: 'modern', disabledRules: ['tls-session-tickets'] },
        security: { enabled: false, disabledRules: ['sec-if-in-location'] },
        certificates: { diagnostics: false, expiryWarningDays: 14, allowOutsideWorkspace: true },
        cve: { enabled: false },
      },
      nginxVersion: '1.26.2',
      nginxExecutable: '/usr/sbin/nginx',
      parameterNameHints: false,
      alignValues: false,
    });
  });
});
