# Changelog

All notable changes to this extension are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- CVE advisor (`sec-cve`): the nginx version in use (`nginx.version`, or what `nginx -v` prints) is checked against the nginx.org security advisories bundled with the extension. Advisories that need a feature (HTTP/2, HTTP/3, `resolver`, `mp4`, `ssi`, mail, stream, …) are reported on the directive that turns it on; the rest are listed on the first line of the main config with the release that fixes them. New settings `nginx.cve.enable`, `nginx.version` and `nginx.executablePath`.
- Security rules: `sec-redos` (regexes in `location`, `if`, `rewrite`, `map`, `server_name` that backtrack exponentially), `sec-cors-credentials` (any origin allowed with credentials), `sec-https-downgrade` (HTTPS server redirecting to `http://`), `sec-stale-dns` (host names in `*_pass` resolved only at startup) and `sec-autoindex` (`autoindex on` for a whole server).
- `unused-upstream` hint, shown faded, for upstreams no `*_pass` of a self-contained config uses.

## [0.3.0] - 2026-12-03

### Added

- `*.conf.template` files (and `*.template` under an `nginx/` folder), the envsubst templates of the official Docker image, open as nginx. The TLS lint skips `${VAR}` placeholders whose value is only known when the container starts.
- Security lint (`nginx.security.lint.*`, rule IDs `sec-*`): `alias` path traversal, `add_header` lists dropped by a nested block, upstreams or redirects built from a client-controlled Host header, `server_tokens on`, `if` inside `location`, `allow` without `deny all`, ports without a `default_server`, `valid_referers none`, `add_header Content-Type` and unanchored extension regexes that reach a backend. Silenced with the same `gmm-lint-disable-*` comments as the TLS lint.

## [0.2.0] - 2026-12-03

### Added

- TLS lint against the Mozilla Server Side TLS guidelines (6.0, `intermediate` or `modern` via `nginx.tls.profile`): deprecated protocols, weak ciphers, ciphers and protocols outside the profile, missing or short HSTS, OCSP stapling without a resolver, `ssl_prefer_server_ciphers`, weak DH parameters and static session ticket keys. Rule IDs are shared with HAProxy Config.
- Quick fixes to replace `ssl_protocols` with the profile's, set `ssl_prefer_server_ciphers off` and raise the HSTS `max-age`.
- `nginx.tls.lint.enable` and `nginx.tls.lint.disabledRules` settings, and `# gmm-lint-disable-line` / `# gmm-lint-disable-next-line` comments to silence any diagnostic on one line.
- `npm run tls:generate` / `tls:check` build the profile catalog from the pinned Mozilla guideline; the weekly drift workflow reports a newer guideline.
- Hover on certificate files with subject, SANs, issuer, validity and days left, key type, chain and an **Open in CertView** link; hover on keys shows their type and whether they match the certificate.
- Certificate diagnostics: expired or expiring (`nginx.certificates.expiryWarningDays`, default 30), key that does not match, encrypted key that cannot be checked, `server_name` outside the SANs, chain out of order or without the intermediate. Rule IDs are shared with HAProxy Config.
- The **Open in CertView** CodeLens shows the days until the certificate expires.
- `nginx.certificates.diagnostics` and `nginx.certificates.allowOutsideWorkspace` settings. Only files inside the workspace are read by default, and private keys are never displayed.

## [0.1.0] - 2026-12-02

### Added

- `nginx` language with detection for `nginx.conf`, `*.nginx`, `fastcgi_params` and friends, and files under `sites-available/`, `sites-enabled/`, `conf.d/` and `nginx/`.
- TextMate grammar: directives, blocks, `location` modifiers, variables, strings, parameters, numbers, comments and embedded Lua.
- Directive catalog of nginx and its official modules (841 directives, 101 modules) generated from nginx.org by `npm run catalog:generate`.
- Language server with diagnostics for unknown directives, directives outside their context, wrong argument counts, `{ }` misuse, `proxy_pass` without a scheme, unbalanced braces and missing `;`, and certificate files that cannot be found (information, can be turned off).
- Context-aware completion for `http`, `server`, `location`, `upstream`, `events`, `stream`, `mail`, `if` and `limit_except`, with keyword values and upstream names.
- Hover documentation with syntax, default, context, module, version and NGINX Plus badge.
- Outline, folding, go to `upstream` across the workspace, follow `include` (relative paths and globs), named locations and clickable certificate paths.
- Formatter that only re-indents and never adds or removes lines.
- **Open in CertView** CodeLens on `ssl_certificate` and related directives when CertView is installed.
- Snippets for common server, location, upstream and map blocks.

[Unreleased]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/releases/tag/v0.1.0
