import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { DiagnosticSeverity } from 'vscode-languageserver-types';
import { DEFAULT_CERTIFICATE_OPTIONS } from '../../server/src/certificates/options';
import { DEFAULT_LINT_OPTIONS, LintOptions } from '../../server/src/validation/rules/shared';
import { writeTestPki } from '../helpers/certificates';
import { codes, describe_, fixturePath, lint, NOW } from '../helpers/lint';

let pki: string;
let CONF: string;
beforeAll(() => {
  pki = writeTestPki();
  CONF = path.join(pki, 'site.conf');
});
afterAll(() => fs.rmSync(pki, { recursive: true, force: true }));
const inPki = (text: string, options: Partial<LintOptions>, now: Date = NOW): ReturnType<typeof lint> =>
  lint(text, options, CONF, now, [pki, fixturePath('certs')]);
const certOptions = (overrides: Partial<typeof DEFAULT_CERTIFICATE_OPTIONS>): Partial<LintOptions> => ({
  missingCertificates: false,
  tls: { ...DEFAULT_LINT_OPTIONS.tls, enabled: false },
  certificates: { ...DEFAULT_CERTIFICATE_OPTIONS, ...overrides },
});
const quiet = certOptions({});
const server = (body: string): string => `events {}\nhttp {\nserver {\nlisten 443 ssl;\n${body}\n}\n}\n`;
const lintSite = (body: string, options: Partial<LintOptions> = quiet, now?: Date): ReturnType<typeof lint> => inPki(server(body), options, now);

describe('valid certificate pairs', () => {
  it('reports nothing for a full chain, its key and covered names', () => {
    expect(describe_(lintSite('server_name example.test www.example.test v1.api.example.test 192.0.2.10 _ ~^x;\nssl_certificate fullchain.pem;\nssl_certificate_key leaf.key;'))).toEqual([]);
  });
});

describe('expiry', () => {
  it('warns when the certificate expires within the configured days', () => {
    const [d] = lintSite('ssl_certificate fullchain.pem;', quiet, new Date('2026-12-03T00:00:00Z'));
    expect(d).toMatchObject({ code: 'cert-expiring', severity: DiagnosticSeverity.Warning });
    expect(d!.message).toBe('Certificate expires in 29 days, on 2027-01-01 (example.test).');
    expect(lintSite('ssl_certificate fullchain.pem;', certOptions({ expiryWarningDays: 10 }), new Date('2026-12-03T00:00:00Z'))).toEqual([]);
    expect(lintSite('ssl_certificate fullchain.pem;', quiet, new Date('2026-12-31T12:00:00Z'))[0]!.message).toContain('expires today');
  });

  it('reports expired certificates', () => {
    const [d] = lintSite('ssl_certificate expired-selfsigned.pem;');
    expect(d).toMatchObject({ code: 'cert-expired', severity: DiagnosticSeverity.Warning });
    expect(d!.message).toBe('Certificate expired on 2021-01-01 (legacy.example.test).');
    expect(codes(lintSite('ssl_certificate fullchain.pem;', quiet, new Date('2126-01-01T00:00:00Z')))).toEqual(['cert-expired', 'cert-expired']);
  });

  it('checks client certificates nginx presents to upstreams', () => {
    expect(codes(inPki('events {}\nhttp { proxy_ssl_certificate expired-selfsigned.pem; proxy_ssl_certificate_key leaf.key; }', quiet))).toEqual([
      'cert-expired',
      'cert-key-mismatch',
    ]);
  });
});

