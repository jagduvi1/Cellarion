// The middle dot between facts in a line of text: "Margaux · France". The
// no-break space before it keeps the dot with the word before, so a line
// that wraps ends with the dot and the next line never starts with one.
// Rows of short facts on cards use .dot-list (index.css) instead, which
// shows no dot at either end of a line.
export const DOT = ' · ';
