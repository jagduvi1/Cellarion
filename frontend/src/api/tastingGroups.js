import { JSON_HEADERS } from './apiConstants';

// Tasting groups (backend routes/tastingGroups.js). A tasting started from a
// group, and a seat taken in one of its tastings, are api/tastings.

const json = (method, data) => ({ method, headers: JSON_HEADERS, body: JSON.stringify(data) });

/** → { groups: [{ id, name, owner, state, members, tastings, last }], truncated } */
export const getTastingGroups = (apiFetch) => apiFetch('/api/tasting-groups');

/** fromTasting: a tasting the member hosts, whose people are invited. → { group, invited, skipped } */
export const createTastingGroup = (apiFetch, { name, fromTasting }) => apiFetch('/api/tasting-groups', json('POST', { name, fromTasting }));

/** → { group } with one page of its history. */
export const getTastingGroup = (apiFetch, id, { page = 1 } = {}) => apiFetch(`/api/tasting-groups/${id}${page > 1 ? `?page=${page}` : ''}`);

export const renameTastingGroup = (apiFetch, id, name) => apiFetch(`/api/tasting-groups/${id}`, json('PATCH', { name }));

export const deleteTastingGroup = (apiFetch, id) => apiFetch(`/api/tasting-groups/${id}`, { method: 'DELETE' });

export const inviteToTastingGroup = (apiFetch, id, userIds) => apiFetch(`/api/tasting-groups/${id}/invitations`, json('POST', { userIds }));

export const respondToTastingGroup = (apiFetch, id, accept) => apiFetch(`/api/tasting-groups/${id}/respond`, json('POST', { accept }));

export const removeTastingGroupMember = (apiFetch, id, memberId) => apiFetch(`/api/tasting-groups/${id}/members/${memberId}`, { method: 'DELETE' });

export const leaveTastingGroup = (apiFetch, id) => apiFetch(`/api/tasting-groups/${id}/me`, { method: 'DELETE' });

/** Hand the group to another member who has joined it. */
export const handOverTastingGroup = (apiFetch, id, memberId) => apiFetch(`/api/tasting-groups/${id}/owner`, json('PUT', { memberId }));
