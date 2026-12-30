/**
 * How the wine request of a bottle without a registry wine stands: 'pending'
 * (waiting for a curator), 'declined' (the registry could not add the wine:
 * the bottle keeps the name its owner gave it), or null for a bottle that has
 * its wine or no request at all.
 */
export function wineRequestState(bottle) {
  if (!bottle || bottle.wineDefinition || !bottle.pendingWineRequest) return null;
  return bottle.pendingWineRequest.status === 'rejected' ? 'declined' : 'pending';
}
