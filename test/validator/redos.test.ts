import { findRedos } from '../../server/src/validation/regex/redos';

describe('findRedos', () => {
  it.each(['(a+)+$', '^(\\w*)*@', '(.*a)+x', '^/(\\d+\\s?)+$', '(a|a)+b', '^(\\w|\\d)*$', '(?:x+)+y', '(.*,){1,}z'])('flags %s', (pattern) => {
    expect(findRedos(pattern)).toBeDefined();
  });

  it.each([
    '^/(.*)$',
    '\\.php$',
    '^(\\w+\\.)+example\\.com$',
    '^/api/v[0-9]+/(.*)',
    '(?>a+)+b',
    '(a++)+b',
    '^(www\\.)?(.+)$',
    '(foo|bar)+',
    '^/(images|css|js)/.*\\.(png|jpg)$',
    '[(+',
    '(?i)\\.(jpg|png)$',
  ])('accepts %s', (pattern) => {
    expect(findRedos(pattern)).toBeUndefined();
  });
});
