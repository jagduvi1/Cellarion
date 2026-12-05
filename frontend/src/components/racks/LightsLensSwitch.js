import { useTranslation } from 'react-i18next';
import './LightsLensSwitch.css';

// "Show on lights" in the rack toolbar and above a cellar's bottle list: the
// switch for the cellar's lights to follow the screen (state from
// useLightsLens or useListLights). Renders nothing when no rack of the
// cellar can light now.
export default function LightsLensSwitch({ lights }) {
  const { t } = useTranslation();
  if (!lights || !lights.available) return null;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={lights.on}
      className={`rack-lights-switch ${lights.on ? 'on' : ''}`}
      onClick={() => lights.setOn(!lights.on)}
      title={t('cellarLights.showOnLightsHint', "While this is on, the cellar's lights follow this screen: the bottles you search for, tap or tick light up for a few minutes, and on the Racks page the rack colours and zones too.")}
    >
      <span className="rack-lights-switch-track" aria-hidden="true"><span className="rack-lights-switch-thumb" /></span>
      {t('cellarLights.showOnLights', 'Show on lights')}
    </button>
  );
}

// What the lights left out, or why they could not follow, in one line.
export function LightsLensNote({ lights }) {
  if (!lights || !lights.on || !lights.note) return null;
  return (
    <p className={`rack-lights-note rack-lights-note--${lights.note.kind}`} role="status">{lights.note.text}</p>
  );
}
