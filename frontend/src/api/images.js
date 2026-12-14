// Bottle photos: the gallery's actions (routes/images.js).

/** Delete one of your own photos. */
export const deleteImage = (apiFetch, id) =>
  apiFetch(`/api/images/${id}`, { method: 'DELETE' });

/** Report a photo for an admin to look at; `reason` is one of the server's REPORT_REASONS. */
export const reportImage = (apiFetch, id, reason) =>
  apiFetch(`/api/images/${id}/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason }),
  });

/**
 * Set where the label is on a photo, for the label view of the cards.
 * `body`: { box: { x, y, w, h } } (fractions of the photo), { box: null } for
 * the whole photo, or { auto: true } to let the finder look again.
 * Answers { label: { box, url, source } }.
 */
export const setImageLabel = (apiFetch, id, body) =>
  apiFetch(`/api/images/${id}/label`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

/**
 * Mark one of your own photos as the front or the back label (`side`:
 * 'front' | 'back'). A back label is never the bottle's picture on the cards
 * while a front photo exists. Answers { side }.
 */
export const setImageSide = (apiFetch, id, side) =>
  apiFetch(`/api/images/${id}/side`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ side }),
  });
