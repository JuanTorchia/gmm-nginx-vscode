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
});
