import { Navigate } from 'react-router-dom';
import AddOnTabs from '../components/AddOnTabs';
import BuildAddOnSection from '../components/BuildAddOnSection';
import { useFeature, useFeatureFlagsReady } from '../utils/featureFlags';
import './AddOns.css';

// The add-ons a member builds (/add-ons/build): registering one, its id and secret, and
// from each the way to its page and the check (pages/AddOnBuilder).
export default function AddOnsBuild() {
  const isOn = useFeature('addOns');
  const ready = useFeatureFlagsReady();
  // While add-ons are closed there is no such page.
  if (ready && !isOn) return <Navigate to="/" replace />;
  return (
    <div className="add-ons-page">
      <AddOnTabs />
      <BuildAddOnSection />
    </div>
  );
}
