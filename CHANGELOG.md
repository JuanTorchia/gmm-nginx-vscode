# Changelog

All notable changes to this extension are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Repeated names and settings that stop nginx from starting are reported: a `location`, `upstream` or `default_server` defined twice, `listen` socket options such as `backlog` or `reuseport` set twice for one address, and the 563 directives nginx accepts once per block, such as two `proxy_pass` in a location.
- `proxy_pass` with a URI part, such as `http://backend/api/`, is reported in regex and named locations and inside `if` and `limit_except`, where nginx rejects it.
- Nested locations nginx rejects are reported, such as `location /b` inside `location /a`.
- Variables, `limit_req`, `limit_conn` and cache zones, and log formats that nothing defines are reported when the extension can read the whole configuration. Files meant to be included, and an `nginx.conf` with `include conf.d/*.conf`, are not checked for this.

### Changed

- Conversions to Caddy and Traefik send the upstream the same `Host` as nginx: the address in `proxy_pass`, unless `proxy_set_header Host` sets another. Before, they sent the client's `Host` without saying so.

### Fixed

- Conversions to Caddy respond 501 where nothing was converted, such as a location with only `try_files`, `alias` or `fastcgi_pass`, and leave a `TODO`. Before, those requests got an empty 200. In a server without a `/` location, the other paths respond 501 or 404.
- Conversions keep the HTTPS redirect Certbot adds, `if ($host = example.com) { return 301 ...; }`, and other redirects under an `if` of the server whose condition the target can test.
- `add_header`, `proxy_set_header`, `gzip` and `client_max_body_size` in `http`, or around the server in an included file, are converted. Other `http` directives that change what the server answers leave a `TODO`.
- Conversions follow nginx's inheritance of `add_header` and `proxy_set_header`: Caddy gets the `proxy_set_header` of the server, and a location with its own headers no longer gets those of the server as well.
- An `add_header` with a variable Caddy cannot resolve stays a `TODO` instead of sending the variable's name.
- `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for` no longer drops the client address in Caddy.
- Conversions to Caddy keep the path of a Unix socket, in `proxy_pass http://unix:/run/app.sock;` and in the `server` lines of an upstream. Before, the converted proxy had no usable address.
- Conversions to Traefik, which cannot proxy to a Unix socket, deny the route and leave a `TODO`. In an upstream that also has network servers, only the socket is left out.
- Conversions to Caddy and Traefik deny every path a predicate location, such as `location $is_bot { return 403; }` (nginx 1.31.5+), may match, and leave a `TODO`. Before, `$is_bot` was read as a path, so the requests nginx rejects reached the backend. If you deployed such a conversion, convert it again and review the result.

## [0.11.0] - 2026-12-28

### Added

- Unknown directives suggest the closest valid name, such as `proxy_pas` → `proxy_pass`, with a quick fix that changes only the name. There is no suggestion when the match is distant or ambiguous, or when the name is not valid in the current block or nginx version.

### Changed

- Conversions to Caddy and Traefik now deny the requests covered by an access rule they cannot express, and leave a `TODO`. This applies to `auth_request`, `auth_jwt`, `ssl_verify_client`, a password file in Caddy and an `if` on a variable set elsewhere. Before, the location was proxied without the rule.
- Updated the nginx.org directive documentation, with more detail on `ssl_ecdh_curve`.
- New extension icon.

### Fixed

#### Conversions to Caddy and Traefik

If you deployed a converted config that relies on access rules, convert it again and review the result.

- Locations nginx blocks no longer end up open. `allow`/`deny`, `limit_except`, `internal`, `satisfy`, `if (...) { return 403; }` and a `return` in the server are converted, including rules inherited from `server` or `http`.
- Regex deny rules such as `location ~ \.php$ { return 403; }` now work in Caddy, and converted locations follow nginx's precedence.
- In servers with access rules, nested locations and `rewrite` no longer bypass a restriction, and Caddy compares paths case-sensitively.
- A regex that RE2 rejects, such as one with lookaround or backreferences, becomes a `TODO` instead of a config that does not load. If the server has access rules, the paths it may match are denied.
- `proxy_pass http://backend/;` in a prefix location removes the prefix, and `$request_uri` in proxy headers stays the original URI. A location that also rewrites the URI gets a `TODO`.
- `return 302 /path` becomes a working Caddy redirect, and 303, 307 and 308 keep their status.
- `return 301 /new/$1` uses the captures of the location's regex in Caddy instead of a literal `$1`. Redirects with a variable that cannot be resolved become a `TODO`.
- Traefik routes that combine middleware types, such as `add_header` with `gzip`, no longer answer 404.

