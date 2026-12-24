/**
 * What the real-MongoDB suites about tasting groups share, on top of
 * routes/tastings.mongo.fixtures: a group with members who said yes, an evening
 * of it, and members who exist only to fill a group or a table.
 */
const mongoose = require('mongoose');

/** `suite` is what tastingSuite returned; its models are read when a helper runs, after suite.start(). */
function groupHelpers(suite) {
  const { oid, api, groupApi, settle, HOST, ANNA, BEN } = suite;

  const stored = (id) => suite.models.TastingGroup.findById(id).lean();
  const rowOf = (group, user) => group.members.find((row) => String(row.user) === String(user));
  const memberId = async (id, user) => String(rowOf(await stored(id), user)._id);
  const page = async (id, as) => (await groupApi('GET', `/${id}`, as)).body.group;

  /** A group organised by HOST in which the others of `joined` have said yes and `invited` have not answered; returns its id. */
  const newGroup = async ({ name = 'Tuesday Club', joined = [ANNA, BEN], invited = [] } = {}) => {
    const made = await groupApi('POST', '', HOST, { name });
    if (made.status !== 201) throw new Error(`the group was not made: ${made.status} ${JSON.stringify(made.body)}`);
    const { id } = made.body.group;
    const others = [...joined, ...invited];
    if (others.length) await groupApi('POST', `/${id}/invitations`, HOST, { userIds: others.map(String) });
    for (const user of joined) await groupApi('POST', `/${id}/respond`, user, { accept: true });
    await settle();
    jest.clearAllMocks();
    return id;
  };
  /** A tasting of `host`'s in that group, made with these settings; returns its id. */
  const newEvening = async (group, host = HOST, body = {}) => {
    const res = await api('POST', '', host, { group, ...body });
    if (res.status !== 201) throw new Error(`the tasting was not made: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.tasting.id;
  };
  /** Members who exist only to fill a group or a table; returns their ids. */
  const crowd = async (count, fields = {}) => {
    const people = Array.from({ length: count }, () => oid());
    await mongoose.connection.collection('users').insertMany(people.map((_id) => ({ _id, username: `crowd${_id}`, displayName: `Crowd ${_id}`, email: `${_id}@example.invalid`, ...fields })));
    return people;
  };
  const rowsFor = (users, state = 'joined') => users.map((user) => ({ user, state, invitedAt: new Date(), joinedAt: state === 'joined' ? new Date() : null }));

  return { stored, rowOf, memberId, page, newGroup, newEvening, crowd, rowsFor };
}

module.exports = { groupHelpers };
