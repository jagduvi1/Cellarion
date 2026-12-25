/**
 * Text in the characters of the PDF's built-in fonts (Windows-1252: Western
 * European letters and signs). PDFKit prints the low byte of any other
 * character, which is an unrelated sign: a star comes out as "&".
 */
const NOT_IN_FONTS = /[^ -~\u00a0-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/gu;

/** The letter without its accent, nothing for a mark or a control character, else "?". */
function standIn(ch) {
  const [base] = ch.normalize('NFD');
  if (/\p{L}/u.test(ch) && base.search(NOT_IN_FONTS) === -1) return base;
  return /[\p{M}\p{C}]/u.test(ch) ? '' : '?';
}

/**
 * `text` as the PDF can print it: a letter with an accent the fonts lack loses
 * the accent ("ő" → "o"), any other character they lack is a "?", which the
 * owner sees in the PDF preview. Caller: services/wineListPdf, for a list
 * owner's own data fields and the notes on their bottles.
 */
const pdfText = (text) => String(text).normalize('NFC').replace(NOT_IN_FONTS, standIn);

module.exports = { pdfText };
