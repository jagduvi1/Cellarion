import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// SuperAdmin → Feature flags: each flagged feature's state moves between off,
// only me, beta and everyone without a deploy; the forum thread link is saved on its
// own; the notices the server sent are reported back.

const apiFetch = vi.fn();
const setUser = vi.fn();
let user;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch, user, setUser }) }));
const getFeatures = vi.fn();
const saveFeature = vi.fn();
vi.mock('../../api/admin', () => ({
  superadminGetFeatures: (...a) => getFeatures(...a),
  superadminSaveFeature: (...a) => saveFeature(...a),
}));

const { default: TabFeatures } = await import('./TabFeatures');

const json = (body, ok = true) => ({ ok, json: async () => body });
const FLAG = {
  key: 'vintagePage', title: 'One page per wine and vintage', state: 'beta',
  betaAt: '2026-10-10T08:00:00.000Z', releasedAt: null, forumPath: null, feedback: { total: 2, open: 1 },
};

beforeEach(() => {
  vi.clearAllMocks();
  user = { username: 'root', isSuperAdmin: true, superAdminFeatures: ['otherThing'] };
  getFeatures.mockResolvedValue(json({ optedIn: 4, features: [FLAG] }));
});

const renderTab = () => render(<MemoryRouter><TabFeatures /></MemoryRouter>);

test('lists each flag with its state, its feedback and a link to that feedback in the queue', async () => {
  renderTab();
  expect(await screen.findByText('One page per wine and vintage')).toBeInTheDocument();
  expect(screen.getByText(/4 members try new features early/)).toBeInTheDocument();
  expect(screen.getByLabelText('State of One page per wine and vintage')).toHaveValue('beta');
  expect(screen.getByText(/2 tickets · 1 not closed/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'open in the support queue' })).toHaveAttribute('href', '/admin/support?category=beta&feature=vintagePage');
});

test('moving a flag saves its state and reports who was told', async () => {
  saveFeature.mockResolvedValue(json({ feature: { ...FLAG, state: 'everyone' }, notified: { announced: 0, thanked: 2 } }));
  renderTab();
  fireEvent.change(await screen.findByLabelText('State of One page per wine and vintage'), { target: { value: 'everyone' } });
  await waitFor(() => expect(saveFeature).toHaveBeenCalledWith(apiFetch, 'vintagePage', { state: 'everyone' }));
  expect(await screen.findByText(/thanked 2 feedback senders/)).toBeInTheDocument();
  expect(getFeatures).toHaveBeenCalledTimes(2); // reloaded after the save
});

test('"Only me" shows the feature in this app at once, tells nobody, and every other state takes it out again', async () => {
  const moveTo = async (state) => {
    saveFeature.mockResolvedValue(json({ feature: { ...FLAG, state }, notified: { announced: 0, thanked: 0 } }));
    fireEvent.change(screen.getByLabelText('State of One page per wine and vintage'), { target: { value: state } });
    await waitFor(() => expect(saveFeature).toHaveBeenLastCalledWith(apiFetch, 'vintagePage', { state }));
    await waitFor(() => expect(setUser).toHaveBeenCalled());
    return setUser.mock.calls.pop()[0];
  };
  const { unmount } = renderTab();
  await screen.findByText('One page per wine and vintage');
  expect(screen.getByRole('option', { name: /^Only me/ })).toHaveValue('superadmin');
  expect(await moveTo('superadmin')).toEqual({ ...user, superAdminFeatures: ['otherThing', 'vintagePage'] });
  expect(await screen.findByText(/^Saved — One page per wine and vintage is now superadmin$/)).toBeInTheDocument();
  unmount();

  user = { ...user, superAdminFeatures: ['otherThing', 'vintagePage'] };
  setUser.mockClear();
  renderTab();
  await screen.findByText('One page per wine and vintage');
  expect(await moveTo('off')).toEqual({ ...user, superAdminFeatures: ['otherThing'] });
});

test('what "Only me" does not do is said: at once on another device, for every add-on, for guests, or unseen by other admins', async () => {
  renderTab();
  const said = (await screen.findByText('Only me:')).parentElement;
  for (const words of [/another device .* after it is loaded again/, /Other admins can read in the audit log/, /only Déjà Bu works, with the cellars you own/, /your own server .* needs Beta or Everyone/, /invite nobody/]) {
    expect(said).toHaveTextContent(words);
  }
});

test('a forum link typed on one row survives a save on another row', async () => {
  const OTHER = { ...FLAG, key: 'otherThing', title: 'Other thing', state: 'off' };
  getFeatures.mockResolvedValue(json({ optedIn: 4, features: [FLAG, OTHER] }));
  saveFeature.mockResolvedValue(json({ feature: { ...OTHER, state: 'beta' }, notified: { announced: 0, thanked: 0 } }));
  renderTab();
  const input = await screen.findByLabelText('Forum thread for One page per wine and vintage');
  fireEvent.change(input, { target: { value: '/community/discussions/draft' } });
  fireEvent.change(screen.getByLabelText('State of Other thing'), { target: { value: 'beta' } });
  await waitFor(() => expect(getFeatures).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByLabelText('Forum thread for One page per wine and vintage')).toHaveValue('/community/discussions/draft'));
});

test('the forum link is saved on its own; a refusal shows the server\'s reason', async () => {
  saveFeature.mockResolvedValue(json({ error: 'forumPath must point to a page on this site' }, false));
  renderTab();
  const input = await screen.findByLabelText('Forum thread for One page per wine and vintage');
  const save = screen.getByRole('button', { name: 'Save link' });
  expect(save).toBeDisabled();
  fireEvent.change(input, { target: { value: 'https://elsewhere.example.com/x' } });
  fireEvent.click(save);
  await waitFor(() => expect(saveFeature).toHaveBeenCalledWith(apiFetch, 'vintagePage', { forumPath: 'https://elsewhere.example.com/x' }));
  expect(await screen.findByText('forumPath must point to a page on this site')).toBeInTheDocument();
});
