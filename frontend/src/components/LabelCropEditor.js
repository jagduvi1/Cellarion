import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import Modal from './Modal';
import AuthImage from './AuthImage';
import { API_URL } from '../api/apiConstants';
import { setImageLabel } from '../api/images';
import { messageForResponse } from '../utils/friendlyError';
import './LabelCropEditor.css';

// The frame a photo with no label crop yet starts from: the middle of a
// bottle, where a front label usually is.
const START = { x: 0.1, y: 0.35, w: 0.8, h: 0.3 };
const MIN = 0.05;
const STEP = 0.01;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** Move or resize `box` by (dx, dy), fractions of the photo, keeping it inside. */
export function moveBox(box, mode, dx, dy) {
  let { x, y, w, h } = box;
  if (mode === 'move') {
    x = clamp(x + dx, 0, 1 - w);
    y = clamp(y + dy, 0, 1 - h);
    return { x, y, w, h };
  }
  // A corner: n/s/e/w say which edges follow the pointer. The far edge stays
  // put; the side is taken from it, never below MIN (x + w - nx can come out
  // a hair under MIN in floating point, which the server refuses).
  if (mode.includes('w')) { const nx = clamp(x + dx, 0, x + w - MIN); w = Math.max(MIN, x + w - nx); x = nx; }
  if (mode.includes('e')) w = clamp(w + dx, MIN, 1 - x);
  if (mode.includes('n')) { const ny = clamp(y + dy, 0, y + h - MIN); h = Math.max(MIN, y + h - ny); y = ny; }
  if (mode.includes('s')) h = clamp(h + dy, MIN, 1 - y);
  return { x, y, w, h };
}

const r4 = (n) => Math.round(n * 10000) / 10000;

/** The box as it is sent: four decimals, inside the photo, each side at least MIN. */
export function tidyBox({ x, y, w, h }) {
  const left = Math.floor(x * 10000) / 10000;
  const top = Math.floor(y * 10000) / 10000;
  return {
    x: left,
    y: top,
    w: Math.max(MIN, Math.min(r4(w), r4(1 - left))),
    h: Math.max(MIN, Math.min(r4(h), r4(1 - top))),
  };
}

/**
 * Where the label is on one photo: a frame the person drags over the label
 * (or moves with the arrow keys, Shift+arrows to resize), or the whole photo,
 * or "find it automatically". Saves through PUT /api/images/:id/label and
 * hands the stored label to onSaved.
 */
function LabelCropEditor({ image, onClose, onSaved }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const frameRef = useRef(null);
  const drag = useRef(null);
  const [box, setBox] = useState(image.label?.box || START);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const src = image.processedUrl || image.originalUrl;
  const fullSrc = src && !src.startsWith('http') ? `${API_URL}${src}` : src;

  // One pointer drags: the first finger, or the main mouse button. A second
  // finger or another button is ignored, so the frame never jumps between them.
  const onPointerDown = (mode) => (e) => {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = frameRef.current.getBoundingClientRect();
    drag.current = { mode, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, start: box, width: rect.width, height: rect.height };
    frameRef.current.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId || !d.width || !d.height) return;
    setBox(moveBox(d.start, d.mode, (e.clientX - d.startX) / d.width, (e.clientY - d.startY) / d.height));
  };
  const onPointerUp = (e) => {
    if (drag.current && e.pointerId === drag.current.pointerId) drag.current = null;
  };

  const onKeyDown = (e) => {
    const dir = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] }[e.key];
    if (!dir) return;
    e.preventDefault();
    // Shift resizes from the bottom-right corner; plain arrows move the frame.
    setBox((b) => moveBox(b, e.shiftKey ? 'se' : 'move', dir[0], dir[1]));
  };

  const save = async (body) => {
    setSaving(true);
    setError('');
    try {
      const res = await setImageLabel(apiFetch, image._id, body);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(messageForResponse(res, data, t('labelCrop.failed'), t));
        return;
      }
      onSaved(data.label, image._id);
    } catch {
      setError(t('labelCrop.failed'));
    } finally {
      setSaving(false);
    }
  };

  const pct = (n) => `${(n * 100).toFixed(2)}%`;
  return (
    // Not closable while a save runs: its answer belongs to this photo's editor.
    <Modal title={t('labelCrop.title')} onClose={saving ? undefined : onClose} trapFocus>
      <p className="label-crop-lead">{t('labelCrop.lead')}</p>
      <div className="label-crop-stage">
        <div
          className="label-crop-frame"
          ref={frameRef}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onLostPointerCapture={onPointerUp}
        >
          <AuthImage src={fullSrc} alt={t('labelCrop.photoAlt')} className="label-crop-photo" />
          <div
            className="label-crop-box"
            style={{ left: pct(box.x), top: pct(box.y), width: pct(box.w), height: pct(box.h) }}
            role="slider"
            tabIndex={0}
            aria-label={t('labelCrop.frameLabel')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(box.y * 100)}
            aria-valuetext={t('labelCrop.frameValue', {
              left: Math.round(box.x * 100), top: Math.round(box.y * 100),
              width: Math.round(box.w * 100), height: Math.round(box.h * 100),
            })}
            onPointerDown={onPointerDown('move')}
            onKeyDown={onKeyDown}
          >
            {['nw', 'ne', 'sw', 'se'].map((c) => (
              <span key={c} className={`label-crop-handle label-crop-handle--${c}`} onPointerDown={onPointerDown(c)} aria-hidden="true" />
            ))}
          </div>
        </div>
      </div>
      {error && <p className="label-crop-error" role="alert">{error}</p>}
      <div className="label-crop-actions">
        <button type="button" className="btn btn-primary" disabled={saving} onClick={() => save({ box: tidyBox(box) })}>
          {t('labelCrop.save')}
        </button>
        <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => save({ box: null })}>
          {t('labelCrop.whole')}
        </button>
        <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => save({ auto: true })}>
          {t('labelCrop.auto')}
        </button>
        <button type="button" className="btn btn-link" disabled={saving} onClick={onClose}>
          {t('labelCrop.cancel')}
        </button>
      </div>
    </Modal>
  );
}

export default LabelCropEditor;
