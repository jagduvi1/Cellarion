/** A very long post is folded to its first lines, by the height it really has; all of it stays in the page. */
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key.split('.').at(-1) }) }));
const { default: FoldedText } = await import('./FoldedText');

const LINE = 20;
let lines;
let scrollBy;
beforeEach(() => {
  lines = 40;
  scrollBy = window.scrollBy;
  window.scrollBy = vi.fn();
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => lines * LINE);
  const real = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => Object.assign(Object.create(real(el)), { lineHeight: `${LINE}px` }));
});
afterEach(() => { vi.restoreAllMocks(); window.scrollBy = scrollBy; });

const text = () => screen.getByText(/Word/).parentElement;
const mount = (props) => render(<FoldedText html="<p>Word after word</p>" className="post" {...props} />);

test('a long post shows six lines and can be opened and folded again', () => {
  mount();
  expect(text()).toHaveClass('post', 'folded-text');
  expect(text().style.maxHeight).toBe('120px');
  expect(text().textContent).toBe('Word after word');

  const button = screen.getByRole('button', { name: 'showAll' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(button);
  expect(text().style.maxHeight).toBe('');
  expect(text()).not.toHaveClass('folded-text');
  expect(window.scrollBy).not.toHaveBeenCalled();

  // Its beginning is far above by now: the reader stays at this post.
  vi.spyOn(text(), 'getBoundingClientRect').mockReturnValue({ top: -500 });
  fireEvent.click(screen.getByRole('button', { name: 'showLess' }));
  expect(text()).toHaveClass('folded-text');
  expect(window.scrollBy).toHaveBeenCalledWith({ top: -564, behavior: 'instant' });
});

test.each([[14, false], [15, true]])('a post of %i lines is folded: %s', (count, folded) => {
  lines = count;
  mount();
  expect(text().classList.contains('folded-text')).toBe(folded);
  expect(screen.queryByRole('button') !== null).toBe(folded);
});

test('a post somebody asked for is shown whole, also when it was on the page already', () => {
  const { rerender } = mount({ whole: true });
  expect(text()).not.toHaveClass('folded-text');
  fireEvent.click(screen.getByRole('button', { name: 'showLess' }));
  expect(text()).toHaveClass('folded-text');
  rerender(<FoldedText html="<p>Word after word</p>" className="post" whole={false} />);
  expect(text()).toHaveClass('folded-text');
  rerender(<FoldedText html="<p>Word after word</p>" className="post" whole />);
  expect(text()).not.toHaveClass('folded-text');
});

test("unfolds where the browser's own search finds a word in the folded part, and the word stays in view", () => {
  mount();
  const word = text().firstChild;
  text().scrollTop = 300;
  fireEvent.scroll(text());
  expect(text()).not.toHaveClass('folded-text');
  expect(text().firstChild).toBe(word); // the very one the search has marked
  expect(text().scrollTop).toBe(0);
  expect(window.scrollBy).toHaveBeenCalledWith({ top: 300, behavior: 'instant' });
});

test('is measured again when the screen becomes wider or narrower', () => {
  let measure;
  vi.stubGlobal('ResizeObserver', class { constructor(fn) { measure = fn; } observe() {} disconnect() {} });
  lines = 10;
  mount();
  expect(screen.queryByRole('button')).toBeNull();
  lines = 22;
  act(() => measure());
  expect(text()).toHaveClass('folded-text');
  vi.unstubAllGlobals();
});
