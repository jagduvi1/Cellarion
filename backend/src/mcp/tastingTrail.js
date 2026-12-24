// The activity trail of the tasting tools (mcp/tools/tastings, tastingGroups, tastingWriteup):
// one row in the member's ledger (mcp/actionLedger) for each call that changed
// something, in the words they read under "Recent AI activity".
//
// A row says what changed, and in which tasting or group. A call that found
// everything as it was asked for (an invitation accepted before, a score sent a
// second time) leaves none: the services say so in what they return. A row names
// nobody and holds no score, rank, note, guess, flavour or amount of money, none
// of what a grid says, and nothing of a write-up or its link: those are deleted
// with a taster's seat, or are the host's to clear, and the trail is not. The one
// free text in it is what the host called the tasting, or the organiser the
// group. None of it is undo-eligible.
const { logAction } = require('./actionLedger');

// What a row is about: how its line begins, and under which name the id is kept in the row and sent by the caller.
const TASTING = { noun: 'Tasting', kept: 'tastingId', sent: 'tasting_id' };
const TASTING_GROUP = { noun: 'Tasting group', kept: 'groupId', sent: 'group_id' };

/** What the caller was told the tasting is called: null in a refusal, and in an answer that does not say. */
const nameIn = (sent) => (sent.isError ? null : JSON.parse(sent.content[0].text).data?.name || null);

/**
 * A tool's handler with its row in the trail. `run(args, ctx, done)` notes in
 * `done` what it changed as it changes it, so what was applied before a later
 * step was refused, or failed, is written down too; a tool that can find its
 * tasting by something else than a tasting_id notes its id there, and that one
 * is the row's whatever tasting_id was sent along. `words(done, args)` says it in
 * short parts; with none of them nothing changed, and there is no row. `about`
 * is what the tool works on: a tasting, or a group, named by its group_id.
 *
 * The row holds the tasting's id and those words, whatever the caller was
 * answered: an answer has names, places and prices in it. It also completes the
 * claim on an idempotency_key (create_tasting), and the retry's answer is made
 * from the tasting the id names.
 */
function trailed(tool, words, run, about = TASTING) {
  return async (args, ctx) => {
    const done = {};
    let name = null;
    try {
      const sent = await run(args, ctx, done);
      name = nameIn(sent);
      return sent;
    } finally {
      const parts = words(done, args);
      if (parts.length) {
        const id = String(done[about.sent] || args[about.sent]);
        await logAction(ctx, {
          tool, action: 'tasting', detail: { [about.kept]: id, did: parts },
          idempotencyKey: args.idempotency_key || null,
          result: { summary: `${about.noun}${name ? ` "${name}"` : ''}: ${parts.join(', ')}`, data: { [about.sent]: id } },
        });
      }
    }
  };
}

/** create_tasting. One started from a group invites its members in the same step. */
const createdInWords = (done) => (done.tasting_id ? ['created', done.invited && `${done.invited} member(s) of its group invited`].filter(Boolean) : []);

/** What a step that found everything as it was asked for notes in `done`: an answer says it, the trail does not. */
const UNCHANGED = 'unchanged';

const LINK = { open: 'join link opened', closed: 'join link closed', reset: 'join link replaced' };
const HELPER = { set: 'helper set', cleared: 'helper cleared' };
// What setCost names as changed (services/tastingCost.planCost): never how much, nor whose.
const COST = { total: 'the total', currency: 'the currency', split: 'who shares it', paid: 'who has paid', gone: 'shares of people who left' };
const IN_GROUP = { set: 'put in a group', cleared: 'taken out of its group' };

