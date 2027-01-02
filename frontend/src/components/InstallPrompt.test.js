import { render, screen, fireEvent, act, within } from '@testing-library/react';
import en from '../locales/en/translation.json';
import { get } from '../locales/coverage';
import InstallPrompt from './InstallPrompt';

// The bar that offers Cellarion as an app: an Install button where the browser
// has an install prompt, and the steps to do it by hand on iPhone, iPad and in
// Safari on a Mac, which never offer one.

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../utils/track', () => ({ track }));
// The real English texts: the steps are the feature.
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => get(en, key) ?? key }) }));

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const IPHONE_SAFARI = { userAgent: `${IOS} Version/18.6 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5 };
const IPAD_SAFARI = { userAgent: `${MAC} Version/18.6 Safari/605.1.15`, maxTouchPoints: 5 };
const MAC_SAFARI_17 = { userAgent: `${MAC} Version/17.0 Safari/605.1.15`, maxTouchPoints: 0 };
const MAC_SAFARI_26 = { userAgent: `${MAC} Version/26.1 Safari/605.1.15`, maxTouchPoints: 0 };
const MAC_SAFARI_16 = { userAgent: `${MAC} Version/16.6 Safari/605.1.15`, maxTouchPoints: 0 };
const ANDROID_CHROME = { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', maxTouchPoints: 5 };

const HOME_SCREEN = 'Add Cellarion to your home screen';
const DOCK = 'Add Cellarion to your Dock';
const INSTALL = 'Install Cellarion for quick access';

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
}

function renderOn(device, { installed = false } = {}) {
  vi.stubGlobal('navigator', device);
  vi.stubGlobal('matchMedia', (query) => ({ matches: installed && query === '(display-mode: standalone)' }));
  return render(<InstallPrompt />);
}

function offerInstall(outcome = 'accepted') {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(),
    userChoice: Promise.resolve({ outcome }),
  });
  act(() => { window.dispatchEvent(event); });
  return event;
}

const steps = () => within(screen.getByRole('dialog')).getAllByRole('listitem').map((li) => li.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', memoryStorage());
  vi.stubGlobal('sessionStorage', memoryStorage());
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the steps for iPhone, iPad and the Mac', () => {
  test.each([
    ['Safari on an iPhone', IPHONE_SAFARI],
    ['Safari on an iPad, which calls itself a Mac', IPAD_SAFARI],
    ['Chrome on an iPhone', { ...IPHONE_SAFARI, userAgent: `${IOS} CriOS/140.0.0.0 Mobile/15E148 Safari/604.1` }],
    ['Firefox on an iPhone', { ...IPHONE_SAFARI, userAgent: `${IOS} FxiOS/140.0 Mobile/15E148 Safari/605.1.15` }],
    ['Edge on an iPhone', { ...IPHONE_SAFARI, userAgent: `${IOS} Version/18.0 EdgiOS/140.0.0.0 Mobile/15E148 Safari/604.1` }],
    ['Chrome on an iPad that asks for desktop pages', { ...IPAD_SAFARI, userAgent: `${MAC} CriOS/140 Version/11.1.1 Safari/605.1.15` }],
  ])('%s: the home screen', (_, device) => {
    renderOn(device);
    expect(screen.getByText(HOME_SCREEN)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show how' }));
    expect(steps()).toEqual([
      expect.stringContaining('Share button'),
      expect.stringContaining('“Add to Home Screen”'),
      expect.stringContaining('“Add”'),
    ]);
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Safari');
  });

  test.each([['17', MAC_SAFARI_17], ['26', MAC_SAFARI_26]])('Safari %s on a Mac: the Dock', (_, device) => {
    renderOn(device);
    expect(screen.getByText(DOCK)).toBeInTheDocument();
    expect(screen.queryByText(HOME_SCREEN)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show how' }));
    expect(steps()).toEqual([
      expect.stringContaining('File menu'),
      expect.stringContaining('“Add to Dock”'),
      expect.stringContaining('“Add”'),
    ]);
  });

  test.each([
    ['Safari 16 on a Mac, which has no Add to Dock', MAC_SAFARI_16],
    ['Chrome on a Mac', { ...MAC_SAFARI_17, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' }],
    ['Firefox on a Mac', { ...MAC_SAFARI_17, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0' }],
    ['DuckDuckGo on a Mac', { ...MAC_SAFARI_17, userAgent: `${MAC_SAFARI_17.userAgent} Ddg/17.0` }],
    ['Chrome on Android', ANDROID_CHROME],
    ['a web view on Android', { ...ANDROID_CHROME, userAgent: 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36' }],
    ['the Facebook app', { ...IPHONE_SAFARI, userAgent: `${IOS} Mobile/15E148 [FBAN/FBIOS;FBAV/500.0.0;FBDV/iPhone16,1]` }],
    ['the Instagram app', { ...IPHONE_SAFARI, userAgent: `${IOS} Mobile/15E148 Instagram 350.0.0 (iPhone16,1; iOS 18_6)` }],
    ['the LinkedIn app', { ...IPHONE_SAFARI, userAgent: `${IOS} Mobile/15E148 [LinkedInApp]/9.30` }],
    ['the Line app', { ...IPHONE_SAFARI, userAgent: `${IOS} Mobile/15E148 Safari Line/15.0.0` }],
    ['the Google app', { ...IPHONE_SAFARI, userAgent: `${IOS} GSA/380.0 Mobile/15E148 Safari/604.1` }],
    ['an app viewer without a name', { ...IPHONE_SAFARI, userAgent: `${IOS} Mobile/15E148` }],
  ])('%s: nothing', (_, device) => {
    const { container } = renderOn(device);
    expect(container).toBeEmptyDOMElement();
  });

  test.each([
    ['opened from the home screen', { ...IPHONE_SAFARI, standalone: true }, {}],
    ['running as an app on an iPhone', IPHONE_SAFARI, { installed: true }],
    ['running as an app on a Mac', MAC_SAFARI_17, { installed: true }],
  ])('%s: nothing', (_, device, options) => {
    const { container } = renderOn(device, options);
    expect(container).toBeEmptyDOMElement();
  });

  test('opening the steps and closing the bar are counted; closing the steps keeps the bar', () => {
    renderOn(IPHONE_SAFARI);
    expect(track).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Show how' }));
    expect(track.mock.calls).toEqual([['install-hint', { outcome: 'steps' }]]);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(HOME_SCREEN)).toBeInTheDocument();
    expect(track).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(HOME_SCREEN)).toBeNull();
    expect(track).toHaveBeenLastCalledWith('install-hint', { outcome: 'dismissed' });
    expect(track).toHaveBeenCalledTimes(2);
  });

  test('a dismissal is kept on the device, also in a new session', () => {
    const { unmount } = renderOn(IPHONE_SAFARI);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    unmount();
    vi.stubGlobal('sessionStorage', memoryStorage());

    const { container } = renderOn(IPHONE_SAFARI);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the Install button, where the browser has an install prompt', () => {
  test('appears when the browser offers it, and starts the install', async () => {
    renderOn(ANDROID_CHROME);
    const event = offerInstall();
    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByText(INSTALL)).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Install' })); });
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(track.mock.calls).toEqual([['install-prompt', { outcome: 'accepted' }]]);
    expect(screen.queryByText(INSTALL)).toBeNull();
  });

  test('a dismissal lasts for the session and does not touch the one for the steps', () => {
    const first = renderOn(ANDROID_CHROME);
    offerInstall();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(track).not.toHaveBeenCalled();
    first.unmount();

    const second = renderOn(ANDROID_CHROME);
    offerInstall();
    expect(screen.queryByText(INSTALL)).toBeNull();
    second.unmount();

    vi.stubGlobal('sessionStorage', memoryStorage());
    renderOn(ANDROID_CHROME);
    offerInstall();
    expect(screen.getByText(INSTALL)).toBeInTheDocument();
  });
});