#### Rename, refactorings and formatting

- Renaming an upstream also updates names that reach a `*_pass` through `set`, `map`, `geo` or `split_clients`, targets such as `http://app$request_uri`, and closed `*.conf.template`, `*.conf.j2` and `map` include files. If a name is built from parts, such as `http://app_$color`, the rename is refused and the message says where.
- **Inline include** keeps the directives and comments on the same line, and leaves multi-line strings and Lua code unchanged.
- **Extract to include** moves only the selected lines, leaves multi-line strings and Lua code unchanged, and is offered only where nginx would load the new file.
- **Add HTTP to HTTPS redirect server** is no longer offered in `stream` or `mail`, where nginx rejects the redirect.
- **Format Document** keeps the alignment of continuation lines, as in a multi-line `log_format`, and leaves files that are not nginx alone, such as Apache, Dovecot, supervisor or Logstash files in `conf.d`.

#### Kubernetes

- **ingress-nginx Migration Report**: `HTTPRoute` drafts no longer send one host to the backend of another. Each host gets its own route, named ports resolve to the number in the workspace's Service, and `defaultBackend` is included. Comments at the top of each draft list the annotations, TLS blocks and ports it does not translate, with access control first.
- Gateway API: a wildcard hostname such as `*.example.com` now covers names with more than one extra label, such as `foo.test.example.com`, so valid routes no longer report `gateway-hostname-not-covered`.
- Gateway API: a TLS listener with `tls.options` and no `certificateRefs` gets the warning `gateway-tls-options-only` instead of an error. The CRD accepts it, but Traefik 3.8 and NGINX Gateway Fabric 2.9 reject it at runtime.

## [0.10.9] - 2026-12-21

### Fixed

- The extension no longer turns off in Restricted Mode. VS Code disabled it entirely in an untrusted workspace because it did not declare Workspace Trust support, so a repository opened without trusting it had no highlighting from the language server, no diagnostics and no hovers. It now supports untrusted workspaces in limited mode: linting, hovers, completion, formatting and conversions keep working, while **NGINX: Test Configuration** and **Follow nginx Log** wait for trust (`nginx -t` loads the modules a config names) and the CVE check does not run `nginx -v`; set `nginx.version` to keep it. `nginx.executablePath`, `nginx.testRunner`, `nginx.dockerImage` and `nginx.dockerContainer` are restricted settings.

### Tests

- The manifest declares limited Workspace Trust support with the restricted settings; `nginx -t` and log following do nothing but warn when `workspace.isTrusted` is false; and the settings sent to the server turn the CVE check off when no version is configured.

## [0.10.8] - 2026-12-20

### Fixed

- The language server no longer exits when a config references a path the user cannot read, such as `ssl_certificate_key /etc/ssl/private/ssl-cert-snakeoil.key` or a file under `/etc/letsencrypt/live` when editing over Remote-SSH. Unreadable paths are treated as not found, so diagnostics keep coming for every open file.
- `stub_status on;` is no longer an argument-count error. nginx still accepts the argument that was required before 1.7.5, and Certbot-era configs use it.
- `perl Minify::handler;` and `perl_set $v 'sub { ... }';` no longer report "expected at least 3/4" arguments; the documented `'sub { ... }'` form counts as one argument.
- `proxy on;` inside `mail {}` is accepted (ngx_mail_proxy_module still parses it) instead of "Allowed in: mgmt".
- `geoip_country`, `geoip_city` and `geoip_org` accept the `utf8` argument, and `tunnel_bind` accepts `transparent`, as nginx does.

### Tests

- Compare every directive's argument count from the `ngx_command_t` flags in the nginx source with the catalog, and run that check against the latest nginx release in the weekly drift workflow (`npm run source-arity:check`).

## [0.10.7] - 2026-12-20

### Changed

- Shorten the Marketplace and Open VSX display name back to "NGINX Config" so the listing matches generic nginx searches more closely. The description and keywords from 0.10.4 are kept.

## [0.10.6] - 2026-12-19

