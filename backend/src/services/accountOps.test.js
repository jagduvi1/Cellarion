/**
 * Self-service account operations — the ONE implementation behind the REST
 * routes (users preferences/profile, support, wine-requests) AND the MCP
 * self-service tools. These tests pin the validation contract both surfaces
 * rely on: allow-lists, length caps, HTML stripping, the notifications leaf
 * allow-list, the SSRF-aware source-URL check, and the exact $set updates.
 */

jest.mock('../models/User', () => ({ findByIdAndUpdate: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findOne: jest.fn(), distinct: jest.fn() }));
jest.mock('../models/SupportTicket', () => ({ create: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/WineRequest', () => jest.fn().mockImplementation(function (doc) {
  Object.assign(this, doc);
  this._id = 'wr1';
  this.save = jest.fn().mockResolvedValue(undefined);
}));
jest.mock('./supportTicketNotice', () => ({ notifyContactOfTicket: jest.fn() }));

const { notifyContactOfTicket } = require('./supportTicketNotice');
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const SupportTicket = require('../models/SupportTicket');
const WineRequest = require('../models/WineRequest');
const {
  buildPreferencesUpdate, updatePreferences,
  buildProfileUpdate, updateProfile,
  createSupportTicket, createWineRequest, validateSourceUrl,
} = require('./accountOps');

const UID = 'u1';
const OID = 'a'.repeat(24);

beforeEach(() => jest.clearAllMocks());

