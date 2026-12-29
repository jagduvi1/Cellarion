import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { MapPin } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { buildRackUrl } from '../../utils/rackNavigation';
import { slotLabel } from '../../utils/slotLabel';
import Icon from '../Icon';

/**
 * Where one bottle sits, once, at the top of its page: the rack and the slot
 * as a link that opens the rack there. A bottle without a slot says so, and in
 * a cellar that has racks offers whoever may edit it the way to give it one:
 * the rack page in the placing mode the add flow uses, with this bottle as the
 * queue.
 */
export default function BottlePlace({ bottle, rackInfo, cellarHasRacks = false, cellarId, canEdit }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  if (rackInfo) {
    return (
      <Link
        to={buildRackUrl(cellarId, { rackId: rackInfo.rackId, bottleId: bottle._id, inRoom: rackInfo.inRoom, preference: user?.preferences?.rackNavigation || 'auto' })}
        className="bd-place"
      >
        <Icon icon={MapPin} size="sm" /> {slotLabel(rackInfo, t)}
      </Link>
    );
  }
  if (cellarHasRacks && canEdit && bottle.status === 'active') {
    return (
      <span className="bd-place">
        <Icon icon={MapPin} size="sm" /> {t('bottleDetail.notInRack', 'Not in a rack yet')}{' '}
        <Link to={`/cellars/${cellarId}/racks`} state={{ placeQueue: [bottle._id], placeFrom: 'bottle' }}>
          {t('bottleDetail.placeInRack', 'Place in a rack')}
        </Link>
      </span>
    );
  }
  return <span className="bd-place"><Icon icon={MapPin} size="sm" /> {slotLabel(null, t)}</span>;
}
