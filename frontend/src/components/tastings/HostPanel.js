import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ArrowRight } from 'lucide-react';
import Icon from '../Icon';
import ConfirmModal from '../ConfirmModal';
import DeleteTasting from './DeleteTasting';
import FaultyGlasses from './FaultyGlasses';
import FlightEditor from './FlightEditor';
import { GridCard } from './GridSetup';
import PeoplePanel from './PeoplePanel';
import PaperPanel from './PaperPanel';
import PriceSetting from './PriceSetting';
import CostPanel from './TastingCost';
import { WaitingAtTheEnd } from './TastingSeats';
import WriteupCard from './WriteupCard';
import { useAuth } from '../../contexts/AuthContext';
import { closeTasting, revealTasting } from '../../api/tastings';
import { formatDay } from '../../utils/appLocale';
import { asksForPrice, faultyText, isRanked, wineLine } from '../../config/tastings';

/**
 * What the key holder needs to prepare the bottles. The host of a blind
 * tasting sees which letter goes on which wine; the host of a split tasting
 * sees the order to number the bags in; the helper sees their side of it
 * (the wines by letter, or the card from bag number to letter). The helper has no
 * tab of their own for it: it stands above the glass they score, where others can
 * see their phone, so their wines by letter are folded until they open them.
 */
export function KeyCard({ tasting }) {
  const { t } = useTranslation();
  if (tasting.status !== 'running' || tasting.mode === 'open') return null;
  if (tasting.card) {
    return (
      <div className="tasting-key">
        <h2>{t('tastings.key.cardTitle', 'Your card')}</h2>
        <p className="help-text">{t('tastings.key.cardHelp', 'The host has numbered the bags. Write each bag\'s letter on it, and keep this card to yourself.')}</p>
        <ul className="tasting-key-rows">
          {tasting.card.map((row) => (
            <li key={row.bag}><span>{t('tastings.key.bag', { n: row.bag, defaultValue: 'Bag {{n}}' })}</span><Icon icon={ArrowRight} size="sm" className="tasting-key-arrow" /><strong>{row.letter}</strong></li>
          ))}
        </ul>
      </div>
    );
  }
  if (tasting.me.role === 'host' && tasting.keyHolder === 'split') {
    return (
      <div className="tasting-key">
        <h2>{t('tastings.key.bagsTitle', 'Number the bags')}</h2>
        <p className="help-text">{t('tastings.key.bagsHelp', 'Bag the bottles and number them in this order. Your helper then turns each number into a letter, so you taste blind too.')}</p>
        <ul className="tasting-key-rows">
          {(tasting.flight || []).filter((row) => !row.revealed).map((row) => (
            <li key={row.id}><strong>{row.bag}</strong><Icon icon={ArrowRight} size="sm" className="tasting-key-arrow" /><span>{wineLine(row.wine)}</span></li>
          ))}
        </ul>
      </div>
    );
  }
  if (!tasting.me.holdsKey) return null;
  const rows = (tasting.glasses || []).filter((g) => !g.revealed && g.wine);
  if (!rows.length) return null;
  const title = t('tastings.key.keyTitle', 'The key');
  const key = (
    <>
      <p className="help-text">{t('tastings.key.keyHelp', 'Write each letter on its bottle or bag. Only you can see this.')}</p>
      <ul className="tasting-key-rows">
        {rows.map((g) => (
          <li key={g.letter}><strong>{g.letter}</strong><Icon icon={ArrowRight} size="sm" className="tasting-key-arrow" /><span>{wineLine(g.wine)}</span></li>
        ))}
      </ul>
    </>
  );
  return tasting.me.role === 'host'
    ? <div className="tasting-key"><h2>{title}</h2>{key}</div>
    : <details className="tasting-card tasting-mine"><summary>{title}</summary>{key}</details>;
}
KeyCard.propTypes = { tasting: PropTypes.object.isRequired };