describe('private keys', () => {
  it('reports a key that does not match its certificate', () => {
    const [d] = lintSite('ssl_certificate fullchain.pem;\nssl_certificate_key other.key;');
    expect(d).toMatchObject({ code: 'cert-key-mismatch', severity: DiagnosticSeverity.Error });
    expect(d!.message).toBe('This private key does not belong to the certificate "example.test"; nginx fails with "key values mismatch".');
    expect(d!.range.start.line).toBe(5);
  });

  it('pairs certificates and keys by position, like nginx', () => {
    expect(lintSite('ssl_certificate expired-selfsigned.pem;\nssl_certificate fullchain.pem;\nssl_certificate_key rsa.key;\nssl_certificate_key leaf.key;').map((d) => d.code)).toEqual(['cert-expired']);
  });

  it('cannot verify an encrypted key', () => {
    const [d] = lintSite('ssl_certificate fullchain.pem;\nssl_certificate_key encrypted.key;');
    expect(d).toMatchObject({ code: 'cert-key-unverifiable', severity: DiagnosticSeverity.Information });
  });

  it('never puts key material in a message', () => {
    const key = fs.readFileSync(path.join(pki, 'other.key'), 'utf8').split('\n')[1];
    const messages = lintSite('ssl_certificate fullchain.pem;\nssl_certificate_key other.key;').map((d) => (typeof d.message === 'string' ? d.message : d.message.value));
    expect(messages.join('\n')).not.toContain(key.slice(0, 16));
  });
});

describe('server names', () => {
  it('reports names outside the SANs', () => {
    const diagnostics = lintSite('server_name example.test shop.example.test a.b.api.example.test;\nssl_certificate fullchain.pem;');
    expect(codes(diagnostics)).toEqual(['cert-name-mismatch', 'cert-name-mismatch']);
    expect(diagnostics[0].message).toBe(
      '"shop.example.test" is not in the certificate\'s subject alternative names (example.test, www.example.test, *.api.example.test, 192.0.2.10); browsers will reject it.'
    );
  });

  it('needs both names for a leading-dot server name and an identical wildcard for a wildcard one', () => {
    expect(codes(lintSite('server_name .example.test *.api.example.test *.example.test;\nssl_certificate fullchain.pem;'))).toEqual([
      'cert-name-mismatch',
      'cert-name-mismatch',
    ]);
  });

  it('uses a certificate inherited from http for servers that listen with TLS', () => {
    const text = 'events {}\nhttp {\nssl_certificate fullchain.pem;\nserver { listen 443 ssl; server_name other.test; }\nserver { listen 80; server_name plain.test; }\n}\n';
    expect(codes(inPki(text, quiet))).toEqual(['cert-name-mismatch']);
  });
});

describe('served chain', () => {
  it('reports a leaf without its intermediate', () => {
    const [d] = lintSite('ssl_certificate leaf.pem;');
    expect(d).toMatchObject({ code: 'cert-chain-incomplete', severity: DiagnosticSeverity.Information });
    expect(d!.message).toContain('"CN=GMM Test Intermediate CA, O=GMM Test" is not in this file');
  });

  it('reports a chain out of order', () => {
    const [d] = lintSite('ssl_certificate reversed.pem;');
    expect(d).toMatchObject({ code: 'cert-chain-order', severity: DiagnosticSeverity.Information });
    expect(d!.message).toContain('Expected: "example.test" → "GMM Test Intermediate CA".');
  });

  it('accepts self-signed certificates and does not check trusted CA bundles', () => {
    expect(lintSite(`ssl_certificate ${fixturePath('certs/ssl/example.pem')};`)).toEqual([]);
    expect(lintSite('ssl_trusted_certificate leaf.pem;')).toEqual([]);
  });
});

describe('workspace boundary and switches', () => {
  it('stays silent for files outside the workspace unless allowed', () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-certs-'));
    try {
      const file = path.join(outside, 'expired.pem');
      fs.copyFileSync(path.join(pki, 'expired-selfsigned.pem'), file);
      const body = `ssl_certificate ${file};`;
      expect(lintSite(body)).toEqual([]);
      expect(codes(lintSite(body, certOptions({ allowOutsideWorkspace: true })))).toEqual(['cert-expired']);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('turns off with nginx.certificates.diagnostics and ignores untitled documents', () => {
    expect(lintSite('ssl_certificate expired-selfsigned.pem;', certOptions({ diagnostics: false }))).toEqual([]);
    expect(lint(server('ssl_certificate expired-selfsigned.pem;'), quiet)).toEqual([]);
  });

  it('honors gmm-lint-disable comments', () => {
    expect(lintSite('ssl_certificate expired-selfsigned.pem; # gmm-lint-disable-line cert-expired')).toEqual([]);
  });

  it('ignores files that are not certificates or keys', () => {
    expect(lintSite('ssl_certificate site.conf;\nssl_certificate_key site.conf;')).toEqual([]);
  });
});
