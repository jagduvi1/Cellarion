// Tasting groups: members who taste together again and again. The same services
// as REST /api/tasting-groups (services/tastingGroupOps, tastingGroupView), so
// an assistant sees of a group's evenings what the group's page says: which wine
// won a closed one, and nothing of the wines of one that is not closed.
//
// The next evening of a group is create_tasting with its group_id, a seat in one
// respond_to_tasting with action join (mcp/tools/tastings).
//
// Not undoable through undo_last. A member who was removed, or has left, comes
// back by a new invitation and their own yes; only a tasting's host can put it
// back in the group; the former organiser cannot take the group back, and a
// deleted one is gone. Each of those asks for confirm:true. A name is changed
// back with another call, and a no to an invitation with a yes. What each call
// changed is written in the member's activity trail (mcp/tastingTrail).
//
// Behind the `tastings` flag, like the tasting tools.
const { z } = require('zod');
const { registerTool } = require('../registry');
const { ok, fail, objectId, writtenByOthers } = require('../toolUtil');
const { trailed, TASTING_GROUP, UNCHANGED, groupChangedInWords } = require('../tastingTrail');
const { codeFor, failFrom, failedAfter, listed, op } = require('./tastings');
const { wineLine } = require('../../services/tastingShared');
const { getGroupView, viewOfGroup, listGroups } = require('../../services/tastingGroupView');
const {
  createGroup, renameGroup, deleteGroup, inviteToGroup, respondToGroupInvitation, removeGroupMember, leaveGroup, handOverGroup,
  removeTastingFromGroup,
} = require('../../services/tastingGroupOps');
const { memberIdsByUsername } = require('../../services/tastingPeopleOps');
const { LIMITS, GROUP, GROUP_INVITE_RETENTION_DAYS } = require('../../config/tastings');

const FEATURE = 'tastings';

// What a group is called, what its evenings are, the wines' names, and the names
// its members go by: other people's words, the organiser's own ones aside.
const OTHERS_IN_GROUP = writtenByOthers(
  'name', 'next_name', 'organiser', 'members.name', 'can_be_invited.name', 'history.name', 'history.host', 'history.winners.wine',
  'best_wines.wine', 'best_wines.tasting', 'guess_record.name',
);

// A wine with what the group made of it: an average score on the scale of its evening, or an average rank, which has none.
const wineOut = (row) => ({
  wine: wineLine(row.wine), vintage: row.wine.vintage || null,
  ...(row.scale ? { average: row.average, scale: row.scale } : { average_rank: row.average }), ...(row.flight ? { flight: row.flight } : {}),
});

/** The group as the caller may see it (services/tastingGroupView), in the tools' own names. */
function groupOut(view) {
  const about = {
    group_id: view.id,
    name: view.name,
    organiser: view.owner.name,
    me: { member_id: view.me.memberId, state: view.me.state },
    // What the caller may do now.
    allowed: Object.entries(view.can).filter(([, yes]) => yes).map(([name]) => name),
    counts: view.counts,
  };
  if (view.me.state !== 'joined') return about;
  return {
    ...about,
    next_name: view.nextName,
    members: view.members.map((row) => ({
      member_id: row.id, name: row.name, state: row.state, organiser: row.owner, me: row.me,
      ...(row.state === 'joined' ? { tastings: row.tastings, hosted: row.hosted } : {}),
    })),
    ...(view.candidates ? { can_be_invited: view.candidates.map((one) => ({ user_id: one.userId, name: one.name })) } : {}),
    history: view.history.rows.map((row) => ({
      tasting_id: row.id, name: row.name, date: row.date, status: row.status, mode: row.mode, method: row.method, host: row.host ? row.host.name : null,
      wines: row.wines, tasters: row.tasters, my_state: row.mine, can_join: row.canJoin, ...(row.offer ? { offer: row.offer } : {}), winners: row.winners.map(wineOut),
    })),
    best_wines: view.best.map((row) => ({ ...wineOut(row), scores_counted: row.scores, tasting: row.tasting.name, date: row.tasting.date })),
    guess_record: view.guessers.map((row) => ({ member_id: row.memberId, name: row.name, me: row.me, points: row.points, of: row.of, tastings: row.tastings })),
  };
}

const send = (summary, view, extra = {}) => ok(summary(view), { ...groupOut(view), ...extra }, {
  ...(view.history ? { page: { page: view.history.page, pages: view.history.pages } } : {}), ...OTHERS_IN_GROUP,
});
const sendGroup = async (ctx, summary, group, extra) => send(summary, await viewOfGroup(group, ctx.user.id), extra);