/**
 * A list in a question that gets shorter while the question stands there. It
 * keeps the room it opened with, so the buttons below stay where they are: a
 * tap where "Reveal" was a moment ago would land beside the box, which is a no.
 */
function SteadyList({ children }) {
  const list = useRef(null);
  useLayoutEffect(() => { list.current.style.minHeight = `${list.current.offsetHeight}px`; }, []);
  return <span ref={list} className="tasting-confirm-list">{children}</span>;
}
SteadyList.propTypes = { children: PropTypes.node };

/**
 * The cards of the host's side by the stage the tasting is in, the one they need
 * first ahead, and each only while it can do something. While it runs: the reveal
 * and the key to the bottles, whose sheets to type in and who comes, and then what
 * comes up now and then. With the results in: what is left to settle and to put
 * right before the closing. In a closed one what can still be done to it.
 */
const CARDS = {
  running: ['reveal', 'key', 'paper', 'people', 'faulty', 'flight', 'grid', 'cost', 'close'],
  revealed: ['cost', 'faulty', 'flight', 'people', 'close'],
  closed: ['writeup', 'cost', 'people'],
};

/**
 * The host's side of a tasting that has started, card by card (CARDS), and at its
 * foot deleting it. Of what the others have entered it says who is done with a
 * glass, never what they entered. `paper` is what is typed in for the tasters on
 * paper (hooks/usePaperEntries).
 *
 * What a reveal would lock somebody out of is said before it, on the list and
 * in the question: who is not done with a glass by the server's count, and whose
 * sheet is typed in only so far here that it is not saved; and before one that
 * leaves no wine hidden, who still waits for a seat. Nobody is waited for
 * at a glass from a faulty bottle, which is not counted, unless the wines are
 * ranked: an order has to place it. The server's count is as old as the last
 * poll, so a question about a reveal or the closing, which cannot be undone,
 * asks for a new one as it opens (`lookAgain`). It is there at once and waits
 * for nothing: its list follows when the answer is in. What it asks about
 * does not: a wine that turns out to be revealed already (the answer to the
 * first try was lost, or it was revealed on another screen) closes its question,
 * which never becomes one about the next wine.
 */
