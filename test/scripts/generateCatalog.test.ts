// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parseModulePage } = require('../../scripts/generate-catalog.cjs');

const PAGE = `
<a name="example_dir"></a><div class="directive"><table cellspacing="0">
<tr><th>Syntax:</th><td><code><strong>example_dir</strong>
 <code><i>size</i></code> [<code>always</code>];</code><br></td></tr>
<tr><th>Default:</th><td><pre>example_dir 1k;</pre></td></tr>
<tr><th>Context:</th><td><code>http</code>, <code>server</code><br></td></tr>
</table><p>This directive appeared in version 1.25.1.</p></div><p>
Sets the <code>size</code>. See <a href="#other">other</a>.
This directive is available as part of our commercial subscription.
</p><blockquote class="example"><pre>
example_dir 2k;
</pre></blockquote>
<a name="other"></a><center><h4>Embedded Variables</h4></center>`;

describe('catalog generator', () => {
  it('extracts syntax, default, context, version and description', () => {
    const [entry] = parseModulePage(PAGE, 'http/ngx_http_example_module.html');
    expect(entry).toMatchObject({
      name: 'example_dir',
      module: 'ngx_http_example_module',
      family: 'http',
      syntax: ['example_dir size [always];'],
      default: ['example_dir 1k;'],
      contexts: ['http', 'server'],
      since: '1.25.1',
      commercial: true,
      url: 'https://nginx.org/en/docs/http/ngx_http_example_module.html#example_dir',
    });
    expect(entry.description).toContain('Sets the `size`. See [other](https://nginx.org/en/docs/http/ngx_http_example_module.html#other).');
    expect(entry.description).toContain('```nginx\nexample_dir 2k;\n```');
    expect(entry.description).not.toContain('Embedded Variables');
  });

  it('fully removes nested and malformed tags from generated text', () => {
    const hostilePage = PAGE.replace('Sets the <code>size</code>.', 'Sets <<script>script>alert(1)</script> and <code><<b>size></code>.');
    const [entry] = parseModulePage(hostilePage, 'http/ngx_http_example_module.html');
    expect(entry.description).toContain('Sets alert(1) and ``.');
    expect(entry.description).not.toContain('<');
    expect(entry.description).not.toContain('>');
  });
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { buildCatalog, formatVersion } = require('../../scripts/generate-tls-profiles.cjs');

describe('TLS profile generator', () => {
  const configuration = (versions: string[]): Record<string, unknown> => ({
    tls_versions: versions,
    ciphers: { iana: ['IGNORED'], openssl: ['ECDHE-RSA-AES128-GCM-SHA256'] },
    ciphersuites: ['TLS_AES_128_GCM_SHA256'],
    tls_curves: ['X25519'],
    dh_param_size: 2048,
    hsts_min_age: 63072000,
    ocsp_staple: true,
    server_preferred_order: false,
    oldest_clients: ['ignored'],
  });

  it('keeps the fields the lint uses and normalizes the version', () => {
    const catalog = buildCatalog({ version: 6, configurations: { intermediate: configuration(['TLSv1.2']), modern: configuration(['TLSv1.3']), old: {} } });
    expect(catalog.version).toBe('6.0');
    expect(Object.keys(catalog.profiles)).toEqual(['intermediate', 'modern']);
    expect(catalog.profiles.modern).toEqual({
      protocols: ['TLSv1.3'],
      ciphers: ['ECDHE-RSA-AES128-GCM-SHA256'],
      ciphersuites: ['TLS_AES_128_GCM_SHA256'],
      curves: ['X25519'],
      dhParamSize: 2048,
      hstsMinAge: 63072000,
      ocspStaple: true,
      serverPreferredOrder: false,
    });
    expect(formatVersion(5.7)).toBe('5.7');
  });

  it('fails when a profile is missing', () => {
    expect(() => buildCatalog({ version: 7, configurations: { intermediate: configuration([]) } })).toThrow('has no "modern" configuration');
  });
});
