/**
 * Optimal-string-alignment distance (swapping two neighbours is one edit)
 * between `a` and `b` — or, with `prefix`, between `a` and the closest prefix
 * of `b`, which is how a word still being typed matches. Past `max` it says
 * more than `max` and not how much.
 *
 * `a` and `b` are strings, or arrays of characters where a letter outside the
 * basic plane has to count as one. A cell of the table further than `max` from
 * the diagonal is past `max`, so only the band around it is worked out, in
 * three rows that are used in turn: the work grows with one length and `max`,
 * and a caller still bounds its words. Callers: cellar search
 * (services/bottleSearch) and the label ranking (utils/labelRanking).
 */
function editDistance(a, b, max, prefix = false) {
  const n = a.length;
  const m = b.length;
  const past = max + 1;
  if (prefix ? m < n - max : Math.abs(n - m) > max) return past;
  let before = [];
  let prev = Array.from({ length: Math.min(m, past) + 1 }, (_, j) => j);
  let row = [];
  for (let i = 1; i <= n; i++) {
    const from = Math.max(1, i - max);
    const to = Math.min(m, i + max);
    // The cells beside the band, which the next cell and the next row read.
    row[from - 1] = from === 1 ? i : past;
    row[to + 1] = past;
    let rowMin = row[from - 1];
    for (let j = from; j <= to; j++) {
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2] + 1);
      row[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return past;
    [before, prev, row] = [prev, row, before];
  }
  if (!prefix) return prev[m];
  return Math.min(...prev.slice(Math.max(0, n - max), Math.min(m, n + max) + 1));
}

module.exports = { editDistance };
