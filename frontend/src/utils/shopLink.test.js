import shopLink from './shopLink';

// The site stands beside the link, so that a person sees where it leads before they go.

test('an http(s) address with the site it leads to, whatever the rest of it claims', () => {
  expect(shopLink('https://www.shop.example/red?from=cellarion.app')).toEqual({ href: 'https://www.shop.example/red?from=cellarion.app', host: 'shop.example' });
  expect(shopLink('https://cellarion.app@evil.example/x').host).toBe('evil.example');
});

test.each(['javascript:alert(1)', 'data:text/html,x', 'shop.example', 'https://', '', null, undefined, 7])('%s is no link', (url) => {
  expect(shopLink(url)).toBeNull();
});
