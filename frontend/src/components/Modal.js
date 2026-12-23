import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useBackToClose } from '../utils/useBackToClose';
import Icon from './Icon';
import { X } from 'lucide-react';
import './Modal.css';

/**
 * Reusable modal shell with an overlay, box, title, and action row.
 *
 * Usage:
 *   <Modal title="Edit Cellar" onClose={handleClose}>
 *     <p>Content goes here</p>
 *     <div className="modal-actions">
 *       <button ...>Cancel</button>
 *       <button ...>Save</button>
 *     </div>
 *   </Modal>
 *
 * Always carries dialog semantics (role="dialog" + aria-modal). Pass
 * `trapFocus` for modals that must hold focus (e.g. a blocking/non-dismissible
 * modal): on open it moves focus into the dialog and keeps Tab inside it.
 */
// Open dialogs. Escape closes only the newest: a dialog opened from inside
// another (a form opened from a button inside a dialog) must not take its
// parent — and the parent's typed input — with it. "Newest" is the order of
// FIRST RENDER, which runs parent before child; effects run child before
// parent, so they cannot tell a nested pair apart.
const openModals = new Set();
let modalSeq = 0;

/**
 * The overlay's handlers for "a click beside the box closes the dialog".
 * Spread them on the overlay element; `onClose` may be undefined (no close).
 *
 * A click whose press began INSIDE the box — selecting text in a field and
 * releasing past the edge — is reported by the browser on the overlay. Closing
 * on it loses whatever was typed (a tasting note, a journal entry, a support
 * message), so only a press that also began on the overlay closes.
 */
export function useOverlayClose(onClose) {
  const pressTarget = useRef(null);
  return {
    onPointerDown: (e) => { pressTarget.current = e.target; },
    onClick: (e) => {
      const startedInside = pressTarget.current && pressTarget.current !== e.currentTarget;
      pressTarget.current = null;
      if (startedInside || e.target !== e.currentTarget) return;
      if (onClose) onClose(e);
    },
  };
}

function Modal({ title, onClose, children, wide, showClose, boxStyle, trapFocus = false }) {
  const { t } = useTranslation();
  const titleId = useId();
  const boxRef = useRef(null);
  const overlayClose = useOverlayClose(onClose);
  // The phone's Back closes the dialog instead of leaving the page.
  useBackToClose(onClose);
  const token = useRef(null);
  if (token.current === null) token.current = { seq: ++modalSeq };

  useEffect(() => {
    const me = token.current;
    openModals.add(me);
    return () => { openModals.delete(me); };
  }, []);

  // Escape closes the dialog, independent of the optional focus trap — mirrors
  // Drawer.js so every shared-Modal dialog is keyboard-dismissible.
  useEffect(() => {
    if (!onClose) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      let newest = null;
      for (const m of openModals) if (!newest || m.seq > newest.seq) newest = m;
      if (newest && newest !== token.current) return;
      onClose(e);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    if (!trapFocus) return;
    const box = boxRef.current;
    if (!box) return;
    // tabIndex -1 is OUT of the tab order by definition — the unchecked members
    // of a roving-tabindex group (the Wine record's type/colour chips). Counting
    // them put the opening focus on an unchecked chip, where Space proposed the
    // wrong type, and let Shift+Tab from the group's real tab stop walk out of
    // the dialog.
    const focusable = () =>
      Array.from(
        box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
      ).filter((el) => !el.disabled && el.tabIndex !== -1 && el.offsetParent !== null);

    // Move focus into the dialog on open.
    (focusable()[0] || box).focus();

    const onKeyDown = (e) => {
      if (e.key !== 'Tab') return;
      const items = focusable();
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      // Backwards from the first item, and from anything before it that holds
      // the focus without being a stop: the box after a click on its text, or a
      // message the focus was moved to.
      const active = document.activeElement;
      const nothingBefore = !items.some((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
      if (e.shiftKey && nothingBefore) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
    };
    box.addEventListener('keydown', onKeyDown);
    return () => box.removeEventListener('keydown', onKeyDown);
  }, [trapFocus]);

  return (
    <div className="modal-overlay" {...overlayClose}>
      <div
        className={`modal-box${wide ? ' modal-box--wide' : ''}`}
        style={boxStyle}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        {...(title ? { 'aria-labelledby': titleId } : {})}
        ref={boxRef}
        tabIndex={-1}
      >
        {(title || showClose) && (
          <div className="modal-header">
            {title && <h2 id={titleId}>{title}</h2>}
            {showClose && (
              <button type="button" className="modal-close-btn" onClick={onClose} aria-label={t('common.close', 'Close')}>
                <Icon icon={X} size={20} />
              </button>
            )}
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export default Modal;
