// The activity trail of the tasting tools (mcp/tools/tastings): one row in the
// member's ledger (mcp/actionLedger) for each call that changed something, in
// the words they read under "Recent AI activity".
//
// A row says what was done and in which tasting. It never holds a person's
// name, a score, a rank, a note or a guess: those are deleted with a taster's
// seat, and the trail is not. None of it is undo-eligible.
const { logAction } = require('./actionLedger');

/** What the caller was answered: { summary, data } of a result, or null where it is a refusal. */
const answerIn = (sent) => (sent.isError ? null : JSON.parse(sent.content[0].text));

/**
 * A tool's handler with its row in the trail. `run(args, ctx, done)` notes in
 * `done` what it changed as it changes it, so what was applied before a later
 * step was refused, or failed, is written down too. `words(done, args)` says it
 * in short parts; with none of them nothing changed, and there is no row.
 * With `keyed` the tool takes an idempotency_key, and a call that was given one
 * stores its whole answer for the retry: only for an answer that holds nothing
 * but what the caller sent.
 */
function trailed(tool, words, run, { keyed = false } = {}) {
  return async (args, ctx) => {
    const done = {};
    let answer = null;
    try {
      const sent = await run(args, ctx, done);
      answer = answerIn(sent);
      return sent;
    } finally {
      const parts = words(done, args);
      if (parts.length) {
        const data = (answer && answer.data) || {};
        const summary = `Tasting${data.name ? ` "${data.name}"` : ''}: ${parts.join(', ')}`;
        const key = (keyed && answer && args.idempotency_key) || null;
        await logAction(ctx, {
          tool, action: 'tasting', detail: { tastingId: String(args.tasting_id || data.tasting_id), did: parts },
          idempotencyKey: key, result: key ? { ...answer, summary } : { summary },
        });
      }
    }
  };
}

const LINK = { open: 'join link opened', closed: 'join link closed', reset: 'join link replaced' };

/** update_tasting, from the steps it applied. */
const changedInWords = (done) => [
  done.settings && `settings changed (${done.settings.join(', ')})`,
  done.wines_removed && `${done.wines_removed} wine(s) taken out`,
  done.wines_added && done.wines_added.added && `${done.wines_added.added} wine(s) added`,
  done.answers_set && `answers set for ${done.answers_set} wine(s)`,
  done.order && 'order of the wines set',
  done.invited && done.invited.invited && `${done.invited.invited} member(s) invited`,
  done.paper_tasters_added && `${done.paper_tasters_added} taster(s) on paper added`,
  done.tasters_removed && `${done.tasters_removed} taster(s) removed`,
  done.helper && `helper ${done.helper}`,
  done.join_link && LINK[done.join_link],
  done.started && 'started',
  done.closed && 'closed',
  done.deleted && 'deleted',
].filter(Boolean);

/** bring_wine, from the steps it applied. */
const broughtInWords = (done) => [
  done.removed && `${done.removed} of your bottles taken out`,
  done.added && `${done.added} of your bottles added`,
  done.answers_set && `answers set for ${done.answers_set} of your bottles`,
].filter(Boolean);

const forWhom = (args) => (args.for_taster_id ? ' for a taster on paper' : '');

/** score_wine: which fields of which glass, never what is in them. */
const enteredInWords = (done, args) => (done.fields ? [`wine ${args.letter.toUpperCase()}, ${done.fields.join(' and ')} saved${forWhom(args)}`] : []);

/** rank_wines: which flight, never the order. */
const rankedInWords = (done, args) => (done.ranked ? [`ranking of flight ${args.flight} ${done.ranked}${forWhom(args)}`] : []);

/** save_tasting_notes: the answers that were given now, not the ones given before. */
const answeredInWords = (done) => [
  done.notes === true && 'your notes saved to your journal',
  done.notes === false && 'your notes not saved, as you answered',
  done.rated && `${done.rated} of your bottles rated`,
  done.drunk && `${done.drunk} of your bottles marked as drunk`,
  done.kept && `${done.kept} of your bottles left as not drunk`,
].filter(Boolean);

module.exports = { trailed, changedInWords, broughtInWords, enteredInWords, rankedInWords, answeredInWords };