### Fixed

- `# region` / `# endregion` comment markers now fold. The language server returns them as region folding ranges alongside block and comment ranges, so server-provided folding no longer replaces them. Markers nest, and unmatched or trailing markers are ignored.

## [0.10.5] - 2026-12-18

### Fixed

- `sec-cve` no longer lists CVE-2026-141132 and CVE-2026-141133 as affecting every config. CVE-2026-141132 is reported on `underscores_in_headers on` only when the config also uses `fastcgi_pass`, `scgi_pass` or `uwsgi_pass`, and CVE-2026-141133 on a `root` or `alias` whose path contains variables.

### Tests

- Fail when a bundled nginx advisory whose title names a directive or variable has no `sec-cve` trigger, and run that check against the latest nginx.org advisories in the weekly drift workflow.

## [0.10.4] - 2026-12-17

### Changed

- Rename the Marketplace and Open VSX listing to "NGINX Configuration Linter & Language Support" and rewrite its description and keywords so the extension is easier to find when searching for nginx. The extension ID `gmm.gmm-nginx-vscode` is unchanged.

## [0.10.3] - 2026-12-16

### Added

- Context, block-presence and argument-count validation, hover documentation and completion snippets for all official OpenResty `*_by_lua_block` directives across both `ngx_http_lua_module` and `ngx_stream_lua_module`.
- Variable definition tracking for `set_by_lua_block`, `set_by_lua` and `set_by_lua_file`, enabling hover, go-to-definition, references, rename and `$`-completion for Lua-assigned nginx variables.

### Fixed

- Handle CRLF escaped newlines (`\\\r\n`), LuaJIT `\z` whitespace escapes and long-bracket strings/comments with 11 or more `=` signs inside `*_by_lua_block` without prematurely closing the block.
- Extend unclosed `*_by_lua_block` ranges to end of file so cursor queries and outline ranges remain accurate.
- Highlight `set_by_lua_block $var { ... }` (and `${var}`) as well as Allman-style `*_by_lua_block` blocks with `{` on the next line using the embedded Lua grammar.
- Preserve significant trailing whitespace on the opening line of a multi-line `*_by_lua_block` when formatting.
- Suppress nginx signature help inside embedded Lua blocks.

### Tests

- Add an end-to-end OpenResty fixture (`nginx-openresty-full.conf`) covering all HTTP and stream `*_by_lua_block` directives plus regression tests across parser, validator, formatter, variable symbols, hover, completion, signature help, TextMate grammar and VS Code integration.

## [0.10.2] - 2026-12-16

### Fixed

- Recognize Kubernetes Gateway API YAML manifests when `apiVersion` or `kind` has an inline YAML comment or quoted value, parsing each YAML document separately instead of matching line-anchored regular expressions.

### Tests

- Cover inline comments, quoted discriminators, document separators and negative lookalikes in unit tests, and exercise commented Gateway API manifests in the VS Code integration suite.

## [0.10.1] - 2026-12-13

### Fixed

- Keep the Lua highlighting of a `*_by_lua_block` until its own closing brace: the `}` that ends a multi-line Lua table no longer closes the block, so the rest of the Lua code and the nginx directives after it are highlighted correctly. One-line blocks such as `content_by_lua_block { ngx.say("hi") }` now close too.

### Tests

- Tokenize nginx files with embedded Lua through `vscode-textmate` and inside VS Code with its built-in Lua grammar.

## [0.10.0] - 2026-12-13

### Added

- **NGINX Config: Star on GitHub / Report an Issue** in the Command Palette: open the repository, the issue forms or Discussions.
- After about two weeks of use (five days with a validated nginx file), the extension may ask whether you want to rate it or star it on GitHub: never in the first session, at most twice, with *Later* and *Don't ask again*. In VSCodium, Cursor, Windsurf and other forks *Rate* opens the Open VSX reviews. Turn it off with `nginx.ratingPrompt.enabled`; nothing is sent anywhere.

### Documentation

- A dated comparison with the other nginx extensions and a GitHub stars badge in the README.

## [0.9.0] - 2026-12-11

### Added

