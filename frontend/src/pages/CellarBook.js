import { useState, useEffect, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getCellar } from '../api/cellars';
import { getRacks } from '../api/racks';
import { buildCellarBook, formatDrinkWindow } from '../utils/cellarBook';
import { formatRating } from '../utils/ratingUtils';
import PrintRackMap from '../components/racks/PrintRackMap';
import CellarNav from '../components/CellarNav';
import CellarPageHeader from '../components/CellarPageHeader';
import { swatchType, wineTypeLabel } from '../utils/wineColour';
import './CellarBook.css';
import { formatVintage } from '../utils/vintage';
import { wallWords } from '../utils/slotLabel';
import { DOT } from '../utils/dot';

// The cellar bottles endpoint caps page size at 200 — loop until we have
// every active bottle. Hard ceiling well above any real cellar as a
// runaway guard.
const PAGE_SIZE = 200;
const MAX_BOTTLES = 10000;

/**
 * Cellar Book — a print-friendly snapshot of the whole cellar: per rack a
 * numbered slot map plus the bottle list keyed by position, then everything
 * not placed in a rack. Rendered outside the app Layout so browser print
 * (→ save as PDF) produces a clean document with no navigation chrome.
 */
function CellarBook() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const { apiFetch } = useAuth();

  const [cellar, setCellar] = useState(null);
  const [racks, setRacks] = useState([]);
  const [bottles, setBottles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Racks (slot bottles populated) + first bottle page in parallel,
        // then the remaining pages sequentially.
        const [racksRes, firstRes] = await Promise.all([
          getRacks(apiFetch, id),
          getCellar(apiFetch, id, `limit=${PAGE_SIZE}&skip=0`),
        ]);
        const racksData = await racksRes.json();
        const firstData = await firstRes.json();
        if (!racksRes.ok) throw new Error(racksData.error || 'Failed to load racks');
        if (!firstRes.ok) throw new Error(firstData.error || 'Failed to load cellar');

        const all = [...(firstData.bottles?.items || [])];
        const total = Math.min(firstData.bottles?.total ?? all.length, MAX_BOTTLES);
        while (all.length < total) {
          const res = await getCellar(apiFetch, id, `limit=${PAGE_SIZE}&skip=${all.length}`);
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Failed to load cellar');
          const items = data.bottles?.items || [];
          if (items.length === 0) break; // total shrank mid-fetch — stop cleanly
          all.push(...items);
        }

        if (cancelled) return;
        setCellar(firstData.cellar || firstData);
        setRacks(racksData.racks || []);
        setBottles(all);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        setError(err.message || 'Failed to load');
        setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [apiFetch, id]);

  // Browser print dialogs use the document title as the default PDF name.
  useEffect(() => {
    if (!cellar?.name) return undefined;
    const prev = document.title;
    document.title = `${cellar.name} — ${t('cellarBook.title', 'Cellar Book')}`;
    return () => { document.title = prev; };
  }, [cellar?.name, t]);

  const book = useMemo(() => buildCellarBook(racks, bottles), [racks, bottles]);

  // The printed book is a durable artifact — its date must match the language
  // the rest of the page is in, not the browser's locale.
  const printedAt = new Date().toLocaleDateString(i18n.language || undefined, {
    year: 'numeric', month: 'long', day: 'numeric',
  });

  if (loading) {
    return <div className="cellar-book cellar-book-status">{t('common.loading', 'Loading...')}</div>;
  }
  if (error) {
    return (
      <div className="cellar-book cellar-book-status">
        <div className="alert alert-error">{error}</div>
        <Link to={`/cellars/${id}`} className="btn btn-secondary">{t('cellarBook.backToCellar', 'Back to cellar')}</Link>
      </div>
    );
  }

  return (
    <div className="cellar-book">
      {/* Screen header — shared shape so the nav anchors like every other page.
          Print button folded into the action slot. Hidden in print. */}
      <CellarPageHeader
        backTo={`/cellars/${id}`}
        backLabel={t('cellarBook.backToCellar', 'Back to cellar')}
        title={cellar?.name}
        subtitle={t('cellarBook.title', 'Cellar Book')}
        actions={
          <button className="btn btn-primary btn-small" onClick={() => window.print()}>
            {t('cellarBook.printBtn', 'Print / Save as PDF')}
          </button>
        }
      />

      {/* Shared view switcher (screen only — CellarNav hides itself in print) */}
      <CellarNav cellarId={id} active="book" />

      {/* Print-only document heading (hidden on screen; the screen header above
          carries the title). */}
      <header className="cb-header">
        <h1>{cellar?.name}</h1>
        <p className="cb-subtitle">{t('cellarBook.title', 'Cellar Book')}</p>
        <p className="cb-meta">
          {t('cellarBook.summary', '{{count}} bottles — {{placed}} in racks, {{unplaced}} unplaced', {
            count: book.totalActive,
            placed: book.placedCount,
            unplaced: book.unplaced.length,
          })}
          {DOT}{printedAt}
        </p>
      </header>

      {book.rackSections.length === 0 && book.unplaced.length === 0 && (
        <p className="cb-empty">{t('cellarBook.empty', 'This cellar has no active bottles yet.')}</p>
      )}

      {/* One section per rack: map + position-keyed list */}
      {book.rackSections.map(({ rack, entries, filledCount, totalSlots }) => (
        <section key={rack._id} className="cb-rack-section">
          <h2>{rack.name}</h2>
          <p className="cb-rack-meta">
            {t('cellarBook.rackFilled', '{{filled}} of {{count}} slots filled', { filled: filledCount, count: totalSlots })}
          </p>
          <div className="cb-rack-map">
            <PrintRackMap rack={rack} />
          </div>
          {entries.length > 0 ? (
            <BottleTable entries={entries} t={t} />
          ) : (
            <p className="cb-rack-empty">{t('cellarBook.rackEmpty', 'No bottles in this rack.')}</p>
          )}
        </section>
      ))}

      {/* Bottles without a rack position */}
      {book.unplaced.length > 0 && (
        <section className="cb-rack-section">
          <h2>{t('cellarBook.unplacedTitle', 'Not in a rack')}</h2>
          <p className="cb-rack-meta">
            {t('cellarBook.unplacedCount', '{{count}} bottles', { count: book.unplaced.length })}
          </p>
          <BottleTable entries={book.unplaced.map(b => ({ position: null, bottle: b }))} t={t} />
        </section>
      )}

      <footer className="cb-footer">
        {t('cellarBook.footer', 'Generated by Cellarion')} · {printedAt}
      </footer>
    </div>
  );
}

