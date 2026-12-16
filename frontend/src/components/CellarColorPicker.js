import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from './Icon';
import { CELLAR_COLORS } from '../utils/cellarColors';

/**
 * Swatch picker for cellar accent color.
 * Props:
 *   value    — currently selected hex string, or null
 *   onChange — called with hex string or null
 */
function CellarColorPicker({ value, onChange }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
      {/* None option */}
      <button
        type="button"
        aria-label={t('cellarColor.none', 'No color')}
        onClick={() => onChange(null)}
        style={{
          width: 28,
          height: 28,
          borderRadius: '50%',
          background: 'var(--color-surface)',
          border: '1px solid var(--color-border)',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--color-text-muted)',
          boxShadow: !value ? '0 0 0 2px var(--color-primary)' : 'none',
          flexShrink: 0
        }}
      >
        <Icon icon={X} size="sm" />
      </button>

      {CELLAR_COLORS.map(color => (
        <button
          key={color}
          type="button"
          aria-label={t('cellarColor.color', 'Color {{color}}', { color })}
          onClick={() => onChange(color)}
          style={{
            width: 28,
            height: 28,
            borderRadius: '50%',
            background: color,
            border: 'none',
            cursor: 'pointer',
            boxShadow: value === color ? '0 0 0 2px var(--color-primary)' : 'none',
            flexShrink: 0
          }}
        />
      ))}
    </div>
  );
}

export default CellarColorPicker;
