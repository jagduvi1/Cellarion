/**
 * services/contributionGate — the ban check and the daily suggestion budget.
 * The account is a real User document built from only the fields the gate
 * selects, so a field the gate reads without selecting it never carries the
 * account's value here.
 */
jest.mock('../models/WineCorrectionProposal', () => ({ countDocuments: jest.fn() }));
jest.mock('../models/RegistryDataKey', () => ({ countDocuments: jest.fn() }));
jest.mock('../models/RegistryDataValue', () => ({ countDocuments: jest.fn() }));

const User = require('../models/User');
const WineCorrectionProposal = require('../models/WineCorrectionProposal');
const RegistryDataKey = require('../models/RegistryDataKey');
const RegistryDataValue = require('../models/RegistryDataValue');
const { TIER_DAILY, checkContributionGate } = require('./contributionGate');

const USER_ID = '64b000000000000000000001';
const COUNTED = [WineCorrectionProposal, RegistryDataKey, RegistryDataValue];

function account(fields) {
  jest.spyOn(User, 'findById').mockReturnValue({
    select: async (selection) => {
      if (!fields) return null;
      const selected = new Set(selection.split(' ').map((path) => path.split('.')[0]));
      return new User(Object.fromEntries(Object.entries(fields).filter(([name]) => selected.has(name))));
    },
  });
}

function filedInTheLastDay({ corrections = 0, keys = 0, values = 0 }) {
  WineCorrectionProposal.countDocuments.mockResolvedValue(corrections);
  RegistryDataKey.countDocuments.mockResolvedValue(keys);
  RegistryDataValue.countDocuments.mockResolvedValue(values);
}

const nothingCounted = () => COUNTED.every((Model) => Model.countDocuments.mock.calls.length === 0);

beforeEach(() => {
  jest.restoreAllMocks();
  COUNTED.forEach((Model) => Model.countDocuments.mockReset());
  filedInTheLastDay({});
});

describe('the daily budget of a member', () => {
  test('each tier\'s daily number, rising with the tier', () => {
    expect(TIER_DAILY).toEqual({ newcomer: 60, contributor: 100, enthusiast: 200, connoisseur: 400, ambassador: 600 });
  });

  test('a member who has filed their tier\'s number is refused, whatever the kinds', async () => {
    account({ roles: ['user'], contribution: { tier: 'connoisseur' } });
    filedInTheLastDay({ corrections: TIER_DAILY.connoisseur - 5, keys: 2, values: 3 });

    const gate = await checkContributionGate(USER_ID);

    expect(gate).toMatchObject({ ok: false, code: 'limit' });
    expect(gate.message).toContain(`(${TIER_DAILY.connoisseur})`);
  });

  test('a member below their tier\'s number may file', async () => {
    account({ roles: ['user'], contribution: { tier: 'connoisseur' } });
    filedInTheLastDay({ corrections: TIER_DAILY.connoisseur - 5, keys: 2, values: 2 });

    expect((await checkContributionGate(USER_ID)).ok).toBe(true);
  });

  test('an account without a tier has the newcomer number', async () => {
    account({ roles: ['user'] });
    filedInTheLastDay({ values: TIER_DAILY.newcomer });

    expect(await checkContributionGate(USER_ID)).toMatchObject({ ok: false, code: 'limit' });
  });

  test('a moderator is limited like any member', async () => {
    account({ roles: ['user', 'moderator'], contribution: { tier: 'connoisseur' } });
    filedInTheLastDay({ corrections: TIER_DAILY.connoisseur });

    expect(await checkContributionGate(USER_ID)).toMatchObject({ ok: false, code: 'limit' });
  });

  test('budget: false applies the ban only and counts nothing', async () => {
    account({ roles: ['user'], contribution: { tier: 'newcomer' } });
    filedInTheLastDay({ corrections: 50 });

    expect((await checkContributionGate(USER_ID, { budget: false })).ok).toBe(true);
    expect(nothingCounted()).toBe(true);
  });
});

describe('a curator account', () => {
  test.each(['somm', 'admin'])('an account with the %s role has no daily number', async (role) => {
    account({ roles: ['user', role], contribution: { tier: 'newcomer' } });
    filedInTheLastDay({ corrections: 300, keys: 5, values: 200 });

    const gate = await checkContributionGate(USER_ID);

    expect(gate.ok).toBe(true);
    expect(gate.user.roles).toContain(role);
    expect(nothingCounted()).toBe(true);
  });

  test('a banned curator is still refused', async () => {
    account({ roles: ['somm'], discussionBan: { active: true } });

    expect(await checkContributionGate(USER_ID)).toMatchObject({ ok: false, code: 'banned' });
  });
});

test('an unknown account answers not_found', async () => {
  account(null);

  expect(await checkContributionGate(USER_ID)).toMatchObject({ ok: false, code: 'not_found' });
});