describe('buildPreferencesUpdate', () => {
  test('uppercases a valid currency and rejects an unknown one', async () => {
    expect((await buildPreferencesUpdate(UID, { currency: 'eur' })).update).toEqual({ 'preferences.currency': 'EUR' });
    expect((await buildPreferencesUpdate(UID, { currency: 'ZZZ' })).error.status).toBe(400);
  });

  test('temperatureUnit is C or F (case-insensitive), nothing else', async () => {
    expect((await buildPreferencesUpdate('u1', { temperatureUnit: 'f' })).update).toEqual({ 'preferences.temperatureUnit': 'F' });
    expect((await buildPreferencesUpdate('u1', { temperatureUnit: 'C' })).update).toEqual({ 'preferences.temperatureUnit': 'C' });
    expect((await buildPreferencesUpdate('u1', { temperatureUnit: 'K' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate('u1', { temperatureUnit: 1 })).error.status).toBe(400);
  });

  test('validates language, rating scale, rack nav and restock scope against their allow-lists', async () => {
    expect((await buildPreferencesUpdate(UID, { language: 'sv' })).update).toEqual({ 'preferences.language': 'sv' });
    // A community translation must be storable the day its locale folder lands,
    // without a backend release: language is validated by shape, not membership.
    expect((await buildPreferencesUpdate(UID, { language: 'de' })).update).toEqual({ 'preferences.language': 'de' });
    expect((await buildPreferencesUpdate(UID, { language: 'pt-BR' })).update).toEqual({ 'preferences.language': 'pt-BR' });
    expect((await buildPreferencesUpdate(UID, { language: 'not a language' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { language: '<script>' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { language: 42 })).error.status).toBe(400);
    // Shape alone bounds nothing — the subtag group repeats, so a megabyte of
    // "-ab" satisfies the pattern and would then be echoed by every /me
    // response, the GDPR export and the browser's localStorage.
    expect((await buildPreferencesUpdate(UID, { language: `en${'-ab'.repeat(600000)}` })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { language: `en${'-ab'.repeat(20)}` })).error.status).toBe(400);
    // numeric ratingScale is coerced to the string enum
    expect((await buildPreferencesUpdate(UID, { ratingScale: 100 })).update).toEqual({ 'preferences.ratingScale': '100' });
    expect((await buildPreferencesUpdate(UID, { ratingScale: '7' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { rackNavigation: 'room' })).update).toEqual({ 'preferences.rackNavigation': 'room' });
    expect((await buildPreferencesUpdate(UID, { rackNavigation: 'nope' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { cardImage: 'label' })).update).toEqual({ 'preferences.cardImage': 'label' });
    expect((await buildPreferencesUpdate(UID, { cardImage: 'photo' })).error.status).toBe(400);
    // theme: the three account-synced values only; anything else is rejected
    expect((await buildPreferencesUpdate(UID, { theme: 'system' })).update).toEqual({ 'preferences.theme': 'system' });
    expect((await buildPreferencesUpdate(UID, { theme: 'dark' })).update).toEqual({ 'preferences.theme': 'dark' });
    expect((await buildPreferencesUpdate(UID, { theme: 'blue' })).error.status).toBe(400);
    // null clears the account theme (back to per-device choice)
    expect((await buildPreferencesUpdate(UID, { theme: null }))).toEqual({ update: {}, unset: ['preferences.theme'] });
    expect((await buildPreferencesUpdate(UID, { restockScope: 'cellar' })).update).toEqual({ 'preferences.restockScope': 'cellar' });
    expect((await buildPreferencesUpdate(UID, { restockScope: 'some' })).error.status).toBe(400);
    // The cellar page's sort select, remembered on the account.
    expect((await buildPreferencesUpdate(UID, { cellarSort: 'maturity' })).update).toEqual({ 'preferences.cellarSort': 'maturity' });
    expect((await buildPreferencesUpdate(UID, { cellarSort: '-price' })).update).toEqual({ 'preferences.cellarSort': '-price' });
    // Only what the page offers: the search can order by rating, the select can't.
    expect((await buildPreferencesUpdate(UID, { cellarSort: 'rating' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { cellarSort: 'nope' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { cellarSort: null })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { cellarSort: { $ne: '' } })).error.status).toBe(400);
  });

  // Beta feedback 2026-10-12: the wine and vintage page's blocks fold away,
  // and stay folded on any device.
  test('collapsedBlocks: the whole list of folded blocks, known names only', async () => {
    expect((await buildPreferencesUpdate(UID, { collapsedBlocks: ['vintage.reviews', 'vintage.tasting'] })).update)
      .toEqual({ 'preferences.collapsedBlocks': ['vintage.reviews', 'vintage.tasting'] });
    // Unfolding everything stores an empty list; repeats are dropped.
    expect((await buildPreferencesUpdate(UID, { collapsedBlocks: [] })).update).toEqual({ 'preferences.collapsedBlocks': [] });
    expect((await buildPreferencesUpdate(UID, { collapsedBlocks: ['vintage.wine', 'vintage.wine'] })).update)
      .toEqual({ 'preferences.collapsedBlocks': ['vintage.wine'] });
    expect((await buildPreferencesUpdate(UID, { collapsedBlocks: ['vintage.nope'] })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { collapsedBlocks: 'vintage.wine' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { collapsedBlocks: [{ $ne: '' }] })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { collapsedBlocks: Array(50).fill('vintage.wine') })).error.status).toBe(400);
  });

  test('only the allow-listed notification leaves are set — arbitrary keys are ignored', async () => {
    const { update } = await buildPreferencesUpdate(UID, {
      notifications: {
        drinkWindow: { enabled: false, push: true },
        communityReply: { email: true },
        evil: { hacked: true },              // ignored: not a known category
        communityFollow: { email: true },    // ignored: follow has no email leaf
        supportReply: { email: false, push: true }, // push ignored: support answers are email-only
        ownerInquiry: { email: false, push: true }, // push ignored: owner questions' setting is email-only
      },
    });
    expect(update).toEqual({
      'preferences.notifications.drinkWindow.enabled': false,
      'preferences.notifications.drinkWindow.push': true,
      'preferences.notifications.communityReply.email': true,
      'preferences.notifications.supportReply.email': false,
      'preferences.notifications.ownerInquiry.email': false,
      emailOptOutAt: null, // an email turned on withdraws the unsubscribe-all objection
    });
    expect(Object.keys(update).some((k) => k.includes('evil') || k.includes('hacked'))).toBe(false);
  });

  // The one-click unsubscribe records an objection to all
  // email (User.emailOptOutAt). Turning any email back on in Settings withdraws
  // it — the per-category switches decide from then on. Turning one off, or
  // touching push only, never records one: the link is the objection.
  test('turning an email on clears emailOptOutAt; turning one off or changing push does not touch it', async () => {
    const on = (await buildPreferencesUpdate(UID, { notifications: { supportReply: { email: true } } })).update;
    expect(on).toEqual({ 'preferences.notifications.supportReply.email': true, emailOptOutAt: null });

    const off = (await buildPreferencesUpdate(UID, { notifications: { communityReply: { email: false }, drinkWindow: { push: true } } })).update;
    expect(off).toEqual({
      'preferences.notifications.communityReply.email': false,
      'preferences.notifications.drinkWindow.push': true,
    });
    expect((await buildPreferencesUpdate(UID, { currency: 'EUR' })).update).not.toHaveProperty('emailOptOutAt');
  });

  test('cellarOrder: the whole order, without repeats or cellars the member cannot reach', async () => {
    const [a, b, gone] = ['a', 'b', 'c'].map((x) => x.repeat(24));
    Cellar.distinct.mockResolvedValueOnce([a, b]); // as ObjectIds in the database: compared as text
    expect((await buildPreferencesUpdate(UID, { cellarOrder: [b, gone, a, b] })).update).toEqual({ 'preferences.cellarOrder': [b, a] });
    expect(Cellar.distinct).toHaveBeenLastCalledWith('_id', {
      _id: { $in: [b, gone, a] }, deletedAt: null, $or: [{ user: UID }, { 'members.user': UID }],
    });
    // [] goes back to newest first, without a lookup.
    Cellar.distinct.mockClear();
    expect((await buildPreferencesUpdate(UID, { cellarOrder: [] })).update).toEqual({ 'preferences.cellarOrder': [] });
    expect(Cellar.distinct).not.toHaveBeenCalled();
    for (const bad of [null, a, ['not-an-id'], [{ $ne: '' }], Array(501).fill(a)]) {
      expect((await buildPreferencesUpdate(UID, { cellarOrder: bad })).error.status).toBe(400);
    }
  });

  test('defaultCellarId: null clears, bad id rejected, foreign cellar rejected, owned cellar accepted', async () => {
    expect((await buildPreferencesUpdate(UID, { defaultCellarId: null })).update)
      .toEqual({ 'preferences.defaultCellarId': null });
    expect((await buildPreferencesUpdate(UID, { defaultCellarId: 'not-an-id' })).error.status).toBe(400);

    Cellar.findOne.mockResolvedValueOnce(null); // not owned / not a member
    expect((await buildPreferencesUpdate(UID, { defaultCellarId: OID })).error.message).toMatch(/not found or not accessible/);

    Cellar.findOne.mockResolvedValueOnce({ _id: OID });
    expect((await buildPreferencesUpdate(UID, { defaultCellarId: OID })).update)
      .toEqual({ 'preferences.defaultCellarId': OID });
    // The accessibility query is scoped to the caller.
    expect(Cellar.findOne).toHaveBeenLastCalledWith(expect.objectContaining({
      _id: OID, deletedAt: null,
      $or: [{ user: UID }, { 'members.user': UID }],
    }));
  });

  test('an empty patch is a 400 (nothing to change)', async () => {
    expect((await buildPreferencesUpdate(UID, {})).error.status).toBe(400);
  });

  test('earlyAccess ("Try new features early") takes a real boolean only — a stray string never switches a user into beta', async () => {
    expect((await buildPreferencesUpdate(UID, { earlyAccess: true })).update).toEqual({ 'preferences.earlyAccess': true });
    expect((await buildPreferencesUpdate(UID, { earlyAccess: false })).update).toEqual({ 'preferences.earlyAccess': false });
    expect((await buildPreferencesUpdate(UID, { earlyAccess: 'true' })).error.status).toBe(400);
    expect((await buildPreferencesUpdate(UID, { earlyAccess: 1 })).error.status).toBe(400);
  });
});

describe('updatePreferences', () => {
  test('persists the built update and returns the changed keys', async () => {
    User.findByIdAndUpdate.mockResolvedValue({ toJSON: () => ({}), preferences: { currency: 'EUR' } });
    const res = await updatePreferences(UID, { currency: 'eur' });
    expect(res.error).toBeUndefined();
    expect(res.changed).toEqual(['preferences.currency']);
    // A chosen currency also ends the first-sign-in guess (User.localeDefaultsPending).
    expect(User.findByIdAndUpdate).toHaveBeenCalledWith(
      UID, { $set: { 'preferences.currency': 'EUR' }, $unset: { localeDefaultsPending: 1 } }, { returnDocument: 'after' },
    );
  });

  test('a chosen language ends the pending first-sign-in guess; other settings leave it', async () => {
    User.findByIdAndUpdate.mockResolvedValue({ toJSON: () => ({}), preferences: {} });
    await updatePreferences(UID, { language: 'de' });
    expect(User.findByIdAndUpdate.mock.calls[0][1]).toMatchObject({ $unset: { localeDefaultsPending: 1 } });

    User.findByIdAndUpdate.mockClear();
    await updatePreferences(UID, { ratingScale: '100' });
    expect(User.findByIdAndUpdate.mock.calls[0][1]).not.toHaveProperty('$unset');
  });

  test('a validation error short-circuits before any DB write', async () => {
    const res = await updatePreferences(UID, { currency: 'ZZZ' });
    expect(res.error.status).toBe(400);
    expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  test('a missing user surfaces as 404', async () => {
    User.findByIdAndUpdate.mockResolvedValue(null);
    expect((await updatePreferences(UID, { currency: 'eur' })).error.status).toBe(404);
  });
});

describe('buildProfileUpdate', () => {
  test('strips HTML and enforces the length caps', () => {
    expect(buildProfileUpdate({ displayName: 'Jo <b>Wine</b>' }).update).toEqual({ displayName: 'Jo Wine' });
    expect(buildProfileUpdate({ displayName: 'x'.repeat(51) }).error.status).toBe(400);
    expect(buildProfileUpdate({ bio: 'y'.repeat(501) }).error.status).toBe(400);
    // empty string clears the field to null
    expect(buildProfileUpdate({ bio: '' }).update).toEqual({ bio: null });
  });

  test('validates visibility and rejects an empty patch', () => {
    expect(buildProfileUpdate({ profileVisibility: 'private' }).update).toEqual({ profileVisibility: 'private' });
    expect(buildProfileUpdate({ profileVisibility: 'secret' }).error.status).toBe(400);
    expect(buildProfileUpdate({}).error.status).toBe(400);
  });
});

describe('updateProfile', () => {
  test('persists and reports the changed keys', async () => {
    User.findByIdAndUpdate.mockResolvedValue({ _id: UID, username: 'jo' });
    const res = await updateProfile(UID, { bio: 'Loves Barolo' });
    expect(res.changed).toEqual(['bio']);
    expect(User.findByIdAndUpdate).toHaveBeenCalledWith(UID, { $set: { bio: 'Loves Barolo' } }, { returnDocument: 'after' });
  });
});

describe('createSupportTicket', () => {
  test('rejects a bad category, missing subject/message, and oversize text', async () => {
    expect((await createSupportTicket(UID, { category: 'rant', subject: 's', message: 'm' })).error.status).toBe(400);
    expect((await createSupportTicket(UID, { category: 'bug', subject: '  ', message: 'm' })).error.message).toMatch(/Subject/);
    expect((await createSupportTicket(UID, { category: 'bug', subject: 's', message: '' })).error.message).toMatch(/Message/);
    expect((await createSupportTicket(UID, { category: 'bug', subject: 'x'.repeat(201), message: 'm' })).error.status).toBe(400);
    expect((await createSupportTicket(UID, { category: 'bug', subject: 's', message: 'm'.repeat(5001) })).error.status).toBe(400);
    expect(SupportTicket.create).not.toHaveBeenCalled();
    expect(notifyContactOfTicket).not.toHaveBeenCalled();
  });

  test('the contact address is told of the ticket that was stored', async () => {
    const stored = { _id: 't9', category: 'bug', status: 'open' };
    SupportTicket.create.mockResolvedValue(stored);

    await createSupportTicket(UID, { category: 'bug', subject: 's', message: 'm' });

    expect(notifyContactOfTicket).toHaveBeenCalledTimes(1);
    expect(notifyContactOfTicket).toHaveBeenCalledWith(stored, 'created');
  });

  test('creates with HTML stripped from subject and message', async () => {
    SupportTicket.create.mockResolvedValue({ _id: 't1', category: 'help', status: 'open' });
    const res = await createSupportTicket(UID, { category: 'help', subject: 'Hi <i>there</i>', message: 'Need <b>help</b>' });
    expect(res.error).toBeUndefined();
    expect(SupportTicket.create).toHaveBeenCalledWith({
      user: UID, category: 'help', subject: 'Hi there', message: 'Need help',
    });
  });

  test('beta feedback names its feature; without a subject it takes the feature\'s English title', async () => {
    SupportTicket.create.mockResolvedValue({ _id: 't2', category: 'beta', status: 'open' });
    const res = await createSupportTicket(UID, { category: 'beta', feature: 'tableEdit', message: 'Love the bar at the bottom' });
    expect(res.error).toBeUndefined();
    expect(SupportTicket.create).toHaveBeenCalledWith({
      user: UID, category: 'beta', feature: 'tableEdit',
      subject: 'Early access feedback: Edit prices and vintages in the table', message: 'Love the bar at the bottom',
    });
    // A subject the sender wrote wins; beta feedback with no feature still files.
    await createSupportTicket(UID, { category: 'beta', feature: 'tableEdit', subject: 'Rows', message: 'm' });
    expect(SupportTicket.create).toHaveBeenLastCalledWith(expect.objectContaining({ subject: 'Rows', feature: 'tableEdit' }));
    await createSupportTicket(UID, { category: 'beta', message: 'm' });
    expect(SupportTicket.create).toHaveBeenLastCalledWith({ user: UID, category: 'beta', subject: 'Early access feedback', message: 'm' });
  });

  test('a feature key is checked: unknown keys and keys on non-beta tickets are refused', async () => {
    expect((await createSupportTicket(UID, { category: 'beta', feature: 'noSuchThing', message: 'm' })).error.status).toBe(400);
    expect((await createSupportTicket(UID, { category: 'bug', feature: 'tableEdit', subject: 's', message: 'm' })).error.status).toBe(400);
    expect(SupportTicket.create).not.toHaveBeenCalled();
  });
});

describe('validateSourceUrl', () => {
  test('accepts a public https URL and rejects junk, non-http, and private targets', () => {
    expect(validateSourceUrl('https://www.systembolaget.se/produkt/123')).toBeNull();
    expect(validateSourceUrl('')).toMatch(/required/);
    expect(validateSourceUrl('ftp://example.com')).toMatch(/http/);
    expect(validateSourceUrl('http://127.0.0.1/x')).toMatch(/private\/internal/);
    expect(validateSourceUrl('http://169.254.169.254/latest')).toMatch(/private\/internal/);
    expect(validateSourceUrl('http://192.168.1.1/x')).toMatch(/private\/internal/);
    expect(validateSourceUrl('not a url')).toMatch(/valid URL/);
  });

  // The structural classifier closes forms the old lexical
  // regex missed. WHATWG `new URL` canonicalizes decimal/hex/octal IPv4, and
  // isPrivateAddress catches IPv6 loopback/ULA/link-local + v4-mapped.
  test('rejects private targets in canonicalized-IPv4 and IPv6 forms', () => {
    expect(validateSourceUrl('http://2130706433/')).toMatch(/private\/internal/);   // decimal 127.0.0.1
    expect(validateSourceUrl('http://0x7f000001/')).toMatch(/private\/internal/);   // hex 127.0.0.1
    expect(validateSourceUrl('http://[::1]/')).toMatch(/private\/internal/);        // IPv6 loopback
    expect(validateSourceUrl('http://[fc00::1]/')).toMatch(/private\/internal/);    // IPv6 ULA
    expect(validateSourceUrl('http://[fe80::1]/')).toMatch(/private\/internal/);    // IPv6 link-local
    expect(validateSourceUrl('http://[::ffff:169.254.169.254]/')).toMatch(/private\/internal/); // v4-mapped metadata
    expect(validateSourceUrl('http://100.64.0.1/')).toMatch(/private\/internal/);   // CGNAT
    expect(validateSourceUrl('http://sub.localhost/')).toMatch(/private\/internal/); // localhost subdomain
    // A genuine public host still passes.
    expect(validateSourceUrl('https://www.vivino.com/wine/1')).toBeNull();
  });
});

describe('createWineRequest', () => {
  test('requires a wine name and a valid public source URL', async () => {
    expect((await createWineRequest(UID, { sourceUrl: 'https://x.com' })).error.status).toBe(400);
    expect((await createWineRequest(UID, { wineName: 'X', sourceUrl: 'http://10.0.0.1' })).error.message).toMatch(/private\/internal/);
    expect((await createWineRequest(UID, { wineName: 'x'.repeat(301), sourceUrl: 'https://x.com' })).error.status).toBe(400);
    expect((await createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://x.com', image: 'd'.repeat(500001) })).error.status).toBe(400);
  });

  test('accepts only http(s) links, inline images and own upload paths as the image (audit F06-1)', async () => {
    const submit = (image) => createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://x.com', image });
    expect((await submit('https://img.example.com/a.png')).wineRequest.image).toBe('https://img.example.com/a.png');
    expect((await submit('data:image/png;base64,iVBORw0KGgo=')).wineRequest.image).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect((await submit('/api/uploads/abc-123.png')).wineRequest.image).toBe('/api/uploads/abc-123.png');
    expect((await submit('')).wineRequest.image).toBeNull();
    expect((await submit('//attacker.example/a.png')).error.status).toBe(400);
    expect((await submit('javascript:alert(1)')).error.status).toBe(400);
    expect((await submit('http://10.0.0.1/a.png')).error.message).toMatch(/private\/internal/);
    expect((await submit('data:text/html;base64,PHNjcmlwdD4=')).error.status).toBe(400);
    expect((await submit('/api/uploads/../../etc/passwd')).error.status).toBe(400);
    expect((await submit('/etc/passwd')).error.status).toBe(400);
    expect((await submit('label.png')).error.status).toBe(400);
  });

  test('an own-origin upload URL passes when FRONTEND_URL names that origin', async () => {
    const prev = process.env.FRONTEND_URL;
    process.env.FRONTEND_URL = 'http://192.168.1.10';
    try {
      const own = await createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://x.com', image: 'http://192.168.1.10/api/uploads/abc.png' });
      expect(own.wineRequest.image).toBe('http://192.168.1.10/api/uploads/abc.png');
      const other = await createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://x.com', image: 'http://192.168.1.10/etc/passwd' });
      expect(other.error.status).toBe(400);
    } finally {
      if (prev === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = prev;
    }
  });

  test('creates a pending new_wine request, trimming the name', async () => {
    const res = await createWineRequest(UID, { wineName: '  Barolo Riserva  ', sourceUrl: 'https://vivino.com/w/1' });
    expect(res.error).toBeUndefined();
    expect(WineRequest).toHaveBeenCalledWith(expect.objectContaining({
      requestType: 'new_wine', wineName: 'Barolo Riserva', sourceUrl: 'https://vivino.com/w/1',
      image: null, user: UID, status: 'pending',
    }));
    expect(res.wineRequest.save).toHaveBeenCalled();
  });
});

describe('replyToTicket', () => {
  const { replyToTicket, TICKET_REPLY_CAP } = require('./accountOps');
  const TID = 'f'.repeat(24);
  const openTicket = (over = {}) => ({
    _id: TID, user: UID, status: 'in_progress', replies: [], save: jest.fn().mockResolvedValue(undefined), ...over,
  });

  test('rejects a malformed id (404, no cast-500), empty and oversize messages', async () => {
    expect((await replyToTicket(UID, 'not-an-id', 'hi')).error.status).toBe(404);
    SupportTicket.findOne.mockResolvedValue(openTicket());
    expect((await replyToTicket(UID, TID, '   ')).error.message).toMatch(/Message/);
    expect((await replyToTicket(UID, TID, 'x'.repeat(5001))).error.status).toBe(400);
  });

  test('404s a foreign/missing ticket (user-scoped query), 409s a closed one', async () => {
    SupportTicket.findOne.mockResolvedValue(null);
    expect((await replyToTicket(UID, TID, 'hi')).error.status).toBe(404);
    expect(SupportTicket.findOne).toHaveBeenCalledWith({ _id: TID, user: UID });
    SupportTicket.findOne.mockResolvedValue(openTicket({ status: 'closed' }));
    const closed = await replyToTicket(UID, TID, 'hi');
    expect(closed.error.status).toBe(409);
    expect(closed.error.message).toMatch(/closed/i);
  });

  test('caps the thread length', async () => {
    SupportTicket.findOne.mockResolvedValue(openTicket({
      replies: Array.from({ length: TICKET_REPLY_CAP }, () => ({ author: 'user', by: UID, message: 'x' })),
    }));
    expect((await replyToTicket(UID, TID, 'one more')).error.status).toBe(400);
  });

  test('appends the stripped reply as author:user and flips status back to open', async () => {
    const ticket = openTicket();
    SupportTicket.findOne.mockResolvedValue(ticket);
    const res = await replyToTicket(UID, TID, 'Still <b>broken</b> on Firefox');
    expect(res.error).toBeUndefined();
    expect(ticket.replies).toHaveLength(1);
    expect(ticket.replies[0]).toMatchObject({ author: 'user', by: UID, message: 'Still broken on Firefox' });
    expect(ticket.status).toBe('open');
    expect(ticket.save).toHaveBeenCalled();
  });

  test('the contact address is told of a reply that was saved, and of none that was refused', async () => {
    SupportTicket.findOne.mockResolvedValue(openTicket({ status: 'closed' }));
    await replyToTicket(UID, TID, 'hi');
    expect(notifyContactOfTicket).not.toHaveBeenCalled();

    const ticket = openTicket();
    SupportTicket.findOne.mockResolvedValue(ticket);
    await replyToTicket(UID, TID, 'Still broken');

    expect(notifyContactOfTicket).toHaveBeenCalledTimes(1);
    expect(notifyContactOfTicket).toHaveBeenCalledWith(ticket, 'replied');
  });
});

describe('closeTicket (the user marks their own ticket resolved)', () => {
  const { closeTicket } = require('./accountOps');
  const TID = 'e'.repeat(24);
  const ticketOf = (over = {}) => ({
    _id: TID, user: UID, status: 'in_progress', replies: [], save: jest.fn().mockResolvedValue(undefined), ...over,
  });

  test('404s a malformed id without querying, and a foreign/missing ticket (user-scoped query)', async () => {
    expect((await closeTicket(UID, 'not-an-id')).error.status).toBe(404);
    expect(SupportTicket.findOne).not.toHaveBeenCalled();
    SupportTicket.findOne.mockResolvedValue(null);
    expect((await closeTicket(UID, TID)).error.status).toBe(404);
    expect(SupportTicket.findOne).toHaveBeenCalledWith({ _id: TID, user: UID });
  });

  test('closes an open or answered ticket', async () => {
    const ticket = ticketOf();
    SupportTicket.findOne.mockResolvedValue(ticket);
    const res = await closeTicket(UID, TID);
    expect(res).toEqual({ ticket, alreadyClosed: false });
    expect(ticket.status).toBe('closed');
    expect(ticket.save).toHaveBeenCalled();
  });

  test('an already closed ticket is left as it is and reported as such', async () => {
    const ticket = ticketOf({ status: 'closed' });
    SupportTicket.findOne.mockResolvedValue(ticket);
    expect(await closeTicket(UID, TID)).toEqual({ ticket, alreadyClosed: true });
    expect(ticket.save).not.toHaveBeenCalled();
  });
});

describe('createWineRequest — links and the back label (#1460)', () => {
  test('sourceUrls follow sourceUrl in order, trimmed and without repeats; sourceUrl is the first', async () => {
    const res = await createWineRequest(UID, {
      wineName: 'X', sourceUrl: ' https://winery.example/x ', sourceUrls: ['https://review.example/x', 'https://winery.example/x', ''],
    });
    expect(res.error).toBeUndefined();
    expect(WineRequest).toHaveBeenCalledWith(expect.objectContaining({
      sourceUrl: 'https://winery.example/x', sourceUrls: ['https://winery.example/x', 'https://review.example/x'],
    }));
  });

  test('the first link may arrive in sourceUrls alone; a request with no link at all is refused as before', async () => {
    await createWineRequest(UID, { wineName: 'X', sourceUrls: ['https://a.example'] });
    expect(WineRequest).toHaveBeenCalledWith(expect.objectContaining({ sourceUrl: 'https://a.example', sourceUrls: ['https://a.example'] }));
    expect((await createWineRequest(UID, { wineName: 'X', sourceUrls: [] })).error.message).toBe('Source URL is required');
  });

  test('every link is checked like sourceUrl; more than three, a non-list and a non-string are refused', async () => {
    const submit = (sourceUrls) => createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://a.example', sourceUrls });
    expect((await submit(['http://10.0.0.1/x'])).error.message).toMatch(/private\/internal/);
    expect((await submit(['https://b.example', 'https://c.example', 'https://d.example'])).error.message).toMatch(/At most 3/);
    expect((await submit('https://b.example')).error.status).toBe(400);
    expect((await submit([42])).error.status).toBe(400);
  });

  test('the back label takes the shapes the front photo does, and is named in its error', async () => {
    const submit = (backImage) => createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://a.example', backImage });
    expect((await submit('data:image/png;base64,iVBORw0KGgo=')).wineRequest.backImage).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect((await submit('https://img.example.com/back.png')).wineRequest.backImage).toBe('https://img.example.com/back.png');
    expect((await submit(undefined)).wineRequest.backImage).toBeNull();
    const bad = await submit('javascript:alert(1)');
    expect(bad.error.status).toBe(400);
    expect(bad.error.message).toMatch(/^Back label:/);
    expect((await submit('d'.repeat(500001))).error.status).toBe(400);
  });
});

// The repeat check is quadratic in the list and the route takes megabytes of
// JSON: the length is refused BEFORE the loop.
describe('createWineRequest — an oversized link list is refused at once', () => {
  test('a list of 200,000 one-character strings is refused in well under a second', async () => {
    const sourceUrls = Array.from({ length: 200000 }, (_, i) => String(i));
    const started = Date.now();
    const res = await createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://a.example', sourceUrls });
    expect(Date.now() - started).toBeLessThan(500);
    expect(res.error.status).toBe(400);
    expect(res.error.message).toMatch(/At most 3/);
  });

  test('the form\'s list (sourceUrl repeated inside sourceUrls, three in all) still passes', async () => {
    const res = await createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://a.example', sourceUrls: ['https://a.example', 'https://b.example', 'https://c.example'] });
    expect(res.error).toBeUndefined();
    expect(WineRequest).toHaveBeenCalledWith(expect.objectContaining({ sourceUrls: ['https://a.example', 'https://b.example', 'https://c.example'] }));
  });

  test('four entries are refused even when they collapse to fewer distinct links', async () => {
    const res = await createWineRequest(UID, { wineName: 'X', sourceUrl: 'https://a.example', sourceUrls: ['https://a.example', 'https://a.example', 'https://a.example', 'https://b.example'] });
    expect(res.error.message).toMatch(/At most 3/);
  });
});