- **NGINX: Test Configuration (nginx -t)** from the Command Palette and the editor and Explorer context menus, as in the JetBrains plugin. It tests the current file when nginx can load it on its own (a top-level `events`, `http` or `stream` block), otherwise the workspace's `nginx.conf`. `nginx.testRunner` chooses a local nginx (`nginx.executablePath`), a Docker image (`nginx.dockerImage`, default `nginx:stable-alpine`) with the config folder mounted read-only and no network, or `docker exec` in a running container (`nginx.dockerContainer`). The output goes to the *NGINX: nginx -t* output channel and the line nginx blames gets an error diagnostic with a *Go to* link.
- **NGINX: Follow nginx Log…** tails the `error_log`/`access_log` files the workspace's configs write to, any log file, or `docker logs --follow` of `nginx.dockerContainer` in a terminal tab.

## [0.8.3] - 2026-12-11

### Added

- Open Ansible/Jinja templates (`*.conf.j2`, `nginx.conf.j2`, `*.nginx.j2`) as nginx. `{{ expr }}` is treated like an envsubst placeholder and `{% tag %}` / `{# comment #}` are ignored by validation and formatting, so templates get no false diagnostics.
- Refresh the directive catalog for njs 1.0.3: `js_fetch_conf_command` (http and stream) and the new `js_fetch_protocols` default `TLSv1.2 TLSv1.3`.

### Fixed

- A regular expression with an unquoted `{n,m}` quantifier (`location ~ ^/a{2,3}$`) now reports one clear error asking to quote it, with a quick fix, instead of `Missing ";"` and `Unknown directive "$"`.

## [0.8.2] - 2026-12-09

### Added

- Seven tested, commented examples for nginx validation, TLS/security lint, certificate checks, proxy conversions, ingress-nginx migration and Gateway API validation.
- Installation links for VS Code Marketplace, Open VSX, JetBrains IDEs and GMM Hub, plus compatibility and troubleshooting guidance.
- Generated settings documentation, a contribution guide and a code of conduct.

### Tests

- Open every documented example in the real VS Code integration suite and assert representative diagnostics.

## [0.8.1] - 2026-12-09

### Fixed

- Install locked dependencies in the scheduled catalog-drift workflow so the Gateway API generator can load its YAML parser.
- Read legacy X.509 validity strings when the minimum supported VS Code runtime does not expose Node 24's date properties, preventing certificate hovers and diagnostics from failing with `Invalid time value`.
- Replace moved Mozilla SSL Configuration Generator links with the verified TLSRef Configurator destination.

### Security

- Refresh the bundled nginx.org catalog with six advisories fixed in nginx 1.31.11 and 1.30.9.

### Tests

- Exercise 139 checksum-pinned nginx configs, ingress manifests and Gateway API examples through the bundled language server in CI, with sub-second startup and 5,001-line diagnostic budgets.

## [0.8.0] - 2026-12-07

### Added

- HAProxy Kubernetes Ingress Controller as a fourth target in ingress-nginx hover hints, the annotation mapping and the workspace migration report. Mappings come from the checksum-pinned official HAProxy migration assistant and current documentation. Request-body limits, basic authentication, per-Ingress default backends and removed raw snippets are identified as having no safe mechanical conversion; suitable gaps point to administrator-defined `ValidationRules` annotations.

## [0.7.1] - 2026-12-07

### Security

- Parse ingress-nginx annotation keys and compare their hostname exactly so unrelated URLs containing the annotation domain cannot activate YAML support.

## [0.7.0] - 2026-12-06

### Added

- **NGINX: Convert server block to Caddyfile** and **NGINX: Convert server block to Traefik dynamic config (YAML)** commands. They convert the server under the cursor (or every server in the file), open the result beside the source and preserve unsupported directives as `TODO` comments with their original lines.
- Documented conversion subset for listeners, host/TLS settings, location matchers, reverse proxies and same-file upstreams, headers, redirects/responses, simple rewrites, gzip, body limits, basic auth and rate limits where the target has an equivalent.
- Corpus validation against Caddy 2.11.9 `caddy adapt` and the Traefik 3.8 dynamic-config catalog/reference rules.

### Security

- Use `yaml` 2.9.1 for bounded Traefik output validation; versions affected by GHSA-48c2-rrv3-qjmp are not used.

## [0.6.0] - 2026-12-06

### Added

