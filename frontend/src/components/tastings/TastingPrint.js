import { useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { scoreText } from './ScoreInput';
import { byRank } from './TastingResults';
import { SCALE_META } from '../../utils/ratingUtils';
import { formatDateTime } from '../../utils/appLocale';
import { guessFieldText, letterAt, shownAtRevealText, wineLine } from '../../config/tastings';

// As many wines side by side as a sheet of paper has room for.
const WINES_ACROSS = 12;
// And as many things to guess, before the sheet is turned on its side.
const GUESSES_UPRIGHT = 4;

/**
 * The rows of a scoring sheet: every glass by its letter, and the wine only
 * where the tasting is open. Whoever holds the key of a blind tasting has the
 * names on screen; a sheet that lies on the table has only the letters.
 *
 * Before the start no letter is dealt yet. The start deals them from A on, in
 * an open tasting to the wines as they are poured, flight by flight; so that
 * is what the sheet says.
 */
function sheetRows(tasting) {
  const open = tasting.mode === 'open';
  if (tasting.glasses) return tasting.glasses.map((g) => ({ letter: g.letter, wine: open ? g.wine : null }));
  const poured = open ? [...(tasting.flight || [])].sort((a, b) => a.flight - b.flight) : [];
  return Array.from({ length: tasting.counts.wines }, (_, i) => ({ letter: letterAt(i), wine: poured[i] ? poured[i].wine : null }));
}

/**
 * For somebody without a phone it is the only thing they read, so it says what
 * a guest reads before joining: who is shown what they write, that it is kept,
 * and how it goes away. Above the glasses, so it is on the first page however
 * many there are.
 */
function Sheet({ tasting, rows }) {
  const { t } = useTranslation();
  const { min, max } = SCALE_META[tasting.scale];
  return (
    <>
      <p className="tasting-print-name">{t('common.name', 'Name')}: <span /></p>
      <p>{shownAtRevealText(t)} {t('tastings.print.kept', 'The host types in what you write here. Your name, scores and notes are kept with the tasting and deleted 30 days after it closes, or sooner if you ask the host.')}</p>
      <table className={`tasting-print-sheet${tasting.guessFields.length ? ' tasting-print-sheet--guessing' : ''}`}>
        <thead>
          <tr>
            <td className={`tasting-print-letter${rows.some((row) => row.wine) ? ' tasting-print-letter--named' : ''}`} />
            <th scope="col" className="tasting-print-score">{t('tastings.tab.score', 'Score')} <span>({min}–{max})</span></th>
            {tasting.guessFields.map(({ field }) => (
              <th key={field} scope="col" className="tasting-print-guess">{guessFieldText(t, field)}{field === 'price' && tasting.currency ? ` (${tasting.currency})` : ''}</th>
            ))}
            <th scope="col" className="tasting-print-notes">{t('common.notes', 'Notes')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.letter}>
              <th scope="row"><strong>{row.letter}</strong>{row.wine && <span>{wineLine(row.wine)}</span>}</th>
              <td />
              {tasting.guessFields.map(({ field }) => <td key={field} />)}
              <td />
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
Sheet.propTypes = { tasting: PropTypes.object.isRequired, rows: PropTypes.array.isRequired };

function Results({ tasting, revealed }) {
  const { t } = useTranslation();
  const wines = [...revealed].sort(byRank);
  const suffix = SCALE_META[tasting.scale].suffix;
  // Everyone with a score on a revealed wine, in the order of the tasting's own list.
  const scoreBy = new Map();
  for (const g of revealed) {
    for (const s of g.scores || []) {
      if (s.score === null) continue;
      if (!scoreBy.has(String(s.taster))) scoreBy.set(String(s.taster), new Map());
      scoreBy.get(String(s.taster)).set(g.letter, `${scoreText(s.score, s.scale)}${s.scale === tasting.scale ? '' : SCALE_META[s.scale].suffix}`);
    }
  }
  const known = tasting.tasters.filter((taster) => scoreBy.has(String(taster.id)));
  const strangers = [...scoreBy.keys()].filter((id) => !known.some((taster) => String(taster.id) === id));
  const people = [
    ...known.map((taster) => ({ id: String(taster.id), name: taster.name })),
    ...strangers.map((id) => ({ id, name: '' })),
  ];
  const pages = [];
  for (let from = 0; from < revealed.length; from += WINES_ACROSS) pages.push(revealed.slice(from, from + WINES_ACROSS));

  return (
    <>
      <table className="tasting-print-ranking">
        <tbody>
          {wines.map((g) => (
            <tr key={g.letter}>
              <td>{g.result.rank ?? '–'}</td>
              <th scope="row"><strong>{g.letter}</strong><span>{wineLine(g.wine)}</span></th>
              <td>{g.result.average !== null ? `${scoreText(g.result.average, tasting.scale)}${suffix}` : '–'}</td>
              <td>{t('tastings.results.scores', { count: g.result.count, defaultValue: '{{count}} scores' })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {people.length > 0 && pages.map((page) => (
        <table key={page[0].letter} className="tasting-print-scores">
          <thead>
            <tr>
              <td />
              {page.map((g) => <th key={g.letter} scope="col">{g.letter}</th>)}
            </tr>
          </thead>
          <tbody>
            {people.map((person) => (
              <tr key={person.id}>
                <th scope="row">{person.name || t('tastings.results.someone', 'A taster')}</th>
                {page.map((g) => <td key={g.letter}>{scoreBy.get(person.id).get(g.letter) || '–'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </>
  );
}
Results.propTypes = { tasting: PropTypes.object.isRequired, revealed: PropTypes.array.isRequired };

/**
 * Paper, with the browser's own print: scoring sheets for the table, and the
 * results. The two buttons are on the page; what they print is drawn into the
 * page when one is pressed, hidden on screen and the only thing on paper
 * (Tastings.css): while it is there the document's body carries the class that
 * keeps the rest of the page, the host's key with it, off the paper. It is
 * made of the tasting as this person has it on screen, so it can say no more
 * than that.
 */
export default function TastingPrint({ tasting }) {
  const { t } = useTranslation();
  const [what, setWhat] = useState(null);
  const rows = sheetRows(tasting);
  const revealed = (tasting.glasses || []).filter((g) => g.revealed);
  const printing = Boolean(what && rows.length);
  useLayoutEffect(() => {
    if (!printing) return undefined;
    document.body.classList.add('tasting-printing');
    return () => document.body.classList.remove('tasting-printing');
  }, [printing]);
  if (!rows.length) return null;

  const print = (which) => {
    // On the page before the browser takes its picture of it.
    flushSync(() => setWhat(which));
    window.print();
  };
  return (
    <>
      <p className="tasting-print-actions">
        <button type="button" className="btn btn-secondary btn-small" onClick={() => print('sheets')}>{t('tastings.print.sheets', 'Print scoring sheets')}</button>
        {revealed.length > 0 && (
          <button type="button" className="btn btn-secondary btn-small" onClick={() => print('results')}>{t('tastings.print.results', 'Print the results')}</button>
        )}
      </p>
      {what && (
        <div className={`tasting-print${what === 'sheets' && tasting.guessFields.length > GUESSES_UPRIGHT ? ' tasting-print--wide' : ''}`}>
          <h1>{tasting.name}</h1>
          {(tasting.date || tasting.place) && <p>{[tasting.date && formatDateTime(tasting.date), tasting.place].filter(Boolean).join(' · ')}</p>}
          {what === 'sheets' ? <Sheet tasting={tasting} rows={rows} /> : <Results tasting={tasting} revealed={revealed} />}
        </div>
      )}
    </>
  );
}
TastingPrint.propTypes = { tasting: PropTypes.object.isRequired };
