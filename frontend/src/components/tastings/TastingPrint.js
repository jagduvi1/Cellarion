import { Fragment, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import PrintGrid from './PrintGrid';
import { scoreText } from './ScoreInput';
import { byRank } from './TastingResults';
import SITE_URL from '../../config/siteUrl';
import { SCALE_META } from '../../utils/ratingUtils';
import { appLocale, formatDateTime } from '../../utils/appLocale';
import { asksForFlavours, averageRankText, faultyText, gridFieldsOf, guessFieldText, isRanked, letterAt, lineupLine, lineupOf, methodText, rankedAtRevealText, shownAtRevealText, wineLine } from '../../config/tastings';

// Where a sheet of paper, which has no link to tap, says there is more to read.
const POLICY = `${SITE_URL.replace(/^https?:\/\//, '')}/privacy`;
// As many wines side by side as a sheet of paper has room for.
const WINES_ACROSS = 12;
// And as many things to guess, before the sheet is turned on its side.
const GUESSES_UPRIGHT = 4;

/**
 * The rows of a scoring sheet: every glass by its letter, and the wine only
 * where the tasting is open. Whoever holds the key of a blind tasting has the
 * names on screen; a sheet that lies on the table has only the letters.
 *
 * Before the start no letter is dealt yet. The start deals them from A on,
 * flight by flight, and in an open tasting to the wines as they are poured; so
 * that is what the sheet says. How many wines are in each flight only the host
 * knows then, and in an open tasting everyone: elsewhere `flight` is null.
 */
function sheetRows(tasting) {
  const open = tasting.mode === 'open';
  if (tasting.glasses) return tasting.glasses.map((g) => ({ letter: g.letter, flight: g.flight, wine: open ? g.wine : null }));
  const poured = (tasting.flight || []).filter((row) => row.flight).sort((a, b) => a.flight - b.flight);
  return Array.from({ length: tasting.counts.wines }, (_, i) => ({
    letter: letterAt(i), flight: poured[i] ? poured[i].flight : null, wine: open && poured[i] ? poured[i].wine : null,
  }));
}

/**
 * Rows, or glasses, in the tables they are printed in. Where the wines are
 * ranked that is a table for each flight, since a place is one in its own
 * flight; otherwise all of them in one. → [{ flight, rows }]
 */
const byFlight = (tasting, rows) => (isRanked(tasting)
  ? [...new Set(rows.map((row) => row.flight))].sort((a, b) => a - b).map((flight) => ({ flight, rows: rows.filter((row) => row.flight === flight) }))
  : [{ flight: null, rows }]);

/** Whose table this is, where there is more than one. */
function FlightTitle({ tasting, flight }) {
  const { t } = useTranslation();
  return isRanked(tasting) && tasting.counts.flights > 1 ? <h2>{t('tastings.flight.flightN', { n: flight, defaultValue: 'Flight {{n}}' })}</h2> : null;
}
FlightTitle.propTypes = { tasting: PropTypes.object.isRequired, flight: PropTypes.number };

/**
 * The wines a sheet to guess on names under its table: in a semi-blind tasting
 * everyone with a phone can open that list, and guesses out of the same total.
 * By name, and without the letters of the ones that are revealed. Before the
 * start the host of a tasting each taster brings a bottle to is not told what
 * the others brought: then there is no list.
 */
function sheetLineup(tasting) {
  if (tasting.mode !== 'semi_blind' || !tasting.guessFields.length) return [];
  const rows = lineupOf(tasting);
  return rows.every((row) => row.wine) ? rows.map(lineupLine).sort((a, b) => a.localeCompare(b, appLocale())) : [];
}

/**
 * For somebody without a phone it is the only thing they read, so it says what
 * a guest reads before joining: who is shown what they write, that it is kept,
 * and how it goes away. Above the glasses, so it is on the first page however
 * many there are. Where the tasting has a grid each glass begins with a row for it
 * and for the flavours (PrintGrid), and what is guessed, the score and the note
 * follow, in the order of the screens (config/tastings glassOrder); without one the
 * score leads, and a row for the flavours stands under it. Under the glasses are
 * the wines there are to choose from, where the tasting names them (sheetLineup).
 */
function Sheet({ tasting, rows: all }) {
  const { t } = useTranslation();
  const ranking = isRanked(tasting);
  const { min, max } = SCALE_META[tasting.scale];
  const lineup = sheetLineup(tasting);
  const gridFields = gridFieldsOf(tasting);
  const flavoured = asksForFlavours(tasting);
  const gridded = gridFields.length > 0;
  const boxed = gridded || flavoured;
  const kind = `tasting-print-sheet${ranking ? ' tasting-print-sheet--ranked' : ''}${tasting.guessFields.length ? ' tasting-print-sheet--guessing' : ''}`;
  // The letter, the score, everything that is guessed, and the notes.
  const across = tasting.guessFields.length + 3;
  const scoreHead = (rows) => (
    <th key="score" scope="col" className="tasting-print-score">
      {ranking ? methodText(t, 'rank') : t('tastings.tab.score', 'Score')} <span>({ranking ? [...new Set([1, rows.length])].join('–') : `${min}–${max}`})</span>
    </th>
  );
  const guessHeads = tasting.guessFields.map(({ field }) => (
    <th key={field} scope="col" className="tasting-print-guess">{guessFieldText(t, field)}{field === 'price' && tasting.currency ? ` (${tasting.currency})` : ''}</th>
  ));
  return (
    <>
      <p className="tasting-print-name">{t('common.name', 'Name')}: <span /></p>
      {/* What is said of a ranking names no grid and no flavours, and those are shown to everyone too. */}
      <p>{[ranking && rankedAtRevealText(t), (!ranking || boxed) && shownAtRevealText(t)].filter(Boolean).join(' ')} {t('tastings.print.kept', {
        address: POLICY,
        defaultValue: 'The host types in what you write here, in Cellarion. Your name and what you write are kept with the tasting and deleted 30 days after it closes, or sooner if you ask the host. More: {{address}}',
      })}</p>
      {byFlight(tasting, all).map(({ flight, rows }) => (
        <Fragment key={flight}>
          <FlightTitle tasting={tasting} flight={flight} />
          <table className={kind}>
            <thead>
              <tr>
                <td className={`tasting-print-letter${rows.some((row) => row.wine) ? ' tasting-print-letter--named' : ''}`} />
                {gridded ? [...guessHeads, scoreHead(rows)] : [scoreHead(rows), ...guessHeads]}
                <th scope="col" className="tasting-print-notes">{t('common.notes', 'Notes')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                // What stands in the first column: the glass, beside all of its rows.
                const glass = <th scope="row" rowSpan={gridded ? 2 : undefined}><strong>{row.letter}</strong>{row.wine && <span>{wineLine(row.wine)}</span>}</th>;
                const boxes = <PrintGrid fields={gridFields} flavours={flavoured} />;
                return (
                  <Fragment key={row.letter}>
                    {gridded && <tr className="tasting-print-row--grid">{glass}<td colSpan={across - 1}>{boxes}</td></tr>}
                    <tr className={boxed && !gridded ? 'tasting-print-row--grid' : undefined}>
                      {!gridded && glass}
                      {Array.from({ length: across - 1 }, (_, i) => <td key={i} />)}
                    </tr>
                    {boxed && !gridded && <tr><td colSpan={across}>{boxes}</td></tr>}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </Fragment>
      ))}
      {lineup.length > 0 && (
        <>
          <h2>{t('tastings.lobby.lineup', 'The wines, in no particular order')}</h2>
          <ul className="tasting-print-lineup">{lineup.map((wine, i) => <li key={i}>{wine}</li>)}</ul>
        </>
      )}
    </>
  );
}
Sheet.propTypes = { tasting: PropTypes.object.isRequired, rows: PropTypes.array.isRequired };

/**
 * Revealed wines, best first, and then what each taster gave them: their
 * scores, or in a flight that was ranked their ranks, where the lowest average
 * is the first. A wine from a faulty bottle stands last, and in a ranked flight
 * without a figure.
 */
function Results({ tasting, revealed }) {
  const { t } = useTranslation();
  const ranking = isRanked(tasting);
  const wines = [...revealed].sort(byRank);
  const figureOf = ({ average }) => {
    if (average === null) return '–';
    return ranking ? averageRankText(t, average) : `${scoreText(average, tasting.scale)}${SCALE_META[tasting.scale].suffix}`;
  };
  // A bottle that joined its flight late may have been ranked by fewer than the others.
  const rankers = Math.max(...revealed.map((g) => g.result.count));
  const countOf = ({ faulty, result: { count } }) => {
    if (!ranking) return t('tastings.results.scores', { count, defaultValue: '{{count}} scores' });
    return count < rankers && !faulty ? t('tastings.results.rankedBy', { n: count, total: rankers, defaultValue: 'Ranked by {{n}} of {{total}}' }) : '';
  };
  const counted = wines.some(countOf);
  const judged = (s) => (ranking ? s.rank ?? null : s.score);
  const judgement = (s) => (ranking ? String(s.rank) : `${scoreText(s.score, s.scale)}${s.scale === tasting.scale ? '' : SCALE_META[s.scale].suffix}`);
  // Everyone who judged a revealed wine, in the order of the tasting's own list.
  const scoreBy = new Map();
  for (const g of revealed) {
    for (const s of g.scores || []) {
      if (judged(s) === null) continue;
      if (!scoreBy.has(String(s.taster))) scoreBy.set(String(s.taster), new Map());
      scoreBy.get(String(s.taster)).set(g.letter, judgement(s));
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
              <th scope="row"><strong>{g.letter}</strong><span>{wineLine(g.wine)}</span>{g.faulty && <span className="tasting-print-faulty">{faultyText(t)}</span>}</th>
              <td>{figureOf(g.result)}</td>
              {counted && <td>{countOf(g)}</td>}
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
 * Paper, with the browser's own print: scoring sheets for the table, until
 * every wine is revealed, and the results. The two buttons are on the page; what they print is drawn into the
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
  // A sheet is for what can still be entered. One to rank on also has to say
  // which wines are ranked together, and a taster of a tasting that hides its
  // wines is not told that before the start.
  const sheets = (tasting.status === 'planned' || tasting.status === 'running')
    && (!isRanked(tasting) || tasting.counts.flights < 2 || rows.every((row) => row.flight));
  const printing = Boolean(what && rows.length);
  useLayoutEffect(() => {
    if (!printing) return undefined;
    document.body.classList.add('tasting-printing');
    return () => document.body.classList.remove('tasting-printing');
  }, [printing]);
  if (!rows.length || !(sheets || revealed.length)) return null;

  const print = (which) => {
    // On the page before the browser takes its picture of it.
    flushSync(() => setWhat(which));
    window.print();
  };
  return (
    <>
      <p className="tasting-print-actions">
        {sheets && <button type="button" className="btn btn-secondary btn-small" onClick={() => print('sheets')}>{t('tastings.print.sheets', 'Print scoring sheets')}</button>}
        {revealed.length > 0 && (
          <button type="button" className="btn btn-secondary btn-small" onClick={() => print('results')}>{t('tastings.print.results', 'Print the results')}</button>
        )}
      </p>
      {what && (
        <div className={`tasting-print${what === 'sheets' && tasting.guessFields.length > GUESSES_UPRIGHT ? ' tasting-print--wide' : ''}`}>
          <h1>{tasting.name}</h1>
          {(tasting.date || tasting.place) && <p>{[tasting.date && formatDateTime(tasting.date), tasting.place].filter(Boolean).join(' · ')}</p>}
          {what === 'sheets' ? <Sheet tasting={tasting} rows={rows} /> : byFlight(tasting, revealed).map(({ flight, rows: glasses }) => (
            <Fragment key={flight}>
              <FlightTitle tasting={tasting} flight={flight} />
              <Results tasting={tasting} revealed={glasses} />
            </Fragment>
          ))}
        </div>
      )}
    </>
  );
}
TastingPrint.propTypes = { tasting: PropTypes.object.isRequired };
