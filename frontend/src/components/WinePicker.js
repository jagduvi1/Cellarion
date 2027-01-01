import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { identifyWineByText } from '../api/wines';
import './WinePicker.css';
import { formatVintage } from '../utils/vintage';
import { formatDate } from '../utils/appLocale';
import { DOT } from '../utils/dot';
import Icon from './Icon';
import { Archive, BookOpen, Plus, Wine } from 'lucide-react';

/**
 * Wine search picker for journal pairings.
 * Flow: type to search → your bottles + wine registry → AI identify fallback
 *
 * READ-ONLY by design — this component must never create a registry wine, and
 * must not import findOrCreateWine. A journal pairing does not need a registry
 * id: journalOps keeps `wine` only when it is a valid id and stores `wineName`
 * unconditionally. The trigger here is free-text dinner notes with no
 * confirmation step, often for a wine the user doesn't own, fired before the
 * entry is even saved — so a minted row would frequently outlive a cancelled
 * form. Smart Search therefore resolves to an existing wine when there is one
 * and otherwise just fills the name.
 *
 * Props:
 *  - value:      { bottle, wine, wineName } — current selection
 *  - onChange:   (update) => void — called with { bottle, wine, wineName }
 *  - placeholder: input placeholder text
 *  - smartSearch: false leaves out the Smart Search button (the AI lookup
 *                 offered when nothing matches); a tasting's flight uses the
 *                 picker that way, so setting one up never spends AI
 *  - onTyped:    takes what was typed as the wine it is. With it the list ends
 *                in a row that does so, also where nothing was found, and so
 *                does Enter: the list lies over whatever stands below the field
 *  - onOpen:     (open) => void — told when the list opens and closes
 */
