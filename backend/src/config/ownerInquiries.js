/**
 * Owner-inquiry timing in one place. The model's `expiresAt` default, the
 * note the expiry sweep writes and the note the MCP tool ask_bottle_owner
 * returns all read it, so the three cannot name different numbers.
 */

// How long the owners have to answer a curator's question. Half a year: the
// answer is on a label, and the bottle may lie untouched for months before its
// owner next has it in hand.
const ANSWER_WINDOW_DAYS = 180;
const ANSWER_WINDOW_MS = ANSWER_WINDOW_DAYS * 24 * 60 * 60 * 1000;

module.exports = { ANSWER_WINDOW_DAYS, ANSWER_WINDOW_MS };
