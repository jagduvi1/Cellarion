/**
 * The order a member sees their cellars in: the starred (default) cellar first, then the
 * cellars they have not placed yet, then the rest in their own order
 * (User.preferences.cellarOrder). Without a star or an order the list stays as it came.
 *
 * `cellars` comes newest first, so an unplaced cellar (new, or just shared with them) is
 * seen near the top. An id in the order that is no longer in the list is ignored.
 *
 * Callers: GET /api/cellars for the app, MCP list_cellars. The public API keeps its
 * documented "newest first".
 */
function orderCellars(cellars, preferences) {
  const starred = preferences?.defaultCellarId ? String(preferences.defaultCellarId) : null;
  const place = new Map((preferences?.cellarOrder || []).map((id, i) => [String(id), i]));
  const rank = (cellar) => {
    const id = String(cellar._id);
    if (id === starred) return -2;
    return place.has(id) ? place.get(id) : -1;
  };
  return [...cellars].sort((a, b) => rank(a) - rank(b));
}

module.exports = { orderCellars };
