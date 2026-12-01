import React from 'react';
import { useTranslation } from 'react-i18next';
import { allScales, convertRating, formatRating, scaleLabel, SCALE_META } from '../utils/ratingUtils';
import './RatingDisplay.css';

/**
 * RatingDisplay — shows a wine rating in all three scales.
 *
 * The original recorded value is shown prominently. When a preferredScale
 * is provided and differs from the stored scale, the converted value in the
 * user's preferred scale is shown alongside the original so both are visible.
 *
 * Props:
 *   value          {number} — raw rating value as stored
 *   scale          {string} — scale used when stored: '5', '20', or '100'
 *   preferredScale {string} — viewer's preferred scale (from user preferences)
 */
export default function RatingDisplay({ value, scale, preferredScale }) {
  const { t } = useTranslation();
  if (value == null || isNaN(value)) return <span className="rating-display rating-display--empty">—</span>;

  const resolvedScale = SCALE_META[scale] ? scale : '5';
  const scales = allScales(value, resolvedScale);
  if (!scales) return <span className="rating-display rating-display--empty">—</span>;

  const meta = SCALE_META[resolvedScale];
  const numVal = Number(value);
  const precision = meta.step < 1 ? 1 : 0;
  const originalFormatted = `${numVal.toFixed(precision)}${meta.suffix}`;

  // Star fill % for the '5'-scale star bar. The bar only renders when
  // resolvedScale === '5' (below), so numVal is the 0–5 star value — fill to the
  // star proportion (matching RatingInput), NOT the non-linear normalized score.
  const starFill = Math.max(0, Math.min(100, (numVal / 5) * 100));

  // Determine if we need to show a preferred-scale conversion
  const prefScale = SCALE_META[preferredScale] ? preferredScale : null;
  const showPreferred = prefScale && prefScale !== resolvedScale;
  const preferredFormatted = showPreferred
    ? formatRating(convertRating(numVal, resolvedScale, prefScale), prefScale)
    : null;

  return (
    <span className="rating-display">
      <span className="rating-display__original" aria-label={t('rating.recordedAs', 'Recorded as {{scale}}', { scale: scaleLabel(resolvedScale, t) })}>
        {resolvedScale === '5' && (
          <span className="rating-display__stars" aria-hidden="true">
            <span className="rating-display__stars-bg">★★★★★</span>
            <span className="rating-display__stars-fill" style={{ width: `${starFill}%` }}>★★★★★</span>
          </span>
        )}
        <span className="rating-display__value">{originalFormatted}</span>
        {showPreferred && (
          <span className="rating-display__preferred" aria-label={t('rating.yourScale', 'Your scale: {{scale}}', { scale: scaleLabel(prefScale, t) })}>
            ({preferredFormatted})
          </span>
        )}
      </span>
      <span className="rating-display__all-scales">
        {resolvedScale !== '5'   && <span aria-label={scaleLabel('5', t)}>{scales.star}</span>}
        {resolvedScale !== '20'  && <span aria-label={scaleLabel('20', t)}>{scales.davis}</span>}
        {resolvedScale !== '100' && <span aria-label={scaleLabel('100', t)}>{scales.parker}</span>}
      </span>
    </span>
  );
}
