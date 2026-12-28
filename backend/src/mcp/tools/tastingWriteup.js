// The write-up of a closed tasting: its host's text about the evening, and the
// page it is published on. The same service as REST PUT /api/tastings/:id/writeup
// (services/tastingWriteupOps); the text and the page are read with get_tasting.
//
// A tool of its own, and not a step of update_tasting: it puts words before the
// public, so it asks for the user's yes to these words. What is sent with
// publish:true is what goes public, never a text that was saved in between, and a
// text that would land on a page the caller has not heard of is refused. So is one
// that would replace a text they have not read, which is kept nowhere: edited_at
// says which one they read, and without it they know of none.
//
// Not undoable through undo_last. A page is taken down with publish:false, and
// that ends its link for good, also for everybody it was sent to: it needs the
// user's yes too, and one that comes without it is refused where there is a page. A
// text is changed back with another call. A moderator takes down somebody else's
// page on the web alone.
//
// Behind the `tastings` flag, like the tasting tools.
const { z } = require('zod');
const { registerTool } = require('../registry');
const { fail, objectId } = require('../toolUtil');
const { trailed, writtenUpInWords } = require('../tastingTrail');
const { codeFor, failFrom, op, sendTasting } = require('./tastings');
const { setWriteup } = require('../../services/tastingWriteupOps');
const { LIMITS } = require('../../config/tastings');

// Did the refusal come because the text would have been public at once?
const wouldBePublic = (args, { error, why }) => error.code === 'tasting_changed' && !why && args.text !== undefined && args.confirm !== true;

registerTool({
  name: 'publish_tasting_writeup',
  title: 'Write up a tasting, and publish it',
  description:
    'Host only, for a CLOSED tasting: the host\'s own text about the evening, and the page it is published on. text saves the text (plain text with line '
    + 'breaks, no markup; null clears it) and by itself publishes nothing. The text it replaces is not kept, so read that one first (get_tasting → writeup) and send its edited_at. publish:true makes a page anyone who has its link can read: the tasting\'s name (one started from a tasting group without a name of its own is called after the group: tell the user) and day, the wines with the '
    + 'group\'s result (one from a faulty bottle last, said to be so and without a figure), and the text: it adds no taster\'s name, score or note. It needs the text sent along, exactly as the user read it (null for a page without one), and '
    + 'confirm:true after the user has read the text and writeup.page (get_tasting: the page as it will be public) and said yes. Write what the USER asked for; name no other '
    + 'person in the text unless the user says that person agreed. Give writeup.url to the user to pass on and post it nowhere yourself. While the page is published a '
    + 'saved text shows on it at once, so that needs confirm:true too. publish:false takes the page down at once, keeps the text and needs confirm:true: publishing again makes a new link, and the one already handed out stays '
    + 'dead for good. A page a moderator took down (taken_down) is published again only with another text. applied in the answer names what changed, and is empty where it was so already.',
  scope: 'write',
  feature: 'tastings',
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    tasting_id: objectId.describe('From list_tastings, one the user hosts with status closed (get_tasting → allowed has writeup)'),
    text: z.string().max(LIMITS.writeup).nullable().optional().describe('The whole text: it replaces what is there'),
    edited_at: z.string().max(40).nullable().optional().describe('writeup.edited_at of the text this one replaces, from get_tasting or this tool\'s last answer: another text than that is not replaced. Leave it out while there is no text yet, or with the very text that is saved'),
    publish: z.boolean().optional().describe('true needs text and confirm:true; false takes the page down and needs confirm:true'),
    confirm: z.boolean().optional().describe('Needed for publish:true, and for a new text while the page is published: true only after the user said yes to exactly these words being public. And for publish:false while it is published: true only after they said yes to its link never working again'),
  },
  handler: trailed('publish_tasting_writeup', writtenUpInWords, async (args, ctx, done) => {
    if (args.text === undefined && args.publish === undefined) return fail('invalid_input', 'Pass text, publish, or both.');
    if (args.publish === true && args.confirm !== true) {
      return fail('invalid_input', 'publish:true puts the text and the result where anyone who has the link can read them, and needs confirm:true: show the user the text and writeup.page '
        + '(get_tasting) first, then send the call again with it. Nothing of this call was applied.');
    }
    if (args.publish === true && args.text === undefined) {
      return fail('invalid_input', 'Send text along with publish:true, exactly as the user read it, or null for a page without one: what is sent is what goes public. Nothing of this call was applied.');
    }
    const shown = { ...(args.confirm === true ? {} : { published: false }), ...(args.text === undefined ? {} : { editedAt: args.edited_at ?? null }) };
    const res = await setWriteup(op(ctx), args.tasting_id, { text: args.text, published: args.publish, ...(Object.keys(shown).length ? { shown } : {}) });
    if (res.error && res.why === 'text') {
      return fail(codeFor(res.error), 'There is another text than the one you read, and this one would replace it for good: read writeup.text (get_tasting), show the user what would go, '
        + 'then send the call again with its writeup.edited_at as edited_at. Nothing was saved.');
    }
    if (res.error && res.why === 'published') {
      return fail('invalid_input', 'Taking the page down ends its link for good: whoever was sent it finds nothing there, and it will never work again, also when the write-up is published anew. That needs confirm:true: '
        + 'ask the user first, then send the call again with it. Nothing was changed.');
    }
    if (res.error && wouldBePublic(args, res)) {
      return fail('invalid_input', 'The write-up is published, so this text would be public at once, and that needs confirm:true: read the user the new text first, then send the call again with it. Nothing was saved.');
    }
    if (res.error) return failFrom(res.error);
    const { changed } = res;
    if (changed.includes('text')) done.text = true;
    if (changed.includes('published')) done.page = args.publish ? 'published' : 'taken down';
    return sendTasting(ctx, (v) => `"${v.name}" — the write-up is ${v.writeup.published ? 'published: give the user its url' : 'a draft only the user sees'}`, res, { applied: changed });
  }),
});