/** update_tasting, from the steps it applied. */
const changedInWords = (done) => [
  done.settings && done.settings.length && `settings changed (${done.settings.join(', ')})`,
  done.wines_removed && `${done.wines_removed} wine(s) taken out${done.tasting_revealed ? ', which revealed the tasting' : ''}`,
  done.wines_added && done.wines_added.added && `${done.wines_added.added} wine(s) added`,
  done.answers_set && `answers set for ${done.answers_set} wine(s)`,
  done.answers_cleared && `answers cleared for ${done.answers_cleared} wine(s)`,
  done.order === 'set' && 'order of the wines set',
  done.invited && done.invited.invited && `${done.invited.invited} member(s) invited`,
  done.paper_tasters_added && `${done.paper_tasters_added} taster(s) on paper added`,
  done.tasters_removed && `${done.tasters_removed} taster(s) removed`,
  done.tasters_seated && `${done.tasters_seated} seat(s) given from the waiting list`,
  HELPER[done.helper],
  LINK[done.join_link],
  done.cost && done.cost.length && `cost of the evening changed (${done.cost.map((what) => COST[what]).join(', ')})`,
  IN_GROUP[done.group],
  done.faulty?.marked?.length && `wine ${done.faulty.marked.join(' and ')} marked as faulty`,
  done.faulty?.cleared?.length && `wine ${done.faulty.cleared.join(' and ')} no longer marked as faulty`,
  done.started && 'started',
  done.closed && 'closed',
  done.deleted && 'deleted',
].filter(Boolean);

/** bring_wine, from the steps it applied. */
const broughtInWords = (done) => [
  done.removed && `${done.removed} of your bottles taken out`,
  done.added && `${done.added} of your bottles added`,
  done.answers_set && `answers set for ${done.answers_set} of your bottles`,
  done.answers_cleared && `answers cleared for ${done.answers_cleared} of your bottles`,
].filter(Boolean);

/** Where one wine's answer is counted in `done`: by what the save did to it (tastingOps.storeWineAnswer). */
const answerCount = ({ saved, cleared }) => (saved.length ? 'answers_set' : cleared.length ? 'answers_cleared' : 'answers_unchanged');

const forWhom = (args) => (args.for_taster_id ? ' for a taster on paper' : '');

/**
 * score_wine: which fields of which glass, never what is in them. A scale is the
 * taster's for the glasses that follow, and no part of this one.
 */
const enteredInWords = ({ saved = [], cleared = [] }, args) => {
  const kept = saved.filter((field) => field !== 'scale');
  const parts = [kept.length && `${kept.join(' and ')} saved`, cleared.length && `${cleared.join(' and ')} cleared`].filter(Boolean);
  return [
    parts.length && `wine ${args.letter.toUpperCase()}, ${parts.join(', ')}${forWhom(args)}`,
    kept.length < saved.length && `scale chosen for ${args.for_taster_id ? 'the scores of a taster on paper' : 'your scores'}`,
  ].filter(Boolean);
};

/** rank_wines: which flight, never the order. */
const rankedInWords = (done, args) => (done.ranked ? [`ranking of flight ${args.flight} ${done.ranked}${forWhom(args)}`] : []);

/** save_tasting_notes: the answers that were given now, not the ones given before. */
const answeredInWords = (done) => [
  done.notes === true && (done.journal_entries ? 'your notes saved to your journal' : 'the question about your notes answered, with nothing to save'),
  done.notes === false && 'your notes not saved, as you answered',
  done.rated && `${done.rated} of your bottles rated`,
  done.drunk && `${done.drunk} of your bottles marked as drunk`,
  done.gone && `${done.gone} of your bottles not marked as drunk, already gone from your cellar`,
  done.kept && `${done.kept} of your bottles not marked as drunk, as you answered`,
].filter(Boolean);

/** publish_tasting_writeup: that the text changed, and whether its page came or went. */
const writtenUpInWords = (done) => [done.text && 'write-up saved', done.page && `write-up ${done.page}`].filter(Boolean);

/** save_tasting_group, from the steps it applied. */
const groupChangedInWords = (done) => [
  done.created && 'created',
  done.name === 'set' && 'renamed',
  done.invited && done.invited.invited && `${done.invited.invited} member(s) invited`,
  done.members_removed && `${done.members_removed} member(s) removed`,
  done.tastings_removed && `${done.tastings_removed} tasting(s) taken out`,
  done.organiser === 'set' && 'handed to another member',
  done.deleted && 'deleted',
].filter(Boolean);

module.exports = {
  trailed, TASTING_GROUP, UNCHANGED, answerCount,
  createdInWords, changedInWords, broughtInWords, enteredInWords, rankedInWords, answeredInWords, writtenUpInWords, groupChangedInWords,
};
