import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { updateSommWineProfile } from '../api/somm';
import { structureLabels } from '../utils/structureLabels';
import { AXES, LEVEL_AXES, shownLevel, stepKey } from '../utils/profileLevels';
import { DOT } from '../utils/dot';

// Two decimals in the app's language ("0,87" in Bokmål), not the "0.87" toFixed
// gives whatever the language.
const formatConfidence = (value, locale) => {
  try {
    return new Intl.NumberFormat(locale || 'en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  } catch {
    return value.toFixed(2);
  }
};

// The step each structure picker starts on, '1' to '5', or '' for an axis
// that is not set: the wine's level, else the step named like its word
// (utils/profileLevels).
const picksOf = (ap) => Object.fromEntries(LEVEL_AXES.map((axis) => {
  const level = shownLevel(ap, axis);
  return [axis, level ? String(level) : ''];
}));

const listToText = (arr) => (Array.isArray(arr) ? arr.join(', ') : '');
const textToList = (text) =>
  text.split(',').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);

/**
 * The generated tasting profile, shown inline in the maturity queue so a
 * curator can judge it against the drink window they are setting — and fix it
 * in the same pass.
 *
 * The generator writes confident prose for wines it only half-knows (a
 * Vintage Port described as "built for immediate drinking", say). A curator
 * who notices must be able to fix it here; otherwise the wrong prose stays on
 * the wine for every owner.
 *
 * `confidence` is displayed but deliberately NOT used to hide anything: it is
 * the model's self-rating, not a correctness score, and a wrong profile can
 * still rate itself well above zero.
 *
 * Props: wine (the populated wineDefinition), onSaved(aiProfile).
 */
