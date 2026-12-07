const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const https = require('https');

const VERSION = 'controller-v1.15.1';
const SOURCE = `https://raw.githubusercontent.com/kubernetes/ingress-nginx/${VERSION}/docs/user-guide/nginx-configuration/annotations.md`;
const HAPROXY_SOURCE = 'https://cdn.haproxy.com/assets/nginx-20260512.csv';
const HAPROXY_SOURCE_SHA256 = 'ce30bffe47f9f20c8447c88a63cfb5f3ba6f585461544c1e82360c765d0adf76';
const OUTPUT = path.join(__dirname, '..', 'server', 'src', 'data', 'ingress-nginx-annotations.json');
const DOC_OUTPUT = path.join(__dirname, '..', 'docs', 'ingress-nginx-migration.md');

function fetch(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'gmm-nginx-vscode-catalog' } }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        void fetch(response.headers.location).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        reject(new Error(`GET ${url}: HTTP ${response.statusCode}`));
        response.resume();
        return;
      }
      response.setEncoding('utf8');
      let body = '';
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

function slug(heading) {
  return heading.toLowerCase().replace(/[`'".()]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function plain(markdown) {
  return markdown
    .replace(/!!![^\n]*\n/g, '')
    .replace(/^\s{4}/gm, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!?(?:\[([^\]]+)\])\([^)]*\)/g, '$1')
    .replace(/[<>]/g, '')
    .replace(/[`*_#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sections(markdown) {
  const result = new Map();
  const heading = /^###\s+(.+)$/gm;
  const matches = [...markdown.matchAll(heading)];
  for (let index = 0; index < matches.length; index++) {
    const start = (matches[index].index ?? 0) + matches[index][0].length;
    const end = matches[index + 1]?.index ?? markdown.length;
    result.set(slug(matches[index][1]), plain(markdown.slice(start, end)).slice(0, 600));
  }
  return result;
}

function migrationFor(name, haproxyMappings) {
  const suffix = name.slice(name.indexOf('/') + 1);
  const none = (target) => ({ portability: 'none', equivalent: `No portable ${target} equivalent; redesign and verify behavior.` });
  const result = {
    gatewayApi: none('Gateway API'),
    traefik: none('Traefik'),
    f5: none('F5 NGINX Ingress'),
    haproxy: haproxyMigration(name, haproxyMappings),
  };
  const set = (target, portability, equivalent) => (result[target] = { portability, equivalent });

  if (/^(rewrite-target|app-root)$/.test(suffix)) {
    set('gatewayApi', 'approximate', 'HTTPRoute URLRewrite filter (best-effort; verify regex and path semantics).');
    set('traefik', 'approximate', 'ReplacePath or ReplacePathRegex Middleware; verify capture syntax.');
    set('f5', 'approximate', 'VirtualServer route action or nginx.org/rewrites; verify path semantics.');
  }
  if (/(redirect|preserve-trailing-slash|from-to-www)/.test(suffix)) {
    set('gatewayApi', 'approximate', 'HTTPRoute RequestRedirect filter; verify status code, host, and path behavior.');
    set('traefik', 'approximate', 'RedirectScheme or RedirectRegex Middleware; verify matching behavior.');
    set('f5', 'approximate', 'VirtualServer redirect action or nginx.org/redirect-to-https.');
  }
  if (/^(enable-cors|cors-)/.test(suffix)) {
    set('gatewayApi', 'approximate', 'HTTPRoute CORS filter; verify controller conformance and defaults.');
    set('traefik', 'approximate', 'Headers Middleware CORS fields; verify defaults.');
    set('f5', 'approximate', 'Policy or VirtualServer response-header configuration; verify CORS behavior.');
  }
  if (/^(custom-headers|auth-proxy-set-headers|x-forwarded-prefix)$/.test(suffix)) {
    set('gatewayApi', 'approximate', 'HTTPRoute RequestHeaderModifier/ResponseHeaderModifier filter; verify source ConfigMap behavior.');
    set('traefik', 'approximate', 'Headers Middleware.');
    set('f5', 'approximate', 'VirtualServer requestHeaders/responseHeaders action or Policy.');
  }
  if (/^auth-/.test(suffix) || suffix === 'enable-global-auth') {
    set('gatewayApi', 'approximate', 'Implementation-specific external-auth policy or HTTPRoute ExtensionRef; no universal core equivalent.');
    set('traefik', 'approximate', 'BasicAuth, DigestAuth, ForwardAuth, or PassTLSClientCert Middleware.');
    set('f5', 'approximate', 'Policy with basic auth, JWT/OIDC, or mTLS; verify feature availability.');
  }
  if (/^proxy-(connect|send|read)-timeout$/.test(suffix)) {
    set('gatewayApi', 'approximate', 'HTTPRoute rules.timeouts (Ingress2Gateway best-effort; TCP and request semantics differ).');
    set('traefik', 'approximate', 'ServersTransport or entryPoint forwardingTimeouts; scope differs.');
    set('f5', 'approximate', `nginx.org/${suffix}; verify units and defaults.`);
  }
  if (/^(proxy-body-size|client-body-buffer-size)$/.test(suffix)) {
    set('gatewayApi', 'none', 'No core Gateway API equivalent; use an implementation-specific policy if available.');
    set('traefik', 'approximate', 'Buffering Middleware maxRequestBodyBytes/memRequestBodyBytes.');
    set('f5', 'approximate', 'nginx.org/client-max-body-size or VirtualServer/Policy equivalent.');
  }
  if (/^(proxy-buffer|proxy-request-buffer|proxy-max-temp)/.test(suffix)) {
    set('gatewayApi', 'none', 'No core Gateway API buffering equivalent; check implementation-specific policy.');
    set('traefik', 'approximate', 'Buffering Middleware or ServersTransport; verify streaming behavior.');
    set('f5', 'approximate', `nginx.org/${suffix}; verify supported annotation name and defaults.`);
  }
  if (/^(backend-protocol|proxy-ssl)/.test(suffix)) {
    set('gatewayApi', 'approximate', 'BackendTLSPolicy and backend protocol/appProtocol; verify TLS identity and controller support.');
    set('traefik', 'approximate', 'ServersTransport plus Service scheme; verify TLS options.');
    set('f5', 'approximate', 'nginx.org/ssl-services, proxy TLS annotations, or VirtualServer upstream.tls.');
  }
  if (/^(canary|canary-)/.test(suffix)) {
    set('gatewayApi', 'approximate', 'HTTPRoute backendRefs weights and header matches; verify precedence and cookie-based routing.');
    set('traefik', 'approximate', 'Weighted TraefikService plus routing rules; cookie behavior needs verification.');
    set('f5', 'approximate', 'VirtualServer splits and matches; verify precedence.');
  }
  if (/^(affinity|session-cookie)/.test(suffix)) {
    set('gatewayApi', 'none', 'No core HTTPRoute session-affinity field; use an implementation-specific policy.');
    set('traefik', 'approximate', 'Service sticky.cookie configuration.');
    set('f5', 'approximate', 'Policy or VirtualServer upstream sessionCookie configuration.');
  }
  if (/^(limit-|allowlist-source-range|whitelist-source-range|denylist-source-range)/.test(suffix)) {
    set('gatewayApi', 'none', 'No core HTTPRoute rate/IP policy; use an implementation-specific security policy.');
    set('traefik', 'approximate', suffix.startsWith('limit-') ? 'RateLimit Middleware.' : 'IPAllowList Middleware; deny-list behavior may require inversion.');
    set('f5', 'approximate', 'Policy rateLimit/accessControl or VirtualServer equivalent.');
  }
  if (/^mirror-/.test(suffix)) {
    set('gatewayApi', 'approximate', 'HTTPRoute RequestMirror filter; body and host behavior may differ.');
    set('traefik', 'approximate', 'Mirroring TraefikService.');
    set('f5', 'approximate', 'VirtualServer route action or Policy; verify mirroring support.');
  }
  if (suffix === 'ssl-passthrough') {
    set('gatewayApi', 'approximate', 'TLSRoute with a TLS Gateway listener; verify controller support.');
    set('traefik', 'approximate', 'IngressRouteTCP with TLS passthrough.');
    set('f5', 'approximate', 'TransportServer TLS passthrough.');
  }
  if (/^(upstream-hash-by|load-balance|service-upstream|upstream-vhost)/.test(suffix)) {
    set('gatewayApi', 'none', 'No equivalent core HTTPRoute load-balancer algorithm field; use implementation-specific policy.');
    set('traefik', 'approximate', 'TraefikService strategy/sticky configuration; verify algorithm support.');
    set('f5', 'approximate', 'VirtualServer upstream lb-method/use-cluster-ip/host configuration.');
  }
  if (/^(enable-opentelemetry|opentelemetry-)/.test(suffix)) {
    set('gatewayApi', 'none', 'Telemetry is controller deployment/policy configuration, not a core HTTPRoute field.');
    set('traefik', 'approximate', 'Configure tracing globally or per entry point; scope differs.');
    set('f5', 'approximate', 'Configure OpenTelemetry on the controller/Policy; scope differs.');
  }
  if (/^(enable-modsecurity|enable-owasp|modsecurity-)/.test(suffix)) {
    set('gatewayApi', 'none', 'WAF configuration is implementation-specific; no core Gateway API equivalent.');
    set('traefik', 'none', 'No built-in portable ModSecurity equivalent; use a plugin or external WAF and verify.');
    set('f5', 'approximate', 'WAF Policy/VirtualServer integration; product and licensing requirements vary.');
  }
  if (/snippet$/.test(suffix)) {
    set('gatewayApi', 'none', 'No portable equivalent. Re-express intent with typed Gateway API fields or policies; verify manually.');
    set('traefik', 'none', 'No portable snippet equivalent. Re-express intent with typed Middleware and verify manually.');
    set('f5', 'none', 'No portable equivalent. Do not mechanically carry arbitrary NGINX snippets; redesign and verify manually.');
  }
  return result;
}

function haproxyMigration(name, mappings) {
  const suffix = name.slice(name.indexOf('/') + 1);
  const mapping = mappings.get(name);
  const userDefined = 'Consider a HAProxy ValidationRules user-defined annotation when a safe backend/frontend directive can express the intent; validate and test it.';
  if (suffix === 'proxy-body-size') {
    return {
      portability: 'none',
      equivalent: `HAProxy has no equivalent per-Ingress request-body size limit; tune.bufsize is not a body-size limit. ${userDefined}`,
    };
  }
  if (['auth-type', 'auth-secret', 'auth-realm'].includes(suffix)) {
    return {
      portability: 'none',
      equivalent: `No safe mechanical basic-auth conversion: recreate and verify HAProxy auth-secret credentials and realm explicitly. ${userDefined}`,
    };
  }
  if (suffix === 'configuration-snippet') {
    return {
      portability: 'none',
      equivalent: `The migration assistant's backend-config-snippet target was removed in controller 3.4. ${userDefined}`,
    };
  }
  if (!mapping || /^no (?:direct )?equivalent$/i.test(mapping.haproxy)) {
    const reason = mapping?.comment ? `${mapping.comment}. ` : '';
    return { portability: 'none', equivalent: `${reason}${userDefined}` };
  }
  const docs = mapping.url && mapping.url !== 'N/A' ? ` [HAProxy docs](${mapping.url}).` : '';
  return {
    portability: 'approximate',
    equivalent: `${mapping.haproxy}. ${mapping.comment || 'Verify controller-specific semantics.'}${docs}`,
  };
}

function haproxyMapping(csv) {
  const rows = csv.trim().split(/\r?\n/).slice(1).map(parseCsvRow);
  return new Map(rows.filter((row) => row.length >= 3).map((row) => [row[0], {
    haproxy: row[1],
    comment: row[2],
    url: row[3],
  }]));
}

function parseCsvRow(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const character = line[index];
    if (character === '"' && quoted && line[index + 1] === '"') {
      field += '"';
      index++;
    } else if (character === '"') quoted = !quoted;
    else if (character === ',' && !quoted) {
      fields.push(field.trim());
      field = '';
    } else field += character;
  }
  fields.push(field.trim());
  return fields;
}

function parse(markdown, haproxyMappings) {
  const sectionByAnchor = sections(markdown);
  const row = /^\|\[(nginx\.ingress\.kubernetes\.io\/[^\]]+)\]\(#([^)]+)\)\|([^|]+)\|/gm;
  const annotations = [...markdown.matchAll(row)].map((match) => ({
    name: match[1],
    type: match[3].trim(),
    documentation: sectionByAnchor.get(match[2]) || `Official ingress-nginx annotation documented under ${match[2].replace(/-/g, ' ')}.`,
    docsUrl: `https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/#${match[2]}`,
    migration: migrationFor(match[1], haproxyMappings),
  }));
  const known = new Set(annotations.map((annotation) => annotation.name));
  const inferredTypes = {
    'auth-always-set-cookie': '"true" or "false"',
    'limit-burst-multiplier': 'number',
    'limit-rate': 'number',
    'limit-rate-after': 'number',
    'limit-rpm': 'number',
    'limit-whitelist': 'CIDR',
    'upstream-hash-by-subset': '"true" or "false"',
    'upstream-hash-by-subset-size': 'number',
  };
  const allNames = annotationNames(markdown);
  for (const name of allNames) {
    if (known.has(name)) continue;
    const position = markdown.indexOf(name);
    const preceding = markdown.slice(0, position);
    const headings = [...preceding.matchAll(/^###\s+(.+)$/gm)];
    const anchor = slug(headings.at(-1)?.[1] ?? 'annotations');
    const suffix = name.slice(name.indexOf('/') + 1);
    annotations.push({
      name,
      type: inferredTypes[suffix] ?? 'string',
      documentation: sectionByAnchor.get(anchor) || `Official ingress-nginx annotation documented under ${anchor.replace(/-/g, ' ')}.`,
      docsUrl: `https://kubernetes.github.io/ingress-nginx/user-guide/nginx-configuration/annotations/#${anchor}`,
      migration: migrationFor(name, haproxyMappings),
    });
    known.add(name);
  }
  // The final controller renamed this annotation while retaining the documented
  // whitelist spelling as an alias. Include the canonical spelling so valid new manifests stay clean.
  if (!known.has('nginx.ingress.kubernetes.io/allowlist-source-range')) {
    const documented = annotations.find((annotation) => annotation.name.endsWith('/whitelist-source-range'));
    annotations.push({
      ...documented,
      name: 'nginx.ingress.kubernetes.io/allowlist-source-range',
      documentation: 'Canonical inclusive spelling of the documented whitelist-source-range annotation. Allows a comma-separated list of IP addresses and CIDR networks.',
      migration: migrationFor('nginx.ingress.kubernetes.io/allowlist-source-range', haproxyMappings),
    });
  }
  annotations.sort((left, right) => left.name.localeCompare(right.name));
  if (annotations.length < 100) throw new Error(`Expected at least 100 official annotations, found ${annotations.length}`);
  return {
    version: VERSION,
    source: SOURCE,
    sourceSha256: crypto.createHash('sha256').update(markdown).digest('hex'),
    haproxyMigrationSource: HAPROXY_SOURCE,
    haproxyMigrationSourceSha256: HAPROXY_SOURCE_SHA256,
    annotations,
  };
}

function annotationNames(markdown) {
  const prefix = 'nginx.ingress.kubernetes.io/';
  const names = new Set();
  let cursor = 0;
  while ((cursor = markdown.indexOf(prefix, cursor)) >= 0) {
    let end = cursor + prefix.length;
    while (end < markdown.length && 'abcdefghijklmnopqrstuvwxyz0123456789-'.includes(markdown[end])) end++;
    names.add(markdown.slice(cursor, end));
    cursor = end;
  }
  return [...names].sort();
}

function migrationDoc(catalog) {
  const rows = catalog.annotations.map((annotation) => {
    const target = (value) => `${value.portability === 'approximate' ? 'approximate, verify' : value.portability}: ${value.equivalent}`
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|');
    return `| \`${annotation.name}\` | ${target(annotation.migration.gatewayApi)} | ${target(annotation.migration.traefik)} | ${target(annotation.migration.f5)} | ${target(annotation.migration.haproxy)} |`;
  });
  return [
    '# ingress-nginx annotation migration guide',
    '',
    `Catalog source: [official ingress-nginx ${catalog.version} annotation documentation](${catalog.source}).`,
    '',
    'ingress-nginx was retired in March 2026. Existing installations continue to run, but the project no longer publishes bug fixes or security updates. This mapping is a migration inventory, not a promise of behavioral equivalence.',
    '',
    'Use **NGINX: ingress-nginx Migration Report** to scan the workspace. Gateway API mappings marked “approximate, verify” reflect semantic gaps or implementation-dependent support; run Ingress2Gateway as a starting point and review its warnings.',
    '',
    'The four arbitrary-snippet annotations (`configuration-snippet`, `server-snippet`, `auth-snippet`, and `stream-snippet`) deliberately have no portable equivalent. HAProxy controller 3.4 removed its raw config snippets; prefer a typed HAProxy option or an administrator-defined ValidationRules annotation and test it.',
    '',
    '| Annotation | Gateway API | Traefik | F5 NGINX Ingress | HAProxy Kubernetes Ingress |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    '## Safe migration sequence',
    '',
    '1. Inventory annotations and select a target based on required behavior and conformance, not just annotation count.',
    '2. Run the replacement controller alongside ingress-nginx on a separate address.',
    '3. Test routing, TLS, auth, headers, redirects, timeouts, body handling, source IPs, and failure behavior.',
    '4. Shift traffic gradually with a tested rollback path.',
    '5. Remove ingress-nginx only after production telemetry is clean.',
    '',
    'Useful upstream references: [HAProxy migration assistant](https://cdn.haproxy.com/ingress-nginx-migration-assistant), [HAProxy Kubernetes Ingress configuration](https://www.haproxy.com/documentation/kubernetes-ingress/community/configuration-reference/), [Ingress2Gateway 1.0](https://kubernetes.io/blog/2026/03/20/ingress2gateway-1-0-release/), [Gateway API migration guide](https://gateway-api.sigs.k8s.io/guides/getting-started/migrating-from-ingress-nginx/), [Traefik Middleware](https://doc.traefik.io/traefik/reference/routing-configuration/http/middlewares/overview/), and [F5 NGINX Ingress annotations](https://docs.nginx.com/nginx-ingress-controller/configuration/ingress-resources/advanced-configuration-with-annotations/).',
    '',
  ].join('\n');
}

async function main() {
  const [markdown, haproxyCsv] = await Promise.all([fetch(SOURCE), fetch(HAPROXY_SOURCE)]);
  const actualHaproxyHash = crypto.createHash('sha256').update(haproxyCsv).digest('hex');
  if (actualHaproxyHash !== HAPROXY_SOURCE_SHA256) {
    throw new Error(`HAProxy migration source hash changed: expected ${HAPROXY_SOURCE_SHA256}, got ${actualHaproxyHash}`);
  }
  const catalog = parse(markdown, haproxyMapping(haproxyCsv));
  const generated = `${JSON.stringify(catalog, null, 2)}\n`;
  const documentation = migrationDoc(catalog);
  if (process.argv.includes('--check')) {
    const existing = fs.readFileSync(OUTPUT, 'utf8');
    if (existing !== generated) throw new Error('ingress-nginx annotation catalog is out of date; run npm run ingress:generate');
    if (fs.readFileSync(DOC_OUTPUT, 'utf8') !== documentation) throw new Error('ingress-nginx migration guide is out of date; run npm run ingress:generate');
    return;
  }
  fs.writeFileSync(OUTPUT, generated);
  fs.writeFileSync(DOC_OUTPUT, documentation);
  console.log(`Wrote ${OUTPUT} and ${DOC_OUTPUT}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