registerTool({
  name: 'list_tasting_groups',
  title: 'List tasting groups',
  description:
    'The tasting groups the user is in, and the ones they are invited to and have not answered (state invited, first): members who taste together again and again. '
    + 'Each with who organises it (organiser), how many members have joined, how many tastings it has had and the day of the newest (last_tasting, not told of an '
    + `invitation). At most ${GROUP.listed}, the most recently changed.`,
  scope: 'read',
  feature: FEATURE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {},
  handler: async (args, ctx) => {
    const { groups, truncated } = await listGroups(ctx.user.id);
    return ok(`${groups.length} tasting group(s)${truncated ? ' — the most recently changed; others are not listed' : ''}`, groups.map((group) => ({
      group_id: group.id, name: group.name, organiser: group.owner.name, state: group.state, members: group.members, tastings: group.tastings, last_tasting: group.last,
    })), writtenByOthers('name', 'organiser'));
  },
});

registerTool({
  name: 'get_tasting_group',
  title: 'Show a tasting group',
  description:
    'One tasting group as the user may see it. For a member who has joined: the members with how many of the group\'s closed tastings each took part in and hosted, '
    + 'and history, the group\'s tastings, newest first and a page at a time (page), with day, status, mode, host (null where the host is no '
    + 'longer in the group) and, for a closed one, its winners: the wines in first place, more than one where a place is shared (at most ' + GROUP.winners + ') or where the wines were ranked in several '
    + 'flights (flight: as many of each). average is the group\'s average on that tasting\'s scale; where the wines were ranked it is average_rank, lower is better, and it cannot be compared with a '
    + 'score; null where one taster alone judged the wine. A tasting that is not closed says nothing of its wines here: that is the tasting working. '
    + 'my_state says whether the user has a seat in a tasting (joined), waits for one (waiting) or has an invitation they can still accept (get_tasting opens only those), can_join whether they may come in now '
    + `(respond_to_tasting action join): while the tasting is planned or running, unless its host took them out or is not in the group any more, or it is full. offer says what that gets them: seat, or waiting (a place on the waiting list). `
    + `How anybody else stands is not told here. best_wines: the wines the group scored highest in its ${GROUP.statTastings} newest closed tastings, each on its own scale and scored by at least ${GROUP.bestMinScores}; `
    + 'wines that were ranked are not in it, and one from a faulty bottle is neither a winner nor among them. guess_record: each member\'s points in the guessing out of what they could earn (of), in the tastings they entered anything in, the best share first; one they held the key of while others tasted, and a bottle they brought, do not count. '
    + 'next_name is what the next tasting is called unless its host says otherwise. '
    + 'The organiser also gets who is invited and who said no (state), and can_be_invited: members the organiser sat at a tasting of the group with in the last ' + GROUP_INVITE_RETENTION_DAYS + ' days, who are not in it and have not left it. '
    + 'A user who has not accepted gets the name, the organiser and two counts. Nobody\'s own scores or notes are here, nor where a tasting was held.',
  scope: 'read',
  feature: FEATURE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    group_id: objectId.describe('From list_tasting_groups'),
    page: z.number().int().min(1).optional().describe(`Which page of the history, ${GROUP.historyPage} tastings each; 1 when left out`),
  },
  handler: async (args, ctx) => {
    const res = await getGroupView(ctx.user.id, args.group_id, { page: args.page });
    if (res.error) return failFrom(res.error);
    return send((view) => `"${view.name}" — ${view.counts.members} member(s), ${view.counts.tastings} tasting(s)`, res.view);
  },
});

