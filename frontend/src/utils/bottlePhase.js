import { getMaturityStatus, getPersonalWindowStatus } from './drinkStatus';
import { bottleAnchorYear } from './maturityUtils';

/**
 * Where a bottle is in its drink window today: { own, sommelier }, each a
 * utils/drinkStatus result or null. The member's own window comes first
 * wherever one of the two is shown. An NV window counts only in relative mode
 * (years from the purchase), so an old absolute one says nothing.
 */
export function bottlePhase(bottle, profile) {
  const isNv = bottle?.vintage === 'NV';
  const reviewed = profile?.status === 'reviewed' && (!isNv || !!profile.relative);
  return {
    own: bottle ? getPersonalWindowStatus(bottle) : null,
    sommelier: reviewed ? getMaturityStatus(profile, bottleAnchorYear(bottle)) : null,
  };
}