export default function HostPanel({ tasting, act, by, vocabulary, flavourWords, paper, lookAgain, onDeleted }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  // The reveal the host is being asked to confirm, as it was offered when they
  // pressed its button: { what, label }.
  const [asking, setAsking] = useState(null);
  const [closing, setClosing] = useState(false);
  const askReveal = (option) => { setAsking(option); lookAgain(); };
  const askClosing = () => { setClosing(true); lookAgain(); };
  const glasses = tasting.glasses || [];
  // Wines that are ranked are revealed a flight at a time, never one of a flight alone.
  const ranking = isRanked(tasting);
  const hidden = glasses.filter((g) => !g.revealed);
  const joined = tasting.tasters.filter((taster) => taster.state === 'joined');
  const nameOf = new Map(tasting.tasters.map((taster) => [String(taster.id), taster.name]));
  const unfinished = (taster, glass) => Boolean(taster.paper && paper && paper.unfinished(taster.id, glass.letter));
  const isDone = (taster, glass) => (glass.scoredBy || []).map(String).includes(String(taster.id)) && !unfinished(taster, glass);
  const waitingFor = (glass) => joined
    .filter((taster) => (glass.faulty && !ranking ? unfinished(taster, glass) : !isDone(taster, glass)))
    .map((taster) => nameOf.get(String(taster.id)));

  const next = hidden[0];
  const nextFlight = hidden.length ? Math.min(...hidden.map((g) => g.flight)) : null;
  const inNextFlight = hidden.filter((g) => g.flight === nextFlight);
  const options = [];
  if (next && !ranking) options.push({ key: 'wine', what: { letters: [next.letter] }, label: t('tastings.reveal.wine', { letter: next.letter, defaultValue: 'Reveal wine {{letter}}' }) });
  if (tasting.counts.flights > 1 && inNextFlight.length && inNextFlight.length < hidden.length) {
    options.push({ key: 'flight', what: { flight: nextFlight }, label: t('tastings.reveal.flight', { n: nextFlight, defaultValue: 'Reveal flight {{n}}' }) });
  }
  if (hidden.length > (ranking ? 0 : 1)) options.push({ key: 'end', what: { all: true }, label: t('tastings.reveal.all', 'Reveal all wines') });
  // The step the host chose when setting up leads; the others stay within reach.
  const main = options.find((o) => o.key === tasting.revealStep) || options[options.length - 1];
  const others = options.filter((o) => o !== main);
  // Of what the question is about, the glasses that are hidden as the tasting is now.
  const { letters, flight } = asking ? asking.what : {};
  const asked = asking && tasting.can.reveal ? hidden.filter((g) => (!letters || letters.includes(g.letter)) && (!flight || g.flight === flight)) : [];
  // With none left it is over for good: a bottle that joins that flight late does not bring the question back.
  const settled = Boolean(asking) && !asked.length;
  useEffect(() => { if (settled) setAsking(null); }, [settled]);

  // What locks a score waits for the ones typed in off a sheet and not sent yet.
  const locking = async (request) => {
    if (paper) await paper.flush();
    return act(request());
  };

  // Glass by glass, who is not done with it; and whom it leaves without a seat, where these are all that is hidden.
  const stillToCome = (list) => (
    <SteadyList>
      {list
        .map((g) => ({ letter: g.letter, names: waitingFor(g).join(', ') }))
        .filter((row) => row.names)
        .map(({ letter, names }) => (
          <span key={letter} className="tasting-confirm-line">
            {ranking
              ? `${letter}: ${t('tastings.reveal.waiting', { names, defaultValue: 'Waiting for {{names}}' })}`
              : t('tastings.reveal.notScored', { letter, names, defaultValue: '{{letter}}: not scored yet by {{names}}' })}
          </span>
        ))}
      {list.length === hidden.length && <WaitingAtTheEnd tasting={tasting} />}
    </SteadyList>
  );

  const cards = {
    writeup: tasting.can.writeup && <WriteupCard tasting={tasting} act={act} by={by} lookAgain={lookAgain} />,
    cost: tasting.can.cost && tasting.cost && <CostPanel tasting={tasting} act={act} lookAgain={lookAgain} />,
    reveal: tasting.can.reveal && (
      <div className="tasting-card">
        <h2>{t('tastings.reveal.title', 'Reveal')}</h2>
        {hidden.length > 0 && (
          <ul className="tasting-progress">
            {hidden.map((g) => {
              const waiting = waitingFor(g);
              return (
                <li key={g.letter}>
                  <span className="tasting-progress-letter">{g.letter}</span>
                  <span className="tasting-progress-count">
                    {t('tastings.reveal.scored', { n: joined.filter((taster) => isDone(taster, g)).length, total: joined.length, defaultValue: '{{n}} of {{total}} done' })}
                  </span>
                  {g.faulty && <span className="tasting-tag tasting-tag--faulty">{faultyText(t)}</span>}
                  {waiting.length > 0 && waiting.length < joined.length && (
                    <span className="tasting-progress-waiting">{t('tastings.reveal.waiting', { names: waiting.join(', '), defaultValue: 'Waiting for {{names}}' })}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {main && <button type="button" className="btn btn-primary tasting-wide-btn" onClick={() => askReveal(main)}>{main.label}</button>}
        {others.length > 0 && (
          <div className="tasting-reveal-others">
            {others.map((o) => <button key={o.key} type="button" className="btn btn-secondary btn-small" onClick={() => askReveal(o)}>{o.label}</button>)}
          </div>
        )}
        <p className="help-text">{t('tastings.reveal.help', 'A reveal shows the wine and what everyone thought of it, and locks that.')}</p>
      </div>
    ),
    key: <KeyCard tasting={tasting} />,
    paper: <PaperPanel tasting={tasting} act={act} entries={paper} vocabulary={vocabulary} flavourWords={flavourWords} />,
    // Of a closed tasting a guest can still be taken out, who may have lost the page that lets them, and a group be made.
    people: (tasting.status !== 'closed' || tasting.can.makeGroup || tasting.tasters.some((taster) => taster.guest)) && (
      <div className="tasting-card">
        <h2>{t('tastings.people.title', 'People')}</h2>
        <PeoplePanel tasting={tasting} act={act} lookAgain={lookAgain} />
      </div>
    ),
    faulty: <FaultyGlasses tasting={tasting} act={act} />,
    // With no wine to add any more it is there for the prices, and where the price is guessed the reveal has told them.
    flight: (tasting.can.addWines || !asksForPrice(tasting.guessFields)) && (
      <div className="tasting-card">
        <h2>{t('tastings.flight.title', 'The flight')}</h2>
        {tasting.can.addWines && <p className="help-text">{t('tastings.flight.lateHelp', 'A bottle that turns up late gets the next letter.')}</p>}
        <FlightEditor tasting={tasting} act={act} vocabulary={vocabulary} />
        <PriceSetting tasting={tasting} act={act} />
      </div>
    ),
    grid: <GridCard tasting={tasting} act={act} />,
    close: tasting.can.close && (
      <div className="tasting-card">
        <h2>{t('tastings.close.title', 'Close the tasting')}</h2>
        <p className="help-text">{t('tastings.close.help', 'Closing ends it for good: every wine is revealed, the tasters can enter nothing more, and it stays as a record. Afterwards you can write a page about the evening here.')}</p>
        <button type="button" className="btn btn-secondary" onClick={askClosing}>{t('tastings.close.title', 'Close the tasting')}</button>
      </div>
    ),
  };

  return (
    <section className="tasting-host">
      {CARDS[tasting.status].map((card) => <Fragment key={card}>{cards[card]}</Fragment>)}
      {tasting.guestsDeletedAt && (
        <p className="help-text">{t('tastings.close.guests', { date: formatDay(tasting.guestsDeletedAt), defaultValue: 'The guests\' names and what they entered are deleted on {{date}}. The group\'s results stay.' })}</p>
      )}

      <div className="tasting-leave"><DeleteTasting tasting={tasting} act={act} onDeleted={onDeleted} /></div>

      {asked.length > 0 && (
        <ConfirmModal
          title={asking.label}
          message={(
            <>
              {t('tastings.reveal.confirm', 'What everyone entered is locked from then on. This cannot be undone.')}
              {stillToCome(asked)}
            </>
          )}
          confirmLabel={t('tastings.reveal.yes', 'Reveal')}
          confirmClass="btn btn-primary btn-small"
          onConfirm={async () => { await locking(() => revealTasting(apiFetch, tasting.id, asking.what)); setAsking(null); }}
          onCancel={() => setAsking(null)}
        />
      )}
      {closing && (
        <ConfirmModal
          title={t('tastings.close.title', 'Close the tasting')}
          message={<>{t('tastings.close.confirm', 'Every wine is then revealed and the results are final. This cannot be undone.')}{stillToCome(hidden)}</>}
          confirmLabel={t('tastings.close.yes', 'Close it')}
          confirmClass="btn btn-primary btn-small"
          onConfirm={async () => { await locking(() => closeTasting(apiFetch, tasting.id)); setClosing(false); }}
          onCancel={() => setClosing(false)}
        />
      )}
    </section>
  );
}

HostPanel.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  // Whose what they type is on this device (utils/tastingSession).
  by: PropTypes.string,
  vocabulary: PropTypes.object,
  flavourWords: PropTypes.object,
  paper: PropTypes.object,
  lookAgain: PropTypes.func.isRequired,
  onDeleted: PropTypes.func.isRequired,
};
