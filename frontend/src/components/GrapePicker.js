import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { grapeColorLabel } from '../utils/grapeColor';
import './GrapePicker.css';

/**
 * GrapePicker — searchable multi-select for grape varieties (and, with its
 * own wording, any small taxonomy list: the classification tiers).
 *
 * Props:
 *   grapes   — full list of objects { _id, name, color } (color = the small
 *              label shown after the name)
 *   selected — array of selected _id strings
 *   onChange — callback(newSelectedIds[])
 *   placeholder / noMatchLabel / allSelectedLabel — wording overrides
 */
function GrapePicker({ grapes = [], selected = [], onChange, placeholder, noMatchLabel, allSelectedLabel }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');

  const selectedSet = new Set(selected);
  const selectedGrapes = grapes.filter(g => selectedSet.has(g._id));
  const availableGrapes = grapes.filter(
    g => !selectedSet.has(g._id) && g.name.toLowerCase().includes(search.toLowerCase())
  );

  const add = (id) => onChange([...selected, id]);
  const remove = (id) => onChange(selected.filter(sid => sid !== id));

  return (
    <div className="grape-picker-widget">
      {/* Selected chips */}
      {selectedGrapes.length > 0 && (
        <div className="gpw-selected">
          {selectedGrapes.map(g => (
            <span key={g._id} className="chip gpw-chip">
              {g.name}
              <button
                type="button"
                className="gpw-chip-remove"
                onClick={() => remove(g._id)}
                aria-label={t('grapePicker.removeGrape', { name: g.name })}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Search */}
      <input
        type="text"
        className="gpw-search"
        placeholder={placeholder || t('grapePicker.searchPlaceholder', { count: grapes.length })}
        aria-label={placeholder || t('grapePicker.searchPlaceholder', { count: grapes.length })}
        value={search}
        onChange={e => setSearch(e.target.value)}
      />

      {/* Available options */}
      <div className="gpw-options">
        {availableGrapes.length === 0 ? (
          <span className="gpw-empty">
            {search ? (noMatchLabel || t('grapePicker.noMatch', { search })) : (allSelectedLabel || t('grapePicker.allSelected'))}
          </span>
        ) : (
          availableGrapes.map(g => (
            <button
              key={g._id}
              type="button"
              className="gpw-option"
              onClick={() => add(g._id)}
            >
              {g.name}
              {g.color && <em className="gpw-color"> {grapeColorLabel(t, g.color)}</em>}
            </button>
          ))
        )}
      </div>
    </div>
  );
}

export default GrapePicker;
