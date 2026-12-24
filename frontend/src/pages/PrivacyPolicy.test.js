import { render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import PrivacyPolicy from './PrivacyPolicy';

// The page a guest joins a tasting on links to the part of the policy that is
// about them.

const scrolledTo = vi.fn();
beforeEach(() => {
  scrolledTo.mockClear();
  Element.prototype.scrollIntoView = function scrollIntoView() { scrolledTo(this); };
});
afterEach(() => { delete Element.prototype.scrollIntoView; });

const open = (address) => render(
  <HelmetProvider><MemoryRouter initialEntries={[address]}><PrivacyPolicy /></MemoryRouter></HelmetProvider>,
);

test('opened at one part, it goes there', () => {
  open('/privacy#tastings');
  expect(scrolledTo).toHaveBeenCalledTimes(1);
  expect(scrolledTo).toHaveBeenCalledWith(screen.getByRole('heading', { name: 'Tastings and their guests' }));
});

test.each(['/privacy', '/privacy#no-such-part'])('%s starts at the top', (address) => {
  open(address);
  expect(scrolledTo).not.toHaveBeenCalled();
});