export default function WinePicker({ value, onChange, placeholder, smartSearch = true, onTyped, onOpen }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [query, setQuery] = useState(value?.wineName || '');
  const [results, setResults] = useState({ bottles: [], wines: [] });
  const [showResults, setShowResults] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchFailed, setSearchFailed] = useState(false);
  const [aiSearching, setAiSearching] = useState(false);
  const [aiError, setAiError] = useState(null);
  const [aiNote, setAiNote] = useState(null);
  const [selected, setSelected] = useState(!!(value?.bottle || value?.wine));
  const debounceRef = useRef(null);
  // Searches overlap on a slow network: only the one for the current query
  // may fill the results, and none may reopen them once a wine is picked.
  const searchSeq = useRef(0);
  const wrapRef = useRef(null);

  // Close results on outside click
  useEffect(() => {
    const handler = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setShowResults(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const tellOpen = useRef(onOpen);
  tellOpen.current = onOpen;
  // Before the screen is drawn: what stands below the field and the list are never both there.
  useLayoutEffect(() => { if (tellOpen.current) tellOpen.current(showResults); }, [showResults]);

  // Search as user types
  useEffect(() => {
    const seq = ++searchSeq.current;
    setSearchFailed(false);
    if (selected) {
      setSearching(false);
      return;
    }
    if (!query.trim() || query.trim().length < 2) {
      setResults({ bottles: [], wines: [] });
      setShowResults(false);
      setSearching(false);
      return;
    }

    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      let data = null;
      try {
        const res = await apiFetch(`/api/journal/wine-search?q=${encodeURIComponent(query.trim())}`);
        if (res.ok) data = await res.json();
      } catch { /* said under the field */ }
      if (seq !== searchSeq.current) return;
      setSearching(false);
      // A list still open is the answer to another text.
      setShowResults(Boolean(data));
      if (data) setResults(data);
      else setSearchFailed(true);
    }, 300);

    return () => clearTimeout(debounceRef.current);
  }, [query, selected]); // eslint-disable-line react-hooks/exhaustive-deps

  // The stored wineName is only the text FALLBACK for the day a referenced
  // bottle or wine is gone — the entry renders producer, name and vintage
  // from the references while they exist. So it carries the producer (which
  // "Sauvignon" this was) and never the vintage: the vintage lives on the
  // bottle reference, and a name that embedded it would print the year twice.
  const fallbackName = (wine) => [wine.producer, wine.name].filter(Boolean).join(' ');

  const selectBottle = (bottle) => {
    setQuery(`${bottle.wine.name}${bottle.vintage ? ` ${bottle.vintage}` : ''}`);
    setSelected(true);
    setShowResults(false);
    // vintage is kept beside the reference so the entry still prints the year
    // after the bottle is deleted (models/JournalEntry pairingSchema.vintage).
    onChange({ bottle: bottle._id, wine: bottle.wine._id, wineName: fallbackName(bottle.wine), vintage: bottle.vintage || '' });
  };

  const selectWine = (wine) => {
    // One that is still to be added (`onTyped`) is checked here first: a "Rouge" says too little.
    setQuery(onTyped ? fallbackName(wine) : wine.name);
    setSelected(true);
    setShowResults(false);
    onChange({ bottle: null, wine: wine._id, wineName: fallbackName(wine), vintage: '' });
  };

  const handleAiSearch = async () => {
    if (!query.trim()) return;
    setAiSearching(true);
    setAiError(null);
    setAiNote(null);
    try {
      const res = await identifyWineByText(apiFetch, query.trim());
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A 429 or 403 must not just flip the button back with no feedback.
        setAiError(t('journal.aiFailed', 'Wine lookup is unavailable right now.'));
        return;
      }
      if (data.match?.wine) {
        selectWine(data.match.wine);
        return;
      }
      if (data.candidates?.length) {
        // Offer the existing registry rows as options instead of guessing.
        setResults(prev => ({ ...prev, wines: data.candidates.map(c => c.wine).filter(Boolean) }));
        setShowResults(true);
        return;
      }
      if (data.identified) {
        // Recognised but not in the registry: keep the name, create nothing.
        const label = [data.identified.producer, data.identified.name].filter(Boolean).join(' ');
        setQuery(label);
        setSelected(true);
        setShowResults(false);
        onChange({ bottle: null, wine: null, vintage: '', wineName: label });
        setAiNote(t('journal.aiNotInRegistry', "Not in the wine registry — we'll save the name with your entry."));
        return;
      }
      setAiError(t('journal.aiNoResult', "Couldn't identify that wine. You can type the name yourself."));
    } catch {
      setAiError(t('journal.aiFailed', 'Wine lookup is unavailable right now.'));
    } finally {
      setAiSearching(false);
    }
  };

  const handleClear = () => {
    setQuery('');
    setSelected(false);
    setResults({ bottles: [], wines: [] });
    setAiError(null);
    setAiNote(null);
    onChange({ bottle: null, wine: null, vintage: '', wineName: '' });
  };

  const takeTyped = () => {
    // An answer still to come would open the list again over a wine that is being added.
    clearTimeout(debounceRef.current);
    searchSeq.current += 1;
    setSearching(false);
    setShowResults(false);
    onTyped();
  };
  const onEnter = (e) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    takeTyped();
  };

  const hasResults = results.bottles.length > 0 || (results.consumed || []).length > 0 || results.wines.length > 0;
  const noResults = query.trim().length >= 2 && !searching && !hasResults && showResults;

  return (
    <div className="wine-picker" ref={wrapRef}>
      <div className="wine-picker__input-row">
        <input
          type="text"
          className="input wine-picker__input"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setSelected(false); setAiError(null); setAiNote(null); onChange({ bottle: null, wine: null, vintage: '', wineName: e.target.value }); }}
          onFocus={() => { if (hasResults && !selected) setShowResults(true); }}
          onKeyDown={onTyped ? onEnter : undefined}
          placeholder={placeholder || t('journal.winePlaceholder', 'Search wine...')}
          maxLength={200}
        />
        {selected && (
          <button type="button" className="wine-picker__clear" onClick={handleClear}>×</button>
        )}
      </div>

      {/* Smart Search found the wine but the registry doesn't have it — the
          name is kept with the entry and nothing is written. */}
      {aiNote && <p className="wine-picker__ai-note">{aiNote}</p>}
      {searchFailed && <p className="wine-picker__ai-error" role="status">{t('journal.aiFailed', 'Wine lookup is unavailable right now.')}</p>}

      {showResults && (
        <div className="wine-picker__dropdown">
          {/* Bottles from your cellar */}
          {results.bottles.length > 0 && (
            <>
              <div className="wine-picker__section-label">{t('journal.yourCellar', 'Your cellar')}</div>
              {results.bottles.map(b => (
                <button key={b._id} type="button" className="wine-picker__option" onClick={() => selectBottle(b)}>
                  <span className="wine-picker__option-icon"><Icon icon={Archive} /></span>
                  <span className="wine-picker__option-text">
                    <strong>{b.wine.name}</strong>
                    {b.vintage && <span className="wine-picker__vintage"> {formatVintage(b.vintage, t)}</span>}
                    {b.wine.producer && <span className="wine-picker__producer">{DOT}{b.wine.producer}</span>}
                  </span>
                </button>
              ))}
            </>
          )}

          {/* Bottles already drunk — the likeliest subject of a journal entry */}
          {(results.consumed || []).length > 0 && (
            <>
              <div className="wine-picker__section-label">{t('journal.recentlyDrunk', 'Recently drunk')}</div>
              {results.consumed.map(b => (
                <button key={b._id} type="button" className="wine-picker__option" onClick={() => selectBottle(b)}>
                  <span className="wine-picker__option-icon"><Icon icon={Wine} /></span>
                  <span className="wine-picker__option-text">
                    <strong>{b.wine.name}</strong>
                    {b.vintage && <span className="wine-picker__vintage"> {formatVintage(b.vintage, t)}</span>}
                    {b.wine.producer && <span className="wine-picker__producer">{DOT}{b.wine.producer}</span>}
                    {b.consumedAt && <span className="wine-picker__producer">{DOT}{formatDate(b.consumedAt)}</span>}
                  </span>
                </button>
              ))}
            </>
          )}

          {/* Wines from the registry */}
          {results.wines.length > 0 && (
            <>
              <div className="wine-picker__section-label">{t('journal.wineRegister', 'Wine registry')}</div>
              {results.wines.map(w => (
                <button key={w._id} type="button" className="wine-picker__option" onClick={() => selectWine(w)}>
                  <span className="wine-picker__option-icon"><Icon icon={BookOpen} /></span>
                  <span className="wine-picker__option-text">
                    <strong>{w.name}</strong>
                    {w.producer && <span className="wine-picker__producer">{DOT}{w.producer}</span>}
                  </span>
                </button>
              ))}
            </>
          )}

          {/* No results — offer AI search */}
          {noResults && (
            <div className="wine-picker__no-results">
              <p>{t('journal.noWineResults', 'No wines found')}</p>
              {smartSearch && (
                <button type="button" className="btn btn-small btn-primary" onClick={handleAiSearch} disabled={aiSearching}>
                  {aiSearching ? t('journal.aiSearching', 'Searching...') : t('journal.aiSearch', 'Smart Search')}
                </button>
              )}
              {aiError && <p className="wine-picker__ai-error">{aiError}</p>}
            </div>
          )}

          {searching && (
            <div className="wine-picker__searching">{t('journal.searching', 'Searching...')}</div>
          )}

          {onTyped && query.trim() && (
            <button type="button" className="wine-picker__option wine-picker__option--typed" onClick={takeTyped}>
              <span className="wine-picker__option-icon"><Icon icon={Plus} /></span>
              <span className="wine-picker__option-text">{t('tastings.flight.addTyped', { name: query.trim(), defaultValue: 'Add “{{name}}” as typed' })}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
