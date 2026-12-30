/**
 * Where /login leads once there is a session. Router state comes first; the
 * stash covers coming back to /login after an SSO attempt that failed or was
 * cancelled, where "Back to login" navigates without state.
 */
import { StrictMode } from 'react';
import { render } from '@testing-library/react';
import AfterSignIn from './AfterSignIn';
import { stashPostLoginRedirect, takePostLoginRedirect } from '../utils/postLoginRedirect';

const navigateMock = vi.fn();
let routerLocation;
vi.mock('react-router-dom', () => ({
  useNavigate: () => navigateMock,
  useLocation: () => routerLocation,
}));

beforeEach(() => {
  window.sessionStorage.clear();
  navigateMock.mockReset();
  routerLocation = { pathname: '/login', search: '', state: null };
});

const leadsTo = () => {
  render(<StrictMode><AfterSignIn /></StrictMode>);
  expect(navigateMock).toHaveBeenCalledTimes(1);
  const [to, options] = navigateMock.mock.calls[0];
  expect(options).toEqual({ replace: true });
  return to;
};

test('to the page that asked for the sign-in, with its query', () => {
  routerLocation.state = { from: '/cellars/abc/room?focusRack=def' };
  expect(leadsTo()).toBe('/cellars/abc/room?focusRack=def');
});

test('to an add-on\'s approve screen with its whole address, a state of 1,000 characters included', () => {
  const from = `/add-ons/connect?${new URLSearchParams({ client_id: 'addon_1', redirect_uri: 'https://labels.example/callback', state: 'a+/='.repeat(250) })}`;
  routerLocation.state = { from };
  expect(leadsTo()).toBe(from);
});

test('to a stashed destination when the router state is gone', () => {
  stashPostLoginRedirect('/wishlist');
  expect(leadsTo()).toBe('/wishlist');
});

test('to the cellars with neither', () => {
  expect(leadsTo()).toBe('/cellars');
});

test('never out of the app', () => {
  routerLocation.state = { from: '//evil.example/x' };
  expect(leadsTo()).toBe('/cellars');
});

test('the stash is used up even when router state wins, so it cannot be inherited later', () => {
  routerLocation.state = { from: '/cellars' };
  stashPostLoginRedirect('/wishlist');
  leadsTo();
  expect(takePostLoginRedirect()).toBeNull();
});
