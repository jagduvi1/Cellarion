import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ShareButton from './ShareButton';
import { track } from '../utils/track';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key) => key }),
}));

vi.mock('../utils/track', () => ({ track: vi.fn() }));

const URL_SHARED = 'https://cellarion.app/wines/some-wine';

function openMenu(props = {}) {
  render(<ShareButton title="Some Wine" text="Check out Some Wine" url={URL_SHARED} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'share.share' }));
}

describe('ShareButton counts the channel a member picks', () => {
  beforeEach(() => {
    track.mockClear();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockResolvedValue() },
      configurable: true,
    });
  });

  afterEach(() => {
    delete navigator.share;
  });

  it('counts copy link and the Instagram copy', async () => {
    openMenu();
    fireEvent.click(screen.getByText('share.copyLink'));
    await waitFor(() => expect(track).toHaveBeenCalledWith('share', { channel: 'copy-link' }));
    fireEvent.click(screen.getByText('share.copyForInstagram'));
    await waitFor(() => expect(track).toHaveBeenCalledWith('share', { channel: 'instagram' }));
  });

  it.each([
    ['share.sendViaEmail', 'email'],
    ['share.shareOnX', 'x'],
    ['share.shareOnFacebook', 'facebook'],
    ['share.shareOnWhatsApp', 'whatsapp'],
  ])('counts %s as %s', (label, channel) => {
    openMenu();
    const link = screen.getByText(label).closest('a');
    // Stop jsdom from trying to follow the link; the count happens in onClick.
    link.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link);
    expect(track).toHaveBeenCalledWith('share', { channel });
  });

  it('counts the recommend choice', () => {
    const onRecommend = vi.fn();
    openMenu({ onRecommend });
    fireEvent.click(screen.getByText('share.recommendToFriend'));
    expect(track).toHaveBeenCalledWith('share', { channel: 'recommend' });
    expect(onRecommend).toHaveBeenCalled();
  });

  it('counts the phone share sheet only when the share went through', async () => {
    navigator.share = vi.fn().mockRejectedValueOnce(new Error('AbortError')).mockResolvedValueOnce();
    openMenu();
    fireEvent.click(screen.getByText('share.shareViaApps'));
    await waitFor(() => expect(screen.queryByText('share.shareViaApps')).toBeNull());
    expect(navigator.share).toHaveBeenCalledTimes(1);
    expect(track).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'share.share' }));
    fireEvent.click(screen.getByText('share.shareViaApps'));
    await waitFor(() => expect(track).toHaveBeenCalledWith('share', { channel: 'apps' }));
  });

  it('sends nothing but the channel: no wine, link or message', async () => {
    openMenu();
    fireEvent.click(screen.getByText('share.copyLink'));
    await waitFor(() => expect(track).toHaveBeenCalled());
    for (const [, data] of track.mock.calls) {
      expect(Object.keys(data)).toEqual(['channel']);
    }
  });
});
