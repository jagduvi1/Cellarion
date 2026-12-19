/**
 * services/pendingShares: a cellar shared before the member had an account is
 * announced in the new member's own language once they join.
 */
jest.mock('../models/PendingShare', () => ({ find: jest.fn(), deleteMany: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findById: jest.fn() }));
jest.mock('./notifications', () => ({ createNotification: jest.fn() }));
jest.mock('./dataVersion', () => ({ bumpDataVersion: jest.fn() }));
// English as shipped, plus a test language with part of the strings.
jest.mock('../utils/serverI18n', () => {
  const actual = jest.requireActual('../utils/serverI18n');
  const nb = {
    server: {
      notifications: {
        sharing: {
          someone: 'Noen (test)',
          roles: { editor: 'redaktør (test)' },
          cellarShared: { message: '{{who}} delte «{{cellar}}» ({{role}}) (test)' },
        },
      },
    },
  };
  const { tFor } = actual.createServerI18n({ en: actual.loadResources().en, nb });
  return { ...actual, tFor };
});

const PendingShare = require('../models/PendingShare');
const Cellar = require('../models/Cellar');
const { createNotification } = require('./notifications');
const { resolvePendingShares } = require('./pendingShares');

const USER_ID = '64b000000000000000000002';
const CELLAR_ID = '64b0000000000000000000c1';

function setUp(invitedBy) {
  const invite = { cellar: { _id: CELLAR_ID, name: 'Home' }, role: 'editor', invitedBy };
  PendingShare.find.mockReturnValue({ populate: () => ({ populate: () => Promise.resolve([invite]) }) });
  PendingShare.deleteMany.mockResolvedValue({});
  Cellar.findById.mockResolvedValue({ _id: CELLAR_ID, user: 'owner', members: [], save: jest.fn() });
}

beforeEach(() => jest.clearAllMocks());

test('the new member\'s language, with the role translated', async () => {
  setUp({ username: 'kari' });
  await resolvePendingShares({ _id: USER_ID, email: 'ola@example.com', preferences: { language: 'nb' } });
  // The title is not translated in the test language: English, per key.
  expect(createNotification).toHaveBeenCalledWith(
    USER_ID, 'cellar_shared', 'Cellar shared with you', 'kari delte «Home» (redaktør (test)) (test)', '/cellars',
  );
});

test('an inviter who is gone is "someone" in that language', async () => {
  setUp(null);
  await resolvePendingShares({ _id: USER_ID, email: 'ola@example.com', preferences: { language: 'nb' } });
  expect(createNotification.mock.calls[0][3]).toBe('Noen (test) delte «Home» (redaktør (test)) (test)');
});

test('in English, the text reads as before', async () => {
  setUp({ username: 'kari' });
  await resolvePendingShares({ _id: USER_ID, email: 'ola@example.com' });
  expect(createNotification.mock.calls[0][3]).toBe('kari shared their cellar "Home" with you (editor).');
});