registerTool({
  name: 'save_tasting_group',
  title: 'Make or change a tasting group',
  description:
    'Without group_id: makes a tasting group the user organises, from name alone, or with from_tasting_id of the people of a tasting they host. That one becomes '
    + 'its first entry, every member who has joined it is invited, guests and tasters on paper are not included, and it is called what the tasting is unless name says otherwise. '
    + 'With group_id, for its organiser only, any combination, applied in this order: name; invitations; remove members; take tastings out; hand it over; delete. A '
    + 'step that fails stops the call, and its message lists what was applied before it. Invitations also go with a new group. Whoever is invited gets a notification (one a day, however often they are asked) and is in '
    + `the group once they accept; invitations count in the user's ${LIMITS.invitesPerDay} a day, together with those to tastings (the ones past that come back skipped as invites_spent). One who `
    + `said no is not asked again by that group for ${GROUP_INVITE_RETENTION_DAYS} days and can still accept until then. A group has at most ${LIMITS.groupMembers} members, invited ones and those who said no included, and a member who organises `
    + `${LIMITS.groupsPerOwner} makes no other and is handed none. Members see each other's names, the group's tastings with their winning wines, how many each took part in and each one's points in the `
    + 'guessing game, and any of them can start the next tasting: say so before you invite anyone. '
    + 'remove_member_ids, remove_tasting_ids, make_organiser_member_id and delete cannot be undone by the user and need confirm:true, sent only after the user said yes '
    + 'to exactly that; without it nothing of the call is applied. None of them changes a tasting, its people or its results.',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    group_id: objectId.optional().describe('From list_tasting_groups; leave it out to make a new group'),
    name: z.string().min(1).max(LIMITS.groupName).optional(),
    from_tasting_id: objectId.optional().describe('For a new group: a tasting the user hosts that is in no group yet (get_tasting → allowed has makeGroup)'),
    invite_usernames: z.array(z.string().min(1).max(60)).max(LIMITS.groupMembers).optional().describe('Cellarion usernames'),
    invite_user_ids: z.array(objectId).max(LIMITS.groupMembers).optional().describe('user_id values from get_tasting_group → can_be_invited. One who left the group is not among them: invite them by username, if the user asks for them'),
    remove_member_ids: z.array(objectId).max(LIMITS.groupMembers).optional().describe('member_id values from get_tasting_group → members, joined or invited (that takes the invitation back). Not the organiser, and not one who said no: that row goes by itself. Needs confirm:true'),
    remove_tasting_ids: z.array(objectId).max(60).optional().describe('tasting_id values from get_tasting_group → history: they stay as they are and leave the group; only their host can put them back. Needs confirm:true'),
    make_organiser_member_id: objectId.optional().describe('The member (joined) who organises the group from now on; the user stays a member. Needs confirm:true'),
    delete: z.boolean().optional().describe('Deletes the group for every member; its tastings stay. Needs confirm:true'),
    confirm: z.boolean().optional().describe('Needed for remove_member_ids, remove_tasting_ids, make_organiser_member_id and delete: true only after the user said yes to exactly that'),
  },
  handler: trailed('save_tasting_group', groupChangedInWords, async (args, ctx, done) => {
    const failAfter = (error) => failedAfter(done, codeFor(error), error.message);
    const [removing, takingOut] = [args.remove_member_ids || [], args.remove_tasting_ids || []];
    const final = [
      ['remove_member_ids', removing.length], ['remove_tasting_ids', takingOut.length], ['make_organiser_member_id', args.make_organiser_member_id], ['delete', args.delete],
    ].filter(([, asked]) => asked).map(([name]) => name);
    if (!args.group_id && final.length) return fail('invalid_input', `${listed(final)} ${final.length > 1 ? 'need' : 'needs'} the group_id of the group. Nothing was applied.`);
    if (args.group_id && args.from_tasting_id) return fail('invalid_input', 'from_tasting_id makes a new group; to put a tasting in this one use update_tasting → group_id. Nothing was applied.');
    if (final.length && args.confirm !== true) {
      return fail('invalid_input', `${listed(final)} cannot be undone and ${final.length > 1 ? 'need' : 'needs'} confirm:true: ask the user first, then send the call again with it. Nothing of this call was applied.`);
    }

    let id = args.group_id;
    let last = null;
    const step = (name, result, note) => {
      if (result.error) return failAfter(result.error);
      last = result.group;
      done[name] = note(result);
      return null;
    };
    const invitedOut = (result, names = {}, unknown = []) => ({
      invited: result.invited,
      ...(result.skipped.length ? { skipped: result.skipped.map(({ id: userId, reason }) => ({ ...(names[userId] ? { username: names[userId] } : { user_id: userId }), reason })) } : {}),
      ...(unknown.length ? { unknown_usernames: unknown } : {}),
    });

    if (!id) {
      if (args.name === undefined && !args.from_tasting_id) return fail('invalid_input', 'Pass name or from_tasting_id to make a group, or the group_id of one to change.');
      const made = await createGroup(op(ctx), { name: args.name, fromTasting: args.from_tasting_id });
      if (made.error) return failFrom(made.error);
      id = String(made.group._id);
      done.group_id = id;
      last = made.group;
      done.created = true;
      if (args.from_tasting_id) done.invited = invitedOut(made);
    } else if (args.name !== undefined) {
      const failed = step('name', await renameGroup(op(ctx), id, { name: args.name }), (r) => (r.already ? UNCHANGED : 'set'));
      if (failed) return failed;
    }
    if (args.invite_usernames?.length || args.invite_user_ids?.length) {
      const { ids, unknown, usernames } = await memberIdsByUsername(args.invite_usernames || []);
      const wanted = [...new Set([...ids, ...(args.invite_user_ids || []).map((userId) => userId.toLowerCase())])];
      const before = done.invited ? done.invited.invited : 0;
      if (wanted.length) {
        const failed = step('invited', await inviteToGroup(op(ctx), id, wanted, { byUsername: ids }), (r) => invitedOut({ ...r, invited: before + r.invited }, usernames, unknown));
        if (failed) return failed;
      } else {
        done.invited = { invited: before, unknown_usernames: unknown };
      }
    }
    for (const memberId of removing) {
      const failed = step('members_removed', await removeGroupMember(op(ctx), id, memberId), () => (done.members_removed || 0) + 1);
      if (failed) return failed;
    }
    for (const tastingId of takingOut) {
      const failed = step('tastings_removed', await removeTastingFromGroup(op(ctx), id, tastingId), () => (done.tastings_removed || 0) + 1);
      if (failed) return failed;
    }
    if (args.make_organiser_member_id) {
      const failed = step('organiser', await handOverGroup(op(ctx), id, args.make_organiser_member_id), (r) => (r.already ? UNCHANGED : 'set'));
      if (failed) return failed;
    }
    if (args.delete) {
      const res = await deleteGroup(op(ctx), id);
      if (res.error) return failAfter(res.error);
      done.deleted = true;
      return ok('Tasting group deleted', { ...done, group_id: id });
    }
    if (!Object.keys(done).length) {
      return fail('invalid_input', 'Nothing to change: pass a name, whom to invite, members or tastings to take out, a new organiser, or delete.');
    }
    const { group_id: _id, ...applied } = done;
    const summary = (view) => `${done.created ? 'Made ' : ''}"${view.name}" — ${view.counts.members} member(s)`;
    if (last) return sendGroup(ctx, summary, last, { applied });
    // Only usernames nobody has: no step answered with the group.
    const res = await getGroupView(ctx.user.id, id);
    return res.error ? failAfter(res.error) : send(summary, res.view, { applied });
  }, TASTING_GROUP),
});

