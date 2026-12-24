const { stripHtml } = require('./sanitize');

/**
 * What a person typed into a tasting, as it is kept: plain text. Every text of
 * the tasting services goes through here (names, places, notes, the lines of a
 * grid, guesses in words, a bottle somebody typed in, a write-up, the words of a
 * report on one), but for a flavour word, which has rules of its own
 * (utils/flavourText).
 *
 * Glasses go by letters, so people write "A<B". utils/sanitize stripHtml takes
 * that for a tag, as a browser would, and drops what follows it, which here is
 * the rest of somebody's text, without a word. So a '<' that opens no tag gets
 * the space on either side that a written comparison has, and nothing is lost.
 * What looks like a tag is left to stripHtml.
 */

// As much raw text as stripHtml reads; it drops the rest without a word too.
const RAW_MAX = 10000;

// Is this, between a '<' and its '>', a tag somebody pasted: its name in small letters, and at most attributes with a value?
const isTag = (inside) => /^\/?[a-z][a-z0-9-]*\s*\/?$/.test(inside) || (/^[a-z]/.test(inside) && /\s[a-z][a-z-]*=\S/.test(inside));

const spaceComparisons = (text) => text.replace(/<([^<>]*)(>?)/g, (all, inside, end, at) => {
  if (!/^[a-z/!?]/i.test(inside) || (end && isTag(inside))) return all;
  return `${at > 0 && /\S/.test(text[at - 1]) ? ' ' : ''}< ${inside}${end}`;
});

/**
 * The plain text of `raw`, a string: without markup, with its line breaks, and
 * never more than one empty line in a row. A tab is a space. Other control
 * characters go, and with them the marks that turn the direction of writing
 * around, which can make a line read as another one: all of them before the
 * markup, or a '<' and a name they stood between would become a tag.
 * → the text, or null where it is longer than `max`
 */
function plainText(raw, max = RAW_MAX) {
  if (raw.length > RAW_MAX) return null;
  const typed = spaceComparisons(raw
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/(?!\n)\p{Cc}/gu, '')
    .replace(/[\u202A-\u202E\u2066-\u2069]/g, ''));
  if (typed.length > RAW_MAX) return null;
  const text = stripHtml(typed).replace(/\n{3,}/g, '\n\n').trim();
  return text.length > max ? null : text;
}

module.exports = { plainText };
