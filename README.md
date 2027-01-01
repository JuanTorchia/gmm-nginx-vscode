# NGINX Config for VS Code

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/gmm.gmm-nginx-vscode?label=VS%20Code%20Marketplace&logo=visualstudiocode&logoColor=white&color=0078d4)](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-nginx-vscode)
[![Open VSX downloads](https://img.shields.io/open-vsx/dt/gmm/gmm-nginx-vscode?label=Open%20VSX%20downloads)](https://open-vsx.org/extension/gmm/gmm-nginx-vscode)
[![CI](https://github.com/JuanTorchia/gmm-nginx-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/JuanTorchia/gmm-nginx-vscode/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Star on GitHub](https://img.shields.io/github/stars/JuanTorchia/gmm-nginx-vscode?style=social&label=Star%20on%20GitHub)](https://github.com/JuanTorchia/gmm-nginx-vscode)

**nginx configuration support that actually lints.** Catch the mistakes `nginx -t` would refuse — a directive in the wrong block, the wrong number of arguments, `proxy_pass` without a scheme, an unclosed `{` — while you type, with the official nginx.org documentation one hover away.

Works in VS Code and every Open VSX editor (VSCodium, Cursor, Windsurf, Gitpod, Eclipse Theia).

Built and maintained by [Juan Torchia](https://github.com/JuanTorchia) as part of [GMM Software Solutions](https://gmmhub.net/). [Open source on GitHub](https://github.com/JuanTorchia/gmm-nginx-vscode): if it helps you, a star helps others find it.

![Tour: diagnostics, hover docs, completion, formatting, go to upstream and CertView](docs/images/demo.gif)

## Install

| Channel | Install or learn more |
|---|---|
| VS Code Marketplace | [Install NGINX Config](https://marketplace.visualstudio.com/items?itemName=gmm.gmm-nginx-vscode) |
| Open VSX | [Install in VSCodium, Cursor, Windsurf, Gitpod or Eclipse Theia](https://open-vsx.org/extension/gmm/gmm-nginx-vscode) |
| JetBrains IDEs | [Install the sibling NGINX Config plugin](https://plugins.jetbrains.com/plugin/37051-nginx-config-gmm-) |
| GMM Hub | [Product page, setup guidance and support](https://gmmhub.net/products/nginx-config-vscode) |

Requires VS Code 1.110.0 or a compatible Open VSX editor. The packaged extension contains its Node.js language server; no separate runtime installation is required.

## Quality evidence and release cadence

Changes accumulate on [`main`](https://github.com/JuanTorchia/gmm-nginx-vscode/commits/main) and in the [Unreleased changelog](CHANGELOG.md#unreleased) without publishing a version for every merge. Stable releases are limited to at most one per week, on Mondays. Before a stable tag is created, the commit must have green [CI](https://github.com/JuanTorchia/gmm-nginx-vscode/actions/workflows/ci.yml) and [CodeQL](https://github.com/JuanTorchia/gmm-nginx-vscode/actions/workflows/codeql.yml) results, plus a successful manual [Directive catalog drift](https://github.com/JuanTorchia/gmm-nginx-vscode/actions/workflows/catalog-drift.yml) run.

Only a fix for a disclosed CVE or a critical crash that prevents normal use may bypass that cadence, and the exception must be recorded in the changelog and release notes. A pre-release channel is not configured; this README and the [release policy](docs/release.md) will identify it publicly if one is added. See the repository's [test commands](docs/development.md#checks), [releases](https://github.com/JuanTorchia/gmm-nginx-vscode/releases), [contribution guide](CONTRIBUTING.md), and [security policy](SECURITY.md) for the underlying records and procedures.

---

## Why this extension

It ships a language server with a catalog of **all 841 directives of nginx and its official modules** (generated from nginx.org: syntax, default, context, module), and uses it to validate, complete and document your config. The other nginx extensions focus on highlighting, completion and formatting; none of them reports errors.

It is continuously exercised against 139 pinned real-world nginx configs and Kubernetes manifests from h5bp, linuxserver.io, ingress-nginx and Gateway API, in addition to checked-in Debian, Docker, stream, mail and OpenResty fixtures.

### How it compares

As of December 2026, checked against each project's repository, extension manifest and Marketplace page. Corrections are welcome in an [issue](https://github.com/JuanTorchia/gmm-nginx-vscode/issues/new/choose).

| | NGINX Config (this) | [nginx.conf hint](https://github.com/hangxingliu/vscode-nginx-conf-hint) | [NGINX Configuration Language Support](https://github.com/ahmadalli/vscode-nginx-conf) | [nginx.conf](https://github.com/shanoor/vscode-nginx) | [nginx-formatter](https://github.com/raynigon/vscode-nginx-formatter) |
|---|---|---|---|---|---|
| Syntax highlighting (embedded Lua) | Yes (yes) | Yes (yes) | Yes (yes) | Yes (no) | — |
| Completion, hover docs, signature help | Yes | Yes, plus OpenResty directives and HTTP headers | Yes (fork of nginx.conf hint) | — | — |
| Formatter | Yes | Yes | Yes | — | Yes |
| Diagnostics (wrong context, arguments, unknown directives) | Yes | — | — | — | — |
| TLS/security lint, certificate checks | Yes | — | — | — | — |
| ingress-nginx annotations and Gateway API in YAML | Yes | — | — | — | — |
| Runs in vscode.dev | — | Yes | Yes | Yes | — |
| On Open VSX | Yes | Yes | — | — | — |
| Latest release | 2026 | 0.3.1, February 2024 | 0.3.5, March 2024 | 0.6.0, November 2018 | 0.0.13, February 2021; repository archived |
| License | MIT | GPL-3.0 | GPL-3.0 | Not stated | MIT |

NGINX Configuration Language Support is a fork of nginx.conf hint that uses the `nginx` language id so it works alongside nginx-formatter. If you mainly want highlighting and completion in the browser, nginx.conf hint is a good fit.

## Features

### Kubernetes Gateway API

YAML and Helm manifests using `gateway.networking.k8s.io/v1` or `v1beta1` get completion and hover from the official Gateway API v1.7.0 CRDs for `GatewayClass`, `Gateway`, `HTTPRoute`, `GRPCRoute`, `TLSRoute`, `ReferenceGrant` and `BackendTLSPolicy`.

Workspace-aware diagnostics resolve Gateways, listeners and Services; check listener/route hostname intersection, Service ports, cross-namespace `ReferenceGrant`s, filters, terminating TLS certificates and duplicate route matches. Missing Services are warnings because they may be supplied by another deployment source. The catalog is reproducible with `npm run gateway:generate`, and the official example suite is checked with `npm run gateway:examples -- /path/to/gateway-api`.

### ingress-nginx annotation lint and migration report

ingress-nginx was [retired in March 2026](https://kubernetes.io/blog/2025/11/11/ingress-Nginx-retirement/) and no longer receives bug fixes or security updates. In ordinary YAML and Helm files, this extension recognizes only Kubernetes `Ingress` resources that use `nginx.ingress.kubernetes.io/*` annotations or the `nginx` ingress class; it leaves every other YAML resource to your normal YAML tooling.

- Hover and completion for all 130 annotations named in the final official ingress-nginx documentation, plus the controller's canonical `allowlist-source-range` alias, generated reproducibly with `npm run ingress:generate`.
- Diagnostics for unknown or misspelled annotations, invalid values, deprecated aliases and the retirement notice.
- Warnings for `configuration-snippet`, `server-snippet`, `auth-snippet` and `stream-snippet`: arbitrary snippets have no portable equivalent and were involved in [CVE-2021-25742](https://github.com/kubernetes/ingress-nginx/issues/7837).
- A light-bulb action opens the [annotation-by-annotation migration mapping](docs/ingress-nginx-migration.md) for Gateway API, Traefik, F5 NGINX Ingress and HAProxy Kubernetes Ingress. The HAProxy column is generated from the official, checksum-pinned migration-assistant mapping and current HAProxy docs; approximate conversions are explicitly marked **verify**.
- **NGINX: ingress-nginx Migration Report** scans YAML in the workspace and opens a Markdown inventory with annotation counts, portability, risky snippets, generated and semantically validated `HTTPRoute` drafts (one per host, with comments for what they do not translate, such as authentication, IP allowlists and TLS), a suggested starting target per Ingress and an optional [Ingress2Gateway 1.0](https://kubernetes.io/blog/2026/03/20/ingress2gateway-1-0-release/) command.

HAProxy mappings deliberately mark request-body limits, basic-auth migration and per-Ingress default backends as having no safe mechanical equivalent. When a typed built-in option is unavailable, the guide suggests an administrator-defined HAProxy `ValidationRules` annotation for a safe backend/frontend directive instead of a raw config snippet.

The report and diagnostics never run `kubectl`, contact a cluster or rewrite manifests. Ingress2Gateway output is a reviewed starting point, not a one-click migration.

### Validation that mirrors `nginx -t`

![Diagnostics](docs/images/diagnostics.png)

| Check | Severity | Example |
| --- | --- | --- |
| Unknown directive | Warning | `proxy_pas http://backend;` suggests `proxy_pass` and can fix only the name |
| Directive not allowed in this block | Error | `worker_processes` inside `server` |
| Invalid number of arguments | Error | `root /srv/a /srv/b;`, or a missing `;` that merges two lines |
| Block directive without `{ }`, or `{ }` on a simple directive | Error | `server;` |
| `proxy_pass` without `http://` / `https://` | Error | `proxy_pass backend:8080;` (stream `proxy_pass` is left alone) |
| `proxy_pass` with a URI part in a regex or named location, `if` or `limit_except` | Error | `location ~ ^/api { proxy_pass http://backend/v1; }` |
| Duplicate `location`, `upstream`, `default_server` or `listen` socket options | Error | `listen 80 default_server;` in two servers |
| Directive repeated in a block that accepts it once | Error | two `root` or two `proxy_pass` in a location (repeatable ones such as `add_header` are fine) |
| Nested location nginx rejects | Error | `location /b` inside `location /a`, or anything inside `location = /a` |
| Cache, `limit_req` or `limit_conn` zone, or log format, that nothing defines | Error | `limit_req zone=api;` without its `limit_req_zone` |
| Variable that nothing defines | Warning | `proxy_set_header Host $hots;` |
| Unclosed blocks, stray `}`, missing `;`, unterminated quotes | Error | |
| Certificate or key file not found | Information | `ssl_certificate /etc/nginx/ssl/site.pem;` — switch off with `nginx.validate.missingCertificates` |

Contexts follow the docs exactly, including `http` vs `stream` vs `mail` (`server`, `listen` and `proxy_pass` mean different things in each), `if in location`, `limit_except` and `upstream`. Files meant to be included (`sites-available/*`, `conf.d/*.conf`, snippets) are recognised as fragments: their top level is not checked against the main context, and stream fragments are detected automatically.

Undefined zones, log formats and variables are only reported when the whole configuration is in sight: the file is the main one, every `include` names a file the extension can read, and no third-party module is used. An `include` with a mask, such as `conf.d/*.conf`, turns these checks off for that file, because the server may hold files the workspace does not. Names in capitals, such as `$PORT`, are taken for envsubst placeholders. Duplicates are compared within one file.

Directives of common third-party modules (Lua/OpenResty, headers-more, Brotli, Passenger, ModSecurity, GeoIP2, VTS, set-misc, …) are never reported, Lua blocks are skipped verbatim, and you can add your own module's directives to `nginx.validate.ignoredDirectives`.

For an unknown name, the diagnostic suggests a replacement only when one official directive is a close, unambiguous match after filtering the catalog by the configured nginx version and the current syntactic context. Short or distant names, ties, NGINX Plus-only names, known third-party directives, names in `nginx.validate.ignoredDirectives` and names that would be valid only in another block get no suggestion. The quick fix replaces only the name token, preserving arguments, comments, indentation and template expressions.

### TLS lint against the TLSRef guidelines

`ssl_*` directives are checked against the [TLSRef Configurator](https://configurator.tlsref.org/) profile you pick in `nginx.tls.profile` (`intermediate`, the default, or `modern`; guideline 6.0). The same rules run in [HAProxy Config](https://github.com/JuanTorchia/gmm-haproxy-vscode).

| Rule | Severity | Example |
| --- | --- | --- |
| `tls-weak-protocol` | Warning | `ssl_protocols TLSv1 TLSv1.1 TLSv1.2;` — quick fix: the profile's protocols |
| `tls-protocol-not-in-profile` | Information | `TLSv1.2` under `modern` — same quick fix |
| `tls-weak-cipher` | Warning | RC4, 3DES/DES, EXPORT, NULL, MD5, CBC-SHA1 suites, or `ALL`/`MEDIUM`/`LOW` |
| `tls-cipher-not-in-profile` | Information | `HIGH:!aNULL`, or a TLS 1.3 ciphersuite outside the profile |
| `tls-hsts-missing` | Information | An `ssl`/`quic` server without `Strict-Transport-Security`, or a `location` whose own `add_header` drops it |
| `tls-hsts-short-max-age` | Information | `max-age=31536000` — quick fix: `63072000` |
| `tls-ocsp-no-resolver` | Warning | `ssl_stapling on;` with no `resolver` |
| `tls-prefer-server-ciphers` | Information | `ssl_prefer_server_ciphers on;` — quick fix: `off` |
| `tls-weak-dhparam` | Warning | `ssl_dhparam` with fewer than 2048 bits (read from the file in your workspace, or its name) |
| `tls-session-tickets` | Information | `ssl_session_ticket_key` (static keys, never rotated) |

Configs produced by the Mozilla generator report nothing under their profile. Turn single rules off with `nginx.tls.lint.disabledRules`, the whole lint with `nginx.tls.lint.enable`, or one line with a comment:

```nginx
# gmm-lint-disable-next-line tls-weak-protocol
ssl_protocols TLSv1.1 TLSv1.2 TLSv1.3;
```

Includes are not followed, so when a header or `resolver` may come from an included file the lint stays silent rather than guess.

### Security lint

Common nginx misconfigurations (and upstreams no `*_pass` uses, shown faded) are reported with the same switches and comments as the TLS lint (`nginx.security.lint.enable`, `nginx.security.lint.disabledRules`, `# gmm-lint-disable-next-line sec-…`). Each rule only fires when the whole scope it needs is in the file, so a level with an `include` is skipped.

| Rule | Severity | Example |
| --- | --- | --- |
| `sec-alias-traversal` | Warning | `location /static { alias /var/www/static/; }` lets `/static../` reach the parent folder |
| `sec-add-header-inheritance` | Information | A `location` with its own `add_header` drops the server's `X-Frame-Options`, CSP, … |
| `sec-host-spoofing` | Warning / Information | `proxy_pass http://$host;` (Warning), or a redirect built from `$http_host` (Information) |
| `sec-server-tokens` | Information | `server_tokens on;` |
| `sec-if-in-location` | Information | `if` inside a `location` that does more than `return` or `rewrite … last` |
| `sec-allow-without-deny` | Warning | `allow 10.0.0.0/8;` with no `deny all;` at the same level |
| `sec-no-default-server` | Information | Two servers on `*:80` and neither is `default_server` |
| `sec-valid-referers-none` | Information | `valid_referers none …` accepts requests without a Referer |
| `sec-add-header-content-type` | Information | `add_header Content-Type …` (use `default_type`) |
| `sec-unanchored-regex` | Information | `location ~ \.php { fastcgi_pass …; }` also matches `/uploads/a.php.png` |
| `sec-autoindex` | Information | `autoindex on;` for a whole `server` (a download `location` is fine) |
| `sec-cors-credentials` | Warning | `Access-Control-Allow-Origin $http_origin` together with `Access-Control-Allow-Credentials true` |
| `sec-https-downgrade` | Warning | An HTTPS-only server that redirects to `http://` |
| `sec-stale-dns` | Information | `proxy_pass http://api.example.com;` is resolved once at startup and never again |
| `sec-redos` | Warning | `location ~ ^/(\w+\s?)+$` backtracks exponentially on a long URL |
| `sec-cve` | Warning | The nginx version in use (`nginx.version` or `nginx -v`) has a [security advisory](https://nginx.org/en/security_advisories.html); feature-specific ones (HTTP/2, `resolver`, `mp4`, …) are shown on the directive that turns the feature on |

See [docs/security-lint.md](docs/security-lint.md) for what each rule checks and what it deliberately leaves alone.

### Hover docs from nginx.org

Hover a variable to see its nginx.org documentation (all 258 embedded variables, including prefixes such as `$arg_*`, `$http_*` and `$cookie_*`), or where the file sets it. Typing `$` completes variables and `@` completes named locations.

![Hover documentation](docs/images/hover.png)

Syntax, default, allowed contexts, module, the version it appeared in, an **NGINX Plus only** badge where it applies, and the start of the official description with a link to the full page. Ambiguous names (`server`, `listen`, `proxy_pass`) show the variant for the block you are in.

### Parameter hints and signature help

Directives with two or more positional arguments show their names inline (`rewrite regex: ^/old replacement: /new`, `add_header name: X-Frame-Options value: DENY`, `map string: $uri variable: $new`), and while typing a directive the syntax from nginx.org is shown with the current argument highlighted. Turn the inline names off with `nginx.inlayHints.parameterNames`.

### Refactorings

From the light bulb or *Refactor…*:

- **Add IPv6 listen** next to `listen 443 ssl;` (`listen [::]:443 ssl;`).
- **Add HTTP to HTTPS redirect server** for an HTTPS-only server.
- **Extract to include**: move the selected lines to `snippets/<block>-<line>.conf` under the nginx prefix and replace them with `include`. It needs the main `nginx.conf` (the one with `events`) in the file's folder or a parent inside the workspace, because nginx resolves the `include` against that folder. Templates (`*.template`, `*.j2`) are left out: the new file would not be rendered.
- **Inline include**: replace `include file;` (one file, not a mask) with its content. Other directives and comments on the same line are kept.

### Convert a server block to Caddy or Traefik

Run **NGINX: Convert server block to Caddyfile** or **NGINX: Convert server block to Traefik dynamic config (YAML)** from the Command Palette or the editor context menu. The command converts the `server {}` under the cursor; when the cursor is outside a server, it converts every server in the current file. The result is an unsaved document opened beside the nginx source, so the original is never overwritten.

The converter uses this extension's fault-tolerant nginx parser and the directive models maintained by [Caddy Config](https://github.com/JuanTorchia/gmm-caddy-vscode) and [Traefik Config](https://github.com/JuanTorchia/gmm-traefik-vscode). It maps:

- `listen`, `server_name`, certificate/key paths and locations with prefix, exact or regular-expression matches;
- `proxy_pass` and same-file `upstream` blocks, including multiple servers, Caddy load-balancing policies and active health-check fields that have an equivalent;
- Unix sockets in `proxy_pass` and `upstream`, for Caddy; Traefik cannot proxy to one, so the route is denied and marked with a `TODO`;
- response/request headers, with the inheritance of `http`, `server` and `location`, and the `Host` nginx sends upstream;
- HTTP redirects, including `if ($host = ...) { return 301 ...; }` in a server, status responses, and simple `rewrite … last|break` rules;
- access rules: `allow`/`deny`, `limit_except`, `internal`, and `return` or `if (...) { return 403; }` on headers, method, host or path;
- gzip, request-body limits, Traefik basic-auth user files and Traefik request-rate limits.

This is a migration starting point, not a claim that the proxy models are identical. Traefik dynamic YAML refers to generated `web`, `websecure` or `nginx-<port>` entry points; define their addresses in Traefik's static configuration. Caddy core has no equivalent for nginx rate zones or an `auth_basic_user_file`, and Traefik cannot express arbitrary nginx `return` responses. Both use RE2, so a `location` or `rewrite` regex with lookaround or backreferences stays a `TODO`. A predicate location, `location $variable` (nginx 1.31.5+), depends on a variable neither evaluates, so every path it may match is denied and marked with a `TODO`. Includes are not expanded, variables and `map` results are not evaluated, upstreams in other files are not discovered, passive health and backup-server semantics differ, and static-file/FastCGI/gRPC/cache/access-control features are outside this subset.

Every directive the selected server or a referenced same-file upstream cannot map is emitted as a `TODO` comment with the original source line, and so is what the server inherits from `http`, except logging and connection settings. Where nothing was converted, Caddy responds 501 and Traefik 418 or 404. An access rule that cannot be converted denies the requests it covers until you review its `TODO`. Review those comments before deployment. `npm run converter:validate` regenerates the real-config corpus, runs every Caddyfile through Caddy 2.11.9 `caddy validate` (using a local binary or the pinned Docker image), and checks every Traefik YAML document with the Traefik 3.8 dynamic-config catalog and reference rules. It then serves deny, redirect and `proxy_pass` cases with real nginx, Caddy and Traefik containers and compares the status, `Location`, added headers and the URI and `Host` the upstream receives, and fails when a converted config answers a request nginx rejects.

### Test the configuration with `nginx -t` and follow logs

**NGINX: Test Configuration (nginx -t)** (Command Palette, editor and Explorer context menus) runs `nginx -t` on the current file when nginx can load it on its own, otherwise on the workspace's `nginx.conf`. Set `nginx.testRunner` to run it with a local nginx (`nginx.executablePath`), in a Docker image (`nginx.dockerImage`, the config folder mounted read-only, no network, no nginx install needed) or with `docker exec` in a running container (`nginx.dockerContainer`). The output goes to the *NGINX: nginx -t* output channel, and the line nginx blames gets an error diagnostic. Both commands need a trusted workspace: `nginx -t` loads the modules a config names.

**NGINX: Follow nginx Log…** tails the `error_log`/`access_log` files your configs write to, any log file you pick, or the running container's output in a terminal tab.

### Context-aware completion

![Completion](docs/images/completion.png)

Only the directives valid in the current block (`http`, `server`, `location`, `upstream`, `events`, `stream`, `mail`, `if`, `limit_except`), with snippets for blocks and `on | off` choices. After `proxy_pass`, `fastcgi_pass`, `grpc_pass`, … it offers the upstreams defined in the file.

### Navigation

![Go to upstream](docs/images/go-to-upstream.png)

- **Go to definition** on `proxy_pass http://backend` (and the other `*_pass` directives) jumps to `upstream backend { }`, in the same file or anywhere in the workspace.
- **Follow `include`**: Ctrl/Cmd+click opens the file; go to definition on a glob (`include conf.d/*.conf;`) lists every match. Relative paths resolve against the nginx prefix (the folder holding `nginx.conf`), and absolute production paths such as `/etc/nginx/sites-enabled/*` are also looked up inside your workspace.
- `error_page … @fallback` and `try_files … @app` jump to the named location.
- **Find all references** and **rename** for upstreams (across workspace files), named locations and variables you define with `set`, `map`, `geo`, `split_clients`, `js_set` or `perl_set`; go to definition on `$var` jumps to where it is set. Built-in variables cannot be renamed.
- Renaming an upstream also updates the values that reach a `*_pass` through a variable (`set $backend app;`, `map … { default app; }`, `geo`, `split_clients`, and files a `map` includes), comparisons with those values, and closed files including `*.conf.template` and `*.conf.j2`. When a `proxy_pass` builds the name from parts, such as `http://app_$color`, the rename is refused and names that line. Names set from Lua or njs and regular expressions that match the name are not updated.
- **Outline** and breadcrumbs for every block, with `server_name` and `listen` shown next to each `server`.
- **Folding** for blocks and comment runs.

### A formatter that never deletes lines

![Formatting](docs/images/formatting.png)

**Format Document** re-indents by block depth and trims trailing whitespace. Lines that continue a directive move with it, so a `log_format` aligned by hand stays aligned. It never joins, splits, adds or removes lines, never touches the text of comments, multi-line strings or Lua code, and running it twice changes nothing. It is tested for exactly that on every checked-in fixture, while the full language server runs over the pinned corpus in CI.

With `nginx.format.alignValues` (on by default) the values of `map`, `geo`, `types` and `split_clients` entries are lined up in one column; keys longer than 40 characters keep a single space.

### Certificate details and checks

Hover the file of `ssl_certificate`, `ssl_trusted_certificate` and friends to see the subject, SANs, issuer, validity with the days left, key type and chain, with an **Open in CertView** link. Hover `ssl_certificate_key` to see the key type and whether it matches the certificate — never its content.

| Check | Severity |
| --- | --- |
| `cert-expired` — the certificate (or one in its chain) has expired | Warning |
| `cert-expiring` — it expires within `nginx.certificates.expiryWarningDays` (30) | Warning |
| `cert-key-mismatch` — `ssl_certificate_key` does not belong to the certificate | Error |
| `cert-key-unverifiable` — the key is encrypted | Information |
| `cert-name-mismatch` — a `server_name` is not in the certificate's SANs | Warning |
| `cert-chain-order` / `cert-chain-incomplete` — the chain is not leaf-first, or the intermediate is missing | Information |

Only files inside your workspace are read (production paths such as `/etc/nginx/ssl/site.pem` are mapped into it, like includes). To read files elsewhere on this machine, turn on `nginx.certificates.allowOutsideWorkspace`. Everything uses Node's built-in `crypto`.

### Open certificates in CertView

![Open in CertView](docs/images/certview-lens.png)

With the free [CertView](https://marketplace.visualstudio.com/items?itemName=gmm.certview) extension installed, an **Open in CertView** CodeLens (with the days until expiry) appears above `ssl_certificate`, `ssl_trusted_certificate`, `ssl_client_certificate` and their `proxy_`/`grpc_`/`uwsgi_` variants. One click shows the subject, SANs, validity, chain and lint findings of the certificate nginx will serve.

![CertView](docs/images/certview.png)

Certificate and include paths are also clickable links.

### Syntax highlighting and snippets

![Syntax highlighting](docs/images/highlighting.png)

TextMate grammar for directives, blocks, `location` modifiers and patterns, variables (`$host`, `${var}`), strings, `key=value` parameters, numbers with units, comments and embedded Lua. Snippets: `server-proxy`, `server-static`, `location-php`, `upstream`, `map-websocket`.

## Try each feature

The seven commented files in [`examples/`](examples/) are opened by the real VS Code integration suite.

| Feature | Example |
|---|---|
| Validation, completion, hover, navigation and formatting | [`production-ready.conf`](examples/production-ready.conf) |
| Directive, syntax and proxy diagnostics | [`diagnostics.conf`](examples/diagnostics.conf) |
| TLS/security lint and quick fixes | [`tls-security.conf`](examples/tls-security.conf) |
| Certificate and key inspection | [`certificate-checks.conf`](examples/certificate-checks.conf) |
| Caddy and Traefik conversion | [`proxy-conversion.conf`](examples/proxy-conversion.conf) |
| ingress-nginx migration guidance | [`ingress-nginx.yaml`](examples/ingress-nginx.yaml) |
| Gateway API validation | [`gateway-api.yaml`](examples/gateway-api.yaml) |

## File detection

The `nginx` language is used for `nginx.conf`, `nginx*.conf`, `*.nginx`, `*.nginxconf`, `fastcgi_params`, `fastcgi.conf`, `scgi_params`, `uwsgi_params`, `proxy_params`, and any file under `sites-available/`, `sites-enabled/`, `conf.d/*.conf` or an `nginx/` folder. Templates of the official Docker image (`*.conf.template`, and `*.template` under an `nginx/` folder) are nginx too: their `${VAR}` placeholders are left alone, and the TLS lint skips values that envsubst only fills in when the container starts. Ansible/Jinja templates (`*.conf.j2`, `*.nginx.j2`) work the same way: `{{ expr }}` counts as a placeholder and `{% %}` / `{# #}` tags are ignored by validation and formatting. For other names, pick **NGINX** in the language picker or add a `files.associations` entry:

```json
"files.associations": { "*.tmpl": "nginx" }
```

Files that match a pattern but are clearly not nginx (Apache, Dovecot, rspamd, syslog-ng under `conf.d/`) get no diagnostics.

## Settings

<!-- settings:start -->
| Setting | Default | Description |
|---|---|---|
| `nginx.validate.enable` | `true` | Enable live validation diagnostics in nginx config files. |
| `nginx.validate.unknownDirectives` | `true` | Warn about directives that are not part of the official nginx documentation. Directives of common third-party modules (Lua, headers-more, Brotli, Passenger, ModSecurity, GeoIP2, VTS) are never reported. |
| `nginx.validate.ignoredDirectives` | `[]` | Directive names that are never reported as unknown, for example directives of a module you compiled in. Blocks of ignored directives are not checked either. |
| `nginx.validate.missingCertificates` | `true` | Report `ssl_certificate`, `ssl_certificate_key` and related files that cannot be found next to the config or in the workspace (production paths such as `/etc/nginx/ssl/site.pem` are also searched as `<workspace>/ssl/site.pem`, …). Information only — turn it off when certificates exist only on the server. |
| `nginx.tls.lint.enable` | `true` | Check `ssl_*` directives against the [TLSRef Configurator](https://configurator.tlsref.org/) profiles (guideline 6.0): deprecated protocols, weak ciphers, HSTS, OCSP stapling, cipher order, DH parameters and session tickets. |
| `nginx.tls.profile` | `"intermediate"` | Mozilla profile used by the TLS lint. |
| `nginx.tls.lint.disabledRules` | `[]` | TLS lint rules that are never reported. To silence one line instead, add `# gmm-lint-disable-line <rule>` at its end or `# gmm-lint-disable-next-line <rule>` above it. |
| `nginx.security.lint.enable` | `true` | Report common nginx security misconfigurations: `alias` path traversal, dropped `add_header` headers, upstreams picked from the client's Host header, `allow` without `deny all`, and more ([rules](https://github.com/JuanTorchia/gmm-nginx-vscode/blob/main/docs/security-lint.md)). |
| `nginx.security.lint.disabledRules` | `[]` | Security lint rules that are never reported. To silence one line instead, add `# gmm-lint-disable-line <rule>` at its end or `# gmm-lint-disable-next-line <rule>` above it. |
| `nginx.cve.enable` | `true` | Report known vulnerabilities ([nginx security advisories](https://nginx.org/en/security_advisories.html)) of the nginx version in use (`#nginx.version#`, or what `nginx -v` prints). Advisories that need a feature, such as HTTP/2 or `resolver`, are only reported when the config uses it. Rule `sec-cve`. |
| `nginx.version` | `""` | nginx version the config runs on, for example `1.26.2`. Empty: run `nginx -v` (see `#nginx.executablePath#`); when nginx is not installed here, versions are not checked. |
| `nginx.executablePath` | `""` | nginx binary used by **NGINX: Test Configuration** (`nginx -t`) and to read the version with `nginx -v`. Empty: `nginx` from `PATH`. Only user settings can set it, so a workspace cannot choose which program runs. |
| `nginx.testRunner` | `"local"` | Where **NGINX: Test Configuration** runs `nginx -t`: `local` uses `#nginx.executablePath#`; `docker-image` runs `#nginx.dockerImage#` with the config folder mounted read-only at `/etc/nginx` and no network, so nginx does not need to be installed; `docker-container` runs `docker exec` in `#nginx.dockerContainer#`. Only user settings can set it. |
| `nginx.dockerImage` | `"nginx:stable-alpine"` | Docker image for `nginx.testRunner` `docker-image`. Only user settings can set it, so a workspace cannot choose which image runs. |
| `nginx.dockerContainer` | `""` | Name or ID of a running container, for `docker exec … nginx -t` (`nginx.testRunner` `docker-container`) and **NGINX: Follow nginx Log…**. Only user settings can set it. |
| `nginx.certificates.diagnostics` | `true` | Inspect the certificates and keys that `ssl_certificate`, `ssl_certificate_key` and the `proxy_`/`grpc_`/`uwsgi_` variants point to: expired or expiring certificates, a key that does not match, `server_name` entries outside the certificate's SANs, and chains that are out of order or lack the intermediate. Only files inside the workspace are read, and private keys are never shown. |
| `nginx.certificates.expiryWarningDays` | `30` | Warn when a certificate expires within this many days. |
| `nginx.certificates.allowOutsideWorkspace` | `false` | Also read certificate and key files outside the workspace folders (for example `/etc/letsencrypt/live/…` on this machine) for hovers and diagnostics. Off by default: such files are skipped silently. |
| `nginx.completion.enable` | `true` | Enable context-aware completion of nginx directives and values. |
| `nginx.inlayHints.parameterNames` | `true` | Show argument names before the arguments of directives with two or more parameters, such as `rewrite regex: replacement:` or `add_header name: value:`. VS Code's `editor.inlayHints.enabled` also applies. |
| `nginx.format.alignValues` | `true` | When formatting, line up the values of `map`, `geo`, `types` and `split_clients` entries in one column. |
| `nginx.certView.codeLens` | `true` | Show an **Open in CertView** CodeLens above `ssl_certificate` and related directives when the [CertView](https://marketplace.visualstudio.com/items?itemName=gmm.certview) extension is installed. |
| `nginx.ratingPrompt.enabled` | `true` | After two weeks of use, ask at most twice whether you want to rate the extension or star it on GitHub. Never shown in the first session; nothing is sent anywhere. |
| `nginx.trace.server` | `"off"` | Controls LSP message tracing. Set to `messages` or `verbose` to debug language server communication. |
<!-- settings:end -->

This table is generated from `package.json` with `npm run docs:generate`; CI rejects stale settings documentation.

## FAQ and troubleshooting

**Why does a `.conf` file have no NGINX features?** Use one of the supported names/directories in [File detection](#file-detection), select **NGINX** in the language picker, or add a `files.associations` rule.

**Why is a production certificate reported missing?** The extension resolves files inside the workspace by default. Disable `nginx.validate.missingCertificates` when the files exist only on the server; only enable `nginx.certificates.allowOutsideWorkspace` if local access is intentional.

**Why is a directive marked unknown?** Official nginx directives and common third-party modules are built in. Add a custom compiled module's names to `nginx.validate.ignoredDirectives`, and [report a false positive](https://github.com/JuanTorchia/gmm-nginx-vscode/issues/new/choose) with the smallest safe configuration.

**Are conversions production-ready?** They are reviewed migration starting points. Unsupported semantics stay as `TODO` comments; validate the result with the target proxy before deployment.

**Where should questions go?** Run **NGINX Config: Star on GitHub / Report an Issue** from the Command Palette, or use [GitHub Discussions](https://github.com/JuanTorchia/gmm-nginx-vscode/discussions) for setup and configuration help. Use the structured issue forms for reproducible defects and focused improvements.

## Privacy

No telemetry or background network access. To know your nginx version it runs `nginx -v` once (unless `nginx.version` is set or `nginx.cve.enable` is off); the advisory and ingress annotation catalogs ship with the extension. In [Restricted Mode](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust) linting, hovers, completion and conversions keep working, nothing runs `nginx` or Docker, and the CVE check needs `nginx.version`. The extension reads the nginx files you open, other nginx files in your workspace (to find `upstream` blocks), YAML files when you request the migration report, and the certificate, key and `ssl_dhparam` files referenced by nginx configs inside your workspace (outside it only if you opt in). Private keys are only checked against their certificate; their content is never shown or sent anywhere. Documentation actions open their public upstream or GitHub page in your browser. After about two weeks of use the extension may ask, at most twice and never in your first session, whether you want to rate it or star it on GitHub; the answer is stored locally, and `nginx.ratingPrompt.enabled` turns the question off.

## Development

```bash
npm ci && npm ci --prefix client && npm ci --prefix server
npm run build
npm test                  # unit + integration (integration needs a display, e.g. xvfb-run)
npm run catalog:generate  # refresh the directive catalog from nginx.org
npm run tls:generate      # refresh the Mozilla TLS profiles (pinned guideline)
npm run ingress:generate  # refresh the final ingress-nginx catalog and mapping
npm run converter:validate # convert the real-config corpus and validate both targets
npm run corpus:check       # fetch 139 pinned public fixtures and exercise the LSP
```

See [docs/development.md](docs/development.md), [docs/architecture.md](docs/architecture.md), [docs/ingress-nginx-migration.md](docs/ingress-nginx-migration.md), [docs/tls-lint.md](docs/tls-lint.md), [docs/security-lint.md](docs/security-lint.md) and [docs/certificates.md](docs/certificates.md).

## License

[MIT](LICENSE)