registerTool({
  name: 'respond_to_tasting_group',
  title: 'Answer a tasting group invitation, or leave',
  description:
    'The user\'s own place in a tasting group: accept or decline an invitation, or leave. An invitation is the user\'s to accept, so before you send accept read them '
    + 'what it means: the members see each other\'s names and the group\'s tastings with their winning wines, how many of them each member took part in and each '
    + 'member\'s points in the guessing game, and every member is invited to its tastings. decline can be changed to accept for as long as the invitation is kept '
    + `(${GROUP_INVITE_RETENTION_DAYS} days). leave takes the user out of the group and its history, changes no tasting they were in, and needs confirm:true after the user said yes to exactly that: only a new `
    + 'invitation brings them back. The organiser cannot leave: they hand the group over or delete it first (save_tasting_group).',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    group_id: objectId.describe('From list_tasting_groups'),
    action: z.enum(['accept', 'decline', 'leave']),
    confirm: z.boolean().optional().describe('Needed for leave: true only after the user said yes to exactly that'),
  },
  handler: trailed('respond_to_tasting_group', (done) => (done.answered ? [done.answered] : []), async (args, ctx, done) => {
    if (args.action === 'leave') {
      if (args.confirm !== true) return fail('invalid_input', 'leave cannot be undone from here and needs confirm:true: ask the user first, then send the call again with it. Nothing was changed.');
      const res = await leaveGroup(op(ctx), args.group_id);
      if (res.error) return failFrom(res.error);
      done.answered = 'left';
      return ok('Left the tasting group', { group_id: args.group_id, left: true });
    }
    const res = await respondToGroupInvitation(op(ctx), args.group_id, args.action === 'accept');
    if (res.error) return failFrom(res.error);
    if (!res.already) done.answered = res.declined ? 'invitation declined' : 'invitation accepted';
    if (res.declined) return ok('Invitation declined', { group_id: args.group_id, declined: true });
    return sendGroup(ctx, (view) => (res.already ? `The user was in "${view.name}" already` : `In the group "${view.name}" now`), res.group);
  }, TASTING_GROUP),
});
