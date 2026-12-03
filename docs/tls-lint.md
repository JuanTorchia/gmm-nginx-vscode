# TLS lint (Mozilla profiles)

The TLS lint checks `ssl_*` directives against the
[Mozilla Server Side TLS guidelines](https://ssl-config.mozilla.org/guidelines/latest.json).
The same rules ship in [gmm-haproxy-vscode](https://github.com/JuanTorchia/gmm-haproxy-vscode);
this page is the contract both extensions keep aligned: rule IDs, settings,
suppression comments and message wording. Change it in both repositories at once.

## Guideline catalog

`server/src/data/mozilla-tls.json` is generated, never edited by hand:

```bash
npm run tls:generate   # fetch the pinned guideline (6.0) and rewrite the catalog
npm run tls:check      # fail if latest.json moved past the pinned version or the catalog differs
```

The guideline version is pinned in `scripts/generate-tls-profiles.cjs` (`GUIDELINE_VERSION`).
Mozilla archived the generator on 2026-05-28, so a new version is a deliberate
update: bump the constant, regenerate, and review the diff in both extensions.
The `Directive catalog drift` workflow also runs `tls:check` weekly.

## Settings

The prefix is the language id (`nginx.` here, `haproxy.` in HAProxy).

| Setting | Default | Meaning |
| --- | --- | --- |
| `<lang>.tls.lint.enable` | `true` | Turns the whole TLS lint on or off. |
| `<lang>.tls.profile` | `"intermediate"` | Mozilla profile to check against: `intermediate` or `modern`. |
| `<lang>.tls.lint.disabledRules` | `[]` | Rule IDs (below) that are never reported. |

## Rules

| Rule ID | Severity | Fires when | Quick fix |
| --- | --- | --- | --- |
| `tls-weak-protocol` | Warning | SSLv2, SSLv3, TLSv1 or TLSv1.1 is enabled. | Replace the protocols with the profile's. |
| `tls-protocol-not-in-profile` | Information | A protocol the profile does not list (TLSv1.2 under `modern`). | Replace the protocols with the profile's. |
| `tls-weak-cipher` | Warning | The cipher string enables RC4, 3DES/DES, EXPORT, NULL/aNULL/eNULL, MD5 or a CBC suite with SHA-1 MAC. | — |
| `tls-cipher-not-in-profile` | Information | A cipher (TLS ≤ 1.2) or ciphersuite (TLS 1.3) the profile does not list. | — |
| `tls-hsts-missing` | Information | A server that terminates TLS for HTTP sends no `Strict-Transport-Security`. | — |
| `tls-hsts-short-max-age` | Information | `Strict-Transport-Security` with `max-age` below the profile (63072000 s in 6.0). | Set `max-age` to the profile value. |
| `tls-ocsp-no-resolver` | Warning | OCSP stapling is on but the responder cannot be resolved (nginx: `ssl_stapling on` with no `resolver` and no `ssl_stapling_file`). | — |
| `tls-prefer-server-ciphers` | Information | Server cipher preference contradicts the profile (6.0: client order, so `ssl_prefer_server_ciphers on` / missing `prefer-client-ciphers`). | Switch to the profile's order. |
| `tls-weak-dhparam` | Warning | DH parameters smaller than the profile (2048 bits) when the size can be read from the file or its name. | — |
| `tls-session-tickets` | Information | Session tickets with keys that are never rotated (nginx: `ssl_session_ticket_key`; HAProxy: tickets not disabled with `no-tls-tickets`). | — |

Weak findings (`tls-weak-*`, OCSP) are warnings because they are insecure under
any profile; profile mismatches are information because legacy clients can
justify them.

### nginx specifics

- Directives are checked where they take effect: `http`, `server` and `stream`
  levels, with inheritance (a `server` without `ssl_protocols` inherits the
  `http` one). A file that never sets `ssl_protocols` relies on the nginx
  default (`TLSv1.2 TLSv1.3` since 1.23.4) and is not reported.
- HSTS is only checked in `http` servers with a `listen … ssl` (or `quic`), and
  `add_header` follows nginx inheritance: a level that has any `add_header`
  does not inherit the outer ones.
- `tls-session-tickets`: since 1.23.2 nginx rotates its own ticket keys, so
  only static `ssl_session_ticket_key` files are reported.
- `tls-weak-dhparam` reads the `ssl_dhparam` file only when it resolves inside
  the workspace, and falls back to a size in the file name (`dhparam1024.pem`).

## Suppression comments

Same syntax in both extensions; any diagnostic code can be listed, and no list
means every diagnostic on that line.

```nginx
# gmm-lint-disable-next-line tls-weak-protocol
ssl_protocols TLSv1 TLSv1.2;

ssl_prefer_server_ciphers on;  # gmm-lint-disable-line tls-prefer-server-ciphers
```

## Fixtures

`test/fixtures/mozilla/` holds the output of the Mozilla generator (guideline
6.0, nginx 1.28.0, OpenSSL 3.5.0, HSTS and OCSP on) for each profile. They must
produce zero diagnostics under their own profile
(`test/validator/tlsRules.test.ts`).
