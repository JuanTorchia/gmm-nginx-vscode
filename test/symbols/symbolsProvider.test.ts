import { SymbolKind } from 'vscode-languageserver-types';
import { parseNginx } from '../../server/src/parser/parser';
import { provideSymbols } from '../../server/src/symbols/symbolsProvider';
import { provideFoldingRanges } from '../../server/src/folding/foldingProvider';
import { readFixture } from '../helpers/lint';

describe('document symbols', () => {
  it('lists blocks with server names and listen ports', () => {
    const [http] = provideSymbols(parseNginx(readFixture('debian/sites-available/app.example.com'), 'u'));
    expect(http!.name).toBe('map $http_upgrade $connection_upgrade');
    const all = provideSymbols(parseNginx(readFixture('debian/sites-available/app.example.com'), 'u'));
    expect(all.map((s) => s.name)).toEqual(['map $http_upgrade $connection_upgrade', 'upstream app_backend', 'server', 'server']);
    expect(all[2]!.detail).toBe('app.example.com www.app.example.com · listen 80, [::]:80');
    expect(all[2]!.kind).toBe(SymbolKind.Class);
    expect(all[3]!.children!.map((s) => s.name)).toContain('location ~* \\.(?:css|js|woff2?|svg|png|jpe?g|gif|ico)$');
  });

  it('does not descend into Lua blocks', () => {
    const symbols = provideSymbols(parseNginx('content_by_lua_block { local t = { } }', 'u'));
    expect(symbols[0]!.children).toEqual([]);
  });
});

describe('folding', () => {
  it('folds blocks and runs of standalone comments', () => {
    const text = '# a\n# b\nhttp {\n  server {\n    listen 80; # x\n  }\n}\n';
    expect(provideFoldingRanges(parseNginx(text, 'u'))).toEqual([
      { startLine: 2, endLine: 5 },
      { startLine: 3, endLine: 4 },
      { startLine: 0, endLine: 1, kind: 'comment' },
    ]);
  });

  it('folds nested # region / # endregion markers and ignores unmatched ones', () => {
    const text = [
      '# region upstreams',
      'upstream a { server 127.0.0.1; }',
      '  #region inner',
      'upstream b { server 127.0.0.1; }',
      '  # endregion',
      '#endregion',
      '# endregion stray',
      'listen 80; # region trailing',
      '# region unclosed',
    ].join('\n');
    const regions = provideFoldingRanges(parseNginx(text, 'u')).filter((r) => r.kind === 'region');
    expect(regions).toEqual([
      { startLine: 2, endLine: 4, kind: 'region' },
      { startLine: 0, endLine: 5, kind: 'region' },
    ]);
  });

  it('skips one-line blocks and unclosed blocks', () => {
    expect(provideFoldingRanges(parseNginx('events { }\nhttp {\n', 'u'))).toEqual([]);
  });
});