function BottleTable({ entries, t }) {
  return (
    <div className="cb-table-wrap" role="group" tabIndex={0} aria-label={t('cellarBook.tableAria', 'Bottle list (scroll sideways to see all columns)')}>
    <table className="cb-table">
      <thead>
        <tr>
          <th className="cb-col-pos">{t('cellarBook.colPos', 'Pos')}</th>
          <th>{t('cellarBook.colWine', 'Wine')}</th>
          <th className="cb-col-vintage">{t('cellarBook.colVintage', 'Vintage')}</th>
          <th className="cb-col-type">{t('cellarBook.colType', 'Type')}</th>
          <th className="cb-col-rating">{t('cellarBook.colRating', 'Rating')}</th>
          <th className="cb-col-window">{t('cellarBook.colWindow', 'Drink window')}</th>
        </tr>
      </thead>
      <tbody>
        {entries.map(({ position, bottle, wall }) => {
          const wine = bottle?.wineDefinition;
          const type = wine?.type || null;
          const window_ = formatDrinkWindow(bottle);
          return (
            <tr key={position != null ? `p${position}` : (bottle?._id || Math.random())}>
              <td className="cb-col-pos">
                {position ?? '—'}
                {/* A wall rack: the box and the spot in it, under the number on the map. */}
                {wall && <span className="cb-pos-wall">{wallWords(wall, t)}</span>}
              </td>
              <td>
                <span className="cb-wine-name">{wine?.name || t('common.unknown', 'Unknown')}</span>
                {wine?.producer && <span className="cb-wine-producer"> — {wine.producer}</span>}
              </td>
              <td className="cb-col-vintage">{formatVintage(bottle?.vintage || 'NV', t)}</td>
              <td className="cb-col-type">
                {type && <span className={`cb-type-dot type-${swatchType(wine)}`} aria-hidden="true" />}
                {type ? wineTypeLabel(wine, t) : '—'}
              </td>
              <td className="cb-col-rating">
                {bottle?.rating != null ? formatRating(bottle.rating, bottle.ratingScale || '5') : '—'}
              </td>
              <td className="cb-col-window">
                {window_ ? (window_.text || t(window_.tKey)) : '—'}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </div>
  );
}

export default CellarBook;
