# Security lint

Static checks for nginx misconfigurations that open a security hole or hide one.
The rules are written for this extension from the nginx documentation; each one
is tuned to stay silent unless the problem is certain from the file alone.

## Settings and suppression

| Setting | Default | Meaning |
| --- | --- | --- |
| `nginx.security.lint.enable` | `true` | Turns the whole security lint on or off. |
| `nginx.security.lint.disabledRules` | `[]` | Rule IDs (below) that are never reported. |
| `nginx.cve.enable` | `true` | Reports known vulnerabilities of the nginx version in use (`sec-cve`). |
| `nginx.version` | `""` | Version to check, for example `1.26.2`. Empty: run `nginx -v`. |
| `nginx.executablePath` | `""` | nginx binary for `nginx -v`. Empty: `nginx` from `PATH`. |

One line is silenced with the comments of the TLS lint ([tls-lint.md](tls-lint.md)):
`# gmm-lint-disable-next-line sec-if-in-location` above it, or
`# gmm-lint-disable-line` at its end (without IDs it silences every rule on the line).

## Rules

| Rule ID | Severity | Fires when | Stays silent when |
| --- | --- | --- | --- |
| `sec-alias-traversal` | Warning | A prefix `location` (plain or `^~`) does not end in `/` but its `alias` does: `/static../x` maps to `<alias>/../x`. | The location ends in `/`, is exact (`=`) or a regex, or the alias uses variables. |
| `sec-add-header-inheritance` | Information | A `server`, `location` or `if` has its own `add_header`, so it stops inheriting the ones set above, and some of those are not repeated. | Any level involved has an `include`; `add_header_inherit merge`/`off` applies; the only header lost is `Strict-Transport-Security` (reported by `tls-hsts-missing`); the block is an `if` that ends in `return`. |
| `sec-host-spoofing` | Warning | `proxy_pass` takes its host from `$host`, `$http_host` or `$http_x_forwarded_host`: a forged header picks the upstream. | The upstream host is fixed (variables in the path are fine). |
| `sec-host-spoofing` | Information | A `rewrite` or redirecting `return` builds the URL host from `$http_host` or `$http_x_forwarded_host`. | The redirect uses `$host` (validated by nginx, the usual HTTPS redirect). |
| `sec-server-tokens` | Information | `server_tokens on;` is written out. | The directive is absent (nginx default) or set to `off`/`build`. |
| `sec-if-in-location` | Information | An `if` directly inside a `location` holds anything other than `rewrite … last`, unless it ends the request with `return`. | `if` in `server`; an `if` that returns. |
| `sec-allow-without-deny` | Warning | A level has `allow` rules but no `deny all`, so every other address is allowed too (`http` and `stream`). | The level has `deny all`, `allow all` or an `include`; the top level of an include fragment. |
| `sec-no-default-server` | Information | Two or more servers in one `http` block listen on the same address and port and none is `default_server`, so the first one answers unknown host names. | The `http` block or a server has an `include`; a `listen` uses a variable or a unix socket; a server has no `listen`. |
| `sec-valid-referers-none` | Information | `valid_referers` lists `none`, which any client can satisfy by sending no Referer. | `none` is not listed. |
| `sec-add-header-content-type` | Information | `add_header Content-Type …` sends a second Content-Type header. | Types set with `default_type` or `types`. |
| `sec-unanchored-regex` | Information | A regex `location` ends in an extension match without `$` (`\.php`, `\.(php|phtml)`) and passes requests to a backend (`fastcgi_pass`, `proxy_pass`, `uwsgi_pass`, `scgi_pass`, `grpc_pass`). | The pattern is anchored (`\.php$`, `\.php(/|$)`) or the location serves no backend (for example `location ~ /\.ht { deny all; }`). |
| `sec-autoindex` | Information | `autoindex on` at the `http` or `server` level lists every directory of the site. | `autoindex` is only turned on inside a `location` (a deliberate download listing). |
| `sec-cors-credentials` | Warning | One level sends `Access-Control-Allow-Credentials true` with `Access-Control-Allow-Origin` set to `*` or echoed from `$http_origin`. | The origin comes from a map or is a fixed value. |
| `sec-https-downgrade` | Warning | A `return`/`rewrite` in a server that only listens with `ssl`/`quic` redirects to `http://`. | The server also listens without TLS, or the redirect uses `https://` or `$scheme`. |
| `sec-stale-dns` | Information | A literal `proxy_pass`, `grpc_pass` or `uwsgi_pass` URL names a host with a domain (`api.example.com`), which nginx resolves only at startup. | The host is an IP address, a single-label name, an `upstream` of the file, or the URL uses a variable. |
| `sec-redos` | Warning | A regex in `location`, `if`, `rewrite`, `map`, `server_name` or `valid_referers` backtracks exponentially: a repeated group that can repeat inside (`(a+)+`, `(.*a)+`, `(\d+\s?)+`) or repeated alternatives that match the same text (`(a\|a)+`, `(\w\|\d)*`). | Possessive quantifiers (`++`, `*+`) and atomic groups `(?>…)`; inner repetition that cannot cross a mandatory delimiter (`(\w+\.)+`). |
| `sec-cve` | Warning | The nginx version in use (`nginx.version`, or `nginx -v`) is in the affected range of an [nginx security advisory](https://nginx.org/en/security_advisories.html). Advisories that need a feature (HTTP/2, HTTP/3, `resolver`, `mp4`, `ssi`, mail, stream, `alias`, `map`, …) are reported on the first directive that uses it; the others are listed together on the first line of a main config. | `nginx.cve.enable` is off, no version is set and `nginx -v` is not available, or a fixed release of that branch is in use. Windows-only advisories are skipped. |

Includes are not followed, so a rule whose answer may live in an included file
reports nothing. Directives whose values contain envsubst placeholders are
handled like any other value; only the TLS lint skips them.

## Out of scope

SSRF through `proxy_pass` with arbitrary variables needs data-flow analysis
that cannot be done without false positives, so it is not checked.

The advisory list is generated from nginx.org with `npm run advisories:generate`;
the weekly drift workflow fails when nginx.org publishes a new advisory, or one whose
title names a directive or variable that has no `sec-cve` trigger yet.

`unused-upstream` (a hint, shown faded) is part of validation, not of this lint:
it reports an `upstream` that no `*_pass` of the file uses, only in a main config
that includes nothing but `mime.types` or `*_params` files.
