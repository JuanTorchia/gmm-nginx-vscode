# Referenced certificates

The extension reads the certificate and key files a config points to and shows
what is in them. The same feature ships in
[gmm-haproxy-vscode](https://github.com/JuanTorchia/gmm-haproxy-vscode) (`crt`,
`crt-list`, `ca-file`); this page is the contract both extensions keep aligned:
rule IDs, settings and message wording. Change it in both repositories at once.

Everything uses `node:crypto` (`X509Certificate`, `createPrivateKey`); there is no
extra dependency.

## What is read

- nginx: `ssl_certificate`, `ssl_certificate_key`, `ssl_trusted_certificate`,
  `ssl_client_certificate` and the `proxy_`, `grpc_` and `uwsgi_` variants, resolved
  like the other file references (next to the config, the nginx prefix, and
  production paths mapped into the workspace).
- Only files inside a workspace folder (after resolving symlinks), at most
  256 KiB. Anything else is skipped silently unless
  `<lang>.certificates.allowOutsideWorkspace` is on.
- Private keys are parsed only to call `X509Certificate.checkPrivateKey()` and to
  describe their type and size. Their content never appears in a hover, a
  diagnostic or a log.

## Settings

The prefix is the language id (`nginx.` here, `haproxy.` in HAProxy).

| Setting | Default | Meaning |
| --- | --- | --- |
| `<lang>.certificates.diagnostics` | `true` | Report the problems below. Hovers stay on. |
| `<lang>.certificates.expiryWarningDays` | `30` | `cert-expiring` threshold, in days. |
| `<lang>.certificates.allowOutsideWorkspace` | `false` | Also read files outside the workspace folders. |

## Hover

On the file argument: file name and certificate count, then subject, SAN,
issuer, valid from, expiry with days left (or **expired N days ago**), public key
type, the chain as common names, and an **Open in CertView** link. On a key: its
type and size and whether it matches the paired certificate. The **Open in
CertView** CodeLens also shows the expiry of served certificates.

## Rules

| Rule ID | Severity | Fires when |
| --- | --- | --- |
| `cert-expired` | Warning | A certificate in the file has expired (leaf or chain). |
| `cert-expiring` | Warning | It expires within `expiryWarningDays`. |
| `cert-key-mismatch` | Error | The key does not belong to the leaf certificate (`key values mismatch`). |
| `cert-key-unverifiable` | Information | The key is encrypted, so it cannot be checked. |
| `cert-name-mismatch` | Warning | A literal `server_name` (nginx) / SNI filter (HAProxy) is not covered by the leaf's SANs. |
| `cert-chain-order` | Information | The file holds a complete chain, but not leaf-first. |
| `cert-chain-incomplete` | Information | The leaf's issuer is not in the file and the leaf is not self-signed. |

### nginx specifics

- The n-th `ssl_certificate` of a level is paired with the n-th
  `ssl_certificate_key` of the same level, as nginx does.
- Chain checks apply to `ssl_certificate` only (what nginx serves); trusted and
  client CA bundles are only shown on hover.
- Name checks apply to `server` blocks in `http`, with their own
  `ssl_certificate` or one inherited from `http` when they `listen … ssl`.
  Regex names, `_`, trailing wildcards, single-label names and names with
  variables are skipped. `.example.com` needs both `example.com` and
  `*.example.com`; `*.example.com` needs the identical wildcard SAN.

Diagnostics can be silenced per line with the comments in
[tls-lint.md](tls-lint.md#suppression-comments).