- Gateway API v1/v1beta1 detection in YAML and Helm for `GatewayClass`, `Gateway`, `HTTPRoute`, `GRPCRoute`, `TLSRoute`, `ReferenceGrant` and `BackendTLSPolicy`.
- Schema-aware completion and hover generated reproducibly from the official Gateway API v1.7.0 CRDs.
- Workspace diagnostics for missing Gateways/listeners, hostname intersection, Service/port references, cross-namespace `ReferenceGrant`s, invalid filters, terminating TLS listeners without certificates and duplicate route matches.
- Generated `HTTPRoute` drafts and semantic validation in the ingress-nginx migration report.
- Regression check covering the official Gateway API example manifests without semantic false positives.

### Security

- Workspace indexing remains bounded to 4,000 YAML files of at most 2 MiB and skips dependency, VCS and build directories without following symlinks.

## [0.5.0] - 2026-12-05

### Added

- ingress-nginx support in plain YAML and parseable Helm manifests/values without taking over the YAML language: detection is limited to `Ingress` resources with `nginx.ingress.kubernetes.io/*` annotations or the `nginx` ingress class.
- Reproducible catalog of all 130 annotations named in the final official ingress-nginx docs (`controller-v1.15.1`), plus the canonical allowlist alias, with hover documentation, scoped completion, unknown/misspelled annotation diagnostics and value validation.
- Retirement notice, deprecated-alias diagnostics and high-risk warnings for arbitrary NGINX snippet annotations associated with CVE-2021-25742.
- Annotation-by-annotation migration mapping for Gateway API, Traefik and F5 NGINX Ingress, marking best-effort and implementation-specific equivalents as approximate.
- **NGINX: ingress-nginx Migration Report** command: workspace annotation inventory, portability and risky-snippet summary, suggested starting target per Ingress, optional Ingress2Gateway 1.0 command, cutover checklist and a juanchi.dev post idea.

### Security

- The migration report stays inside workspace roots, skips dependency/build directories, never follows directory symlinks, caps file count and size, and never invokes cluster or migration commands.

## [0.4.0] - 2026-12-05

### Added

- CVE advisor (`sec-cve`): the nginx version in use (`nginx.version`, or what `nginx -v` prints) is checked against the nginx.org security advisories bundled with the extension. Advisories that need a feature (HTTP/2, HTTP/3, `resolver`, `mp4`, `ssi`, mail, stream, …) are reported on the directive that turns it on; the rest are listed on the first line of the main config with the release that fixes them. New settings `nginx.cve.enable`, `nginx.version` and `nginx.executablePath`.
- Security rules: `sec-redos` (regexes in `location`, `if`, `rewrite`, `map`, `server_name` that backtrack exponentially), `sec-cors-credentials` (any origin allowed with credentials), `sec-https-downgrade` (HTTPS server redirecting to `http://`), `sec-stale-dns` (host names in `*_pass` resolved only at startup) and `sec-autoindex` (`autoindex on` for a whole server).
- Find all references, rename and document highlights for upstreams (across the workspace), named locations and user-defined variables (`set`, `map`, `geo`, `split_clients`, `js_set`, `perl_set`); go to definition on variables.
- Hover documentation for the 258 embedded variables of nginx.org (generated by `npm run variables:generate`), and completion of variables after `$` and of named locations after `@`.
- Parameter-name inlay hints (`nginx.inlayHints.parameterNames`) and signature help from the nginx.org syntax.
- Refactorings: add an IPv6 `listen`, add an HTTP to HTTPS redirect server, extract directives to an include file, inline an include.
- The formatter lines up `map`, `geo`, `types` and `split_clients` values (`nginx.format.alignValues`, on by default).
- `unused-upstream` hint, shown faded, for upstreams no `*_pass` of a self-contained config uses.

### Security

- Workspace nginx files are measured and read through the same file descriptor (no stat/read race).
- The catalog and advisory generators remove nested and malformed HTML tags completely.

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

[Unreleased]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.11.0...HEAD
[0.11.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.9...v0.11.0
[0.10.9]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.8...v0.10.9
[0.10.8]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.7...v0.10.8
[0.10.7]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.6...v0.10.7
[0.10.6]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.5...v0.10.6
[0.10.5]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.4...v0.10.5
[0.10.4]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.3...v0.10.4
[0.10.3]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.8.3...v0.9.0
[0.8.3]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.8.2...v0.8.3
[0.8.2]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/JuanTorchia/gmm-nginx-vscode/releases/tag/v0.1.0
