# Security lint

Static checks for nginx misconfigurations that open a security hole or hide one.
The rules are written for this extension from the nginx documentation; each one
is tuned to stay silent unless the problem is certain from the file alone.

## Settings and suppression

| Setting | Default | Meaning |
| --- | --- | --- |
| `nginx.security.lint.enable` | `true` | Turns the whole security lint on or off. |
| `nginx.security.lint.disabledRules` | `[]` | Rule IDs (below) that are never reported. |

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

Includes are not followed, so a rule whose answer may live in an included file
reports nothing. Directives whose values contain envsubst placeholders are
handled like any other value; only the TLS lint skips them.

## Out of scope

SSRF through `proxy_pass` with arbitrary variables and ReDoS in regexes need
data-flow or regex analysis that cannot be done without false positives, so
they are not checked.
