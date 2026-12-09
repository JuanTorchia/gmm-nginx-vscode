# NGINX Config examples

Open this directory in VS Code with **NGINX Config** installed. The examples are deliberately small and commented so each editor feature is easy to find.

| Example | What it demonstrates |
|---|---|
| [`production-ready.conf`](production-ready.conf) | Completion, hover, navigation, formatting and a clean baseline |
| [`diagnostics.conf`](diagnostics.conf) | Syntax, directive and `proxy_pass` diagnostics |
| [`tls-security.conf`](tls-security.conf) | TLS and security lint with quick fixes |
| [`certificate-checks.conf`](certificate-checks.conf) | Certificate/key path hover and diagnostics |
| [`proxy-conversion.conf`](proxy-conversion.conf) | NGINX-to-Caddy and NGINX-to-Traefik conversion |
| [`ingress-nginx.yaml`](ingress-nginx.yaml) | Retired ingress-nginx annotation migration guidance |
| [`gateway-api.yaml`](gateway-api.yaml) | Gateway API completion and listener validation |

CI opens every file in a real VS Code instance and asserts representative diagnostics. Files described as broken are intentionally unsafe and must not be copied unchanged into production.
