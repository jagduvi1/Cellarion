import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useBackToClose } from '../utils/useBackToClose';
import Icon from './Icon';
import { X } from 'lucide-react';
import './Drawer.css';

/**
 * Right-side slide-in panel. Keeps the page (e.g. the list behind it) visible,
 * unlike a centered modal. Sticky header + footer with a scrollable body, so
 * action buttons stay reachable no matter how long the form is. Closes on
 * Escape or overlay click.
 *
 *   <Drawer title="Edit wine" onClose={close} footer={<>…buttons…</>}>
 *     …form…
 *   </Drawer>
 */
function Drawer({ title, onClose, children, footer, width }) {
  const { t } = useTranslation();
  // The phone's Back closes the panel instead of leaving the page.
  useBackToClose(onClose);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="drawer-overlay" onClick={onClose}>
      <div
        className="drawer-panel"
        style={width ? { width } : undefined}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="drawer-header">
          <h2>{title}</h2>
          <button type="button" className="drawer-close" onClick={onClose} aria-label={t('common.close', 'Close')}>
            <Icon icon={X} size={20} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-footer">{footer}</div>}
      </div>
    </div>
  );
}

export default Drawer;
