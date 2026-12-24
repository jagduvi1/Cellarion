// What the server makes of a text that was typed in a tasting (backend
// utils/plainText): no control characters and no marks that turn a line around,
// one empty line at most, nothing before or after it, and a space on either side
// of a "<" that stood between two words. A text is therefore not always stored
// letter by letter as it stands in its field, and is the same text all the same:
// the field keeps what was typed, and a reveal does not say that it was lost.
// Markup that was typed is taken out there, so that one is another text.

/** A text in the shape two are compared in: what is left of it where the server would write either down the same way. */
export const asKeptText = (text) => (typeof text === 'string' ? text : '')
  .replace(/\r\n?/g, '\n')
  .replace(/\t/g, ' ')
  .replace(/(?!\n)\p{Cc}|[\u202A-\u202E\u2066-\u2069]/gu, '')
  .replace(/\s*<\s*/g, '<')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

/** Is what the server holds the text that was typed? */
export const isSameText = (typed, stored) => asKeptText(typed) === asKeptText(stored);
