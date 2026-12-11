import * as fs from 'fs';
import * as path from 'path';

const ROOT = path.resolve(__dirname, '../..');
const grammar = JSON.parse(fs.readFileSync(path.join(ROOT, 'syntaxes/nginx.tmLanguage.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

function collect(node: unknown, key: string, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((child) => collect(child, key, out));
  else if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === key && typeof v === 'string') out.push(v);
      else collect(v, key, out);
    }
  }
  return out;
}

describe('TextMate grammar', () => {
  it('is registered for the nginx language', () => {
    expect(grammar.scopeName).toBe('source.nginx');
    expect(manifest.contributes.grammars[0]).toMatchObject({ language: 'nginx', scopeName: 'source.nginx' });
  });

  it('only includes repository rules that exist', () => {
    const keys = new Set(Object.keys(grammar.repository));
    for (const include of collect(grammar, 'include')) {
      if (include.startsWith('#')) expect(keys).toContain(include.slice(1));
    }
  });

  it('compiles every pattern as a JavaScript regular expression', () => {
    const patterns = [...collect(grammar, 'match'), ...collect(grammar, 'begin'), ...collect(grammar, 'end')];
    expect(patterns.length).toBeGreaterThan(10);
    for (const pattern of patterns) expect(() => new RegExp(pattern)).not.toThrow();
  });

  it('highlights directives, blocks, variables, strings and comments', () => {
    const scopes = collect(grammar, 'name');
    for (const scope of [
      'entity.name.function.directive.nginx',
      'keyword.control.block.nginx',
      'variable.other.nginx',
      'string.quoted.double.nginx',
      'comment.line.number-sign.nginx',
      'string.regexp.location.nginx',
    ]) {
      expect(scopes).toContain(scope);
    }
  });

  it('matches directive lines', () => {
    const directive = new RegExp(grammar.repository.directive.begin);
    expect(directive.exec('    proxy_pass http://x;')![1]).toBe('proxy_pass');
    const comment = new RegExp(grammar.repository.comment.match);
    expect(comment.test('  # comment')).toBe(true);
    expect(comment.test('a#b')).toBe(false);
  });
});

describe('file detection', () => {
  const language = manifest.contributes.languages[0];
  it('recognizes nginx.conf, *.nginx and conf files under nginx folders', () => {
    expect(language.filenames).toContain('nginx.conf');
    expect(language.extensions).toContain('.nginx');
    expect(language.filenamePatterns).toEqual(
      expect.arrayContaining(['**/sites-available/*', '**/sites-enabled/*', '**/conf.d/*.conf'])
    );
  });

  it('recognizes envsubst templates of the official Docker image', () => {
    expect(language.filenamePatterns).toEqual(expect.arrayContaining(['**/*.conf.template', '**/nginx/**/*.template']));
  });

  it('recognizes Jinja templates of Ansible roles', () => {
    expect(language.filenamePatterns).toEqual(expect.arrayContaining(['**/*.conf.j2', '**/*.nginx.j2']));
  });
});