function SommWineProfilePanel({ wine, onSaved }) {
  const { t, i18n } = useTranslation();
  const { apiFetch } = useAuth();

  const ap = wine?.aiProfile || null;
  const [editing, setEditing] = useState(false);
  const [saving, setSaving]   = useState(false);
  const [err, setErr]         = useState(null);
  const [profile, setProfile] = useState(ap);

  // The structure pickers a curator moved. Only those are saved as levels:
  // an untouched axis sends its word as it is, so a wine that was never
  // assessed on five steps is not marked as assessed by a save of its prose.
  const [touched, setTouched] = useState({});

  const [form, setForm] = useState({
    ...picksOf(ap),
    flavors:      listToText(ap?.flavors),
    foodPairings: listToText(ap?.foodPairings),
    description:  ap?.description || '',
    // The serving trait: a temperature range (°C) and whether the wine needs
    // air when young. Blank = the style's default; the page composes the
    // advice from the trait and the vintage's phase on the day it is read.
    servingTempMin: ap?.servingTempMin ?? '',
    servingTempMax: ap?.servingTempMax ?? '',
    needsAir:       ap?.needsAir || '',
  });

  const set = (field) => (e) => setForm(f => ({ ...f, [field]: e.target.value }));
  const pick = (axis) => (e) => {
    setForm(f => ({ ...f, [axis]: e.target.value }));
    setTouched(m => ({ ...m, [axis]: true }));
  };
  // One axis of the save: the level a curator picked (the server sets its
  // word), null for one they emptied, else the word as stored.
  const structurePatch = (axis) => {
    if (!touched[axis]) return { [axis]: profile?.[axis] || null };
    return form[axis] ? { [AXES[axis].field]: Number(form[axis]) } : { [axis]: null };
  };

  const isCurator = profile?.source === 'curator';

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    try {
      // Empty string means "clear this field", which the API models as null —
      // a field-level abstention: a curator can drop
      // prose they don't trust without touching the descriptors that are right.
      const payload = {
        ...Object.assign({}, ...LEVEL_AXES.map(structurePatch)),
        flavors:      textToList(form.flavors),
        foodPairings: textToList(form.foodPairings),
        description:  form.description.trim() || null,
        servingTempMin: form.servingTempMin === '' ? null : Number(form.servingTempMin),
        servingTempMax: form.servingTempMax === '' ? null : Number(form.servingTempMax),
        needsAir:       form.needsAir || null,
      };
      const res = await updateSommWineProfile(apiFetch, wine._id, payload);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(data.error || t('common.actionFailed', { status: res.status }));
        return;
      }
      setProfile(data.aiProfile);
      setForm(f => ({ ...f, ...picksOf(data.aiProfile) }));
      setTouched({});
      setEditing(false);
      onSaved?.(data.aiProfile);
    } catch {
      setErr(t('common.networkError'));
    } finally {
      setSaving(false);
    }
  };

  if (!profile && !editing) {
    return (
      <div className="somm-profile-panel somm-profile-panel--empty">
        <span className="somm-profile-empty-text">{t('somm.profile.none')}</span>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setEditing(true)}>
          {t('somm.profile.addBtn')}
        </button>
      </div>
    );
  }

  if (!editing) {
    // The same labels the bottle and wine pages show (utils/structureLabels).
    const descriptors = structureLabels(profile, t).join(DOT);
    return (
      <div className="somm-profile-panel">
        <div className="somm-profile-head">
          <span className={`badge somm-profile-badge ${isCurator ? 'somm-profile-badge--curator' : 'somm-profile-badge--ai'}`}>
            {isCurator ? t('somm.profile.curatorVerified') : t('somm.profile.aiGenerated')}
          </span>
          {!isCurator && profile.confidence != null && (
            <span className="somm-profile-confidence" title={t('somm.profile.confidenceTitle')}>
              {t('somm.profile.confidenceLabel')} {formatConfidence(profile.confidence, i18n.language)}
            </span>
          )}
          <button type="button" className="btn btn-secondary btn-small somm-profile-edit-btn" onClick={() => setEditing(true)}>
            {t('somm.profile.correctBtn')}
          </button>
        </div>
        {descriptors && <p className="somm-profile-descriptors">{descriptors}</p>}
        {profile.description && <p className="somm-profile-description">{profile.description}</p>}
        {profile.flavors?.length > 0 && (
          <p className="somm-profile-line"><strong>{t('somm.profile.flavors')}:</strong> {profile.flavors.join(', ')}</p>
        )}
        {profile.foodPairings?.length > 0 && (
          <p className="somm-profile-line"><strong>{t('somm.profile.pairings')}:</strong> {profile.foodPairings.join(', ')}</p>
        )}
        {(profile.servingTempMin != null || profile.needsAir) && (
          <p className="somm-profile-line"><strong>{t('somm.profile.serving')}:</strong>{' '}
            {[
              profile.servingTempMin != null ? `${profile.servingTempMin}–${profile.servingTempMax} °C` : null,
              profile.needsAir ? t(`somm.profile.needsAirValue.${profile.needsAir}`) : null,
            ].filter(Boolean).join(DOT)}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="somm-profile-panel somm-profile-panel--editing">
      {err && <div className="alert alert-error">{err}</div>}
      <p className="somm-profile-hint">{t('somm.profile.editHint')}</p>

      <div className="somm-profile-grid">
        {LEVEL_AXES.map(axis => (
          <label key={axis} className="somm-profile-field">
            <span>{t(`somm.profile.${axis}`)}</span>
            <select value={form[axis]} onChange={pick(axis)} disabled={saving}>
              <option value="">{t('somm.profile.unset')}</option>
              {AXES[axis].steps.map((name, i) => (
                <option key={name} value={String(i + 1)}>{t(`somm.profile.value.${stepKey(name)}`, name)}</option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <label className="somm-profile-field">
        <span>{t('somm.profile.flavors')}</span>
        <input type="text" value={form.flavors} onChange={set('flavors')} disabled={saving}
          placeholder={t('somm.profile.commaSeparated')} />
      </label>

      <label className="somm-profile-field">
        <span>{t('somm.profile.pairings')}</span>
        <input type="text" value={form.foodPairings} onChange={set('foodPairings')} disabled={saving}
          placeholder={t('somm.profile.commaSeparated')} />
      </label>

      <label className="somm-profile-field">
        <span>{t('somm.profile.description')}</span>
        <textarea rows={3} value={form.description} onChange={set('description')} disabled={saving}
          maxLength={1000} placeholder={t('somm.profile.descriptionPlaceholder')} />
      </label>

      <div className="somm-profile-grid">
        <label className="somm-profile-field">
          <span>{t('somm.profile.servingTemp')}</span>
          <span className="somm-profile-range">
            <input type="number" min={0} max={30} step={1} value={form.servingTempMin} onChange={set('servingTempMin')}
              disabled={saving} aria-label={t('somm.profile.servingTempMinAria', 'Serving temperature, lower end (°C)')} />
            {' – '}
            <input type="number" min={0} max={30} step={1} value={form.servingTempMax} onChange={set('servingTempMax')}
              disabled={saving} aria-label={t('somm.profile.servingTempMaxAria', 'Serving temperature, upper end (°C)')} />
          </span>
          <small className="somm-profile-hint">{t('somm.profile.servingTempHint')}</small>
        </label>
        <label className="somm-profile-field">
          <span>{t('somm.profile.needsAir')}</span>
          <select value={form.needsAir} onChange={set('needsAir')} disabled={saving}>
            <option value="">{t('somm.profile.needsAirDefault')}</option>
            {['long', 'short', 'none'].map(v => (
              <option key={v} value={v}>{t(`somm.profile.needsAirValue.${v}`)}</option>
            ))}
          </select>
          <small className="somm-profile-hint">{t('somm.profile.needsAirHint')}</small>
        </label>
      </div>

      <div className="somm-profile-actions">
        <button type="button" className="btn btn-primary btn-small" onClick={handleSave} disabled={saving}>
          {saving ? t('common.saving') : t('somm.profile.saveBtn')}
        </button>
        <button type="button" className="btn btn-secondary btn-small" disabled={saving}
          onClick={() => { setEditing(false); setErr(null); }}>
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );
}

export default SommWineProfilePanel;
