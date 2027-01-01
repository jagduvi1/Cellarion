import { Fragment } from 'react';
import PropTypes from 'prop-types';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { respondToTasting } from '../../api/tastings';
import { scaleLabel } from '../../utils/ratingUtils';
import {
  asksForFlavours, flavoursAskedText, gridFieldsOf, guessFieldText, isRanked, joinWaitingText, lineupLine, rankedAtRevealText, seatsFullText, seatsTakenText, shownAtRevealText,
} from '../../config/tastings';
import { GridFields } from './GridSetup';
import YourBottle from './YourBottle';

/** What a mode means for someone tasting, in one sentence. */
function modeForTaster(t, mode) {
  if (mode === 'open') return t('tastings.lobby.modeOpen', 'An open tasting: you see which wine is in each glass.');
  if (mode === 'semi_blind') return t('tastings.lobby.modeSemi', 'A semi-blind tasting: you know which wines are poured, not which glass is which.');
  return t('tastings.lobby.modeBlind', 'A blind tasting: you see only letters until the host reveals the wines.');
}

/**
 * Where somebody stands in the line for a seat. Nobody can notify a guest, so
 * they are told to look again, and offered to sign in: an account is notified,
 * and their place moves to it (pages/tastings/TastingGuest).
 */
function InLine({ tasting, guest }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const location = useLocation();
  return (
    <div className="tasting-ask tasting-ask--quiet">
      <p className="tasting-ask-title" role="status">{t('tastings.seats.place', { n: tasting.me.place, defaultValue: 'You are number {{n}} on the waiting list. This page shows it when a seat is yours.' })}</p>
      {guest && <p className="tasting-ask-text">{t('tastings.seats.placeGuest', 'Nobody can notify a guest, so open this page again before the evening.')}</p>}
      {guest && !user && (
        <p className="tasting-ask-text">
          {t('tastings.join.haveAccount', 'Have a Cellarion account?')}{' '}
          <Link to="/login" state={{ from: location.pathname }}>{t('tastings.join.signIn', 'Sign in to join with it')}</Link>
        </p>
      )}
    </div>
  );
}
InLine.propTypes = { tasting: PropTypes.object.isRequired, guest: PropTypes.bool.isRequired };

/**
 * Before the tasting starts, for everyone but the host, and for whoever has no
 * seat at any stage: an invitation to answer (as long as a yes would let them in:
 * once every wine is revealed it says that instead), or a place in the line for a seat, then what
 * to expect and, for somebody seated, who is coming, they themselves in bold
 * under the name the others read. The page updates by itself when the host
 * starts, and when a seat is theirs. It says before anyone writes that a score
 * and a note are shown to the whole table at the reveal, and with a tasting grid,
 * or where they name flavours, that all they enter is. Where each taster brings a
 * bottle an invitation says so, and once it is accepted this is where they say
 * which.
 */
export default function TastingLobby({ tasting, session, act, onDeclined, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const joined = tasting.me.state === 'joined';
  const queues = tasting.me.offer === 'waiting';
  // A free seat is not for them where others wait for it: the count would deny what is said below it.
  const counted = Boolean(tasting.seats) && !(queues && tasting.counts.tasters < tasting.seats);
  const people = [
    { id: 'host', name: tasting.host.name },
    ...tasting.tasters.filter((taster) => taster.state === 'joined' && taster.role !== 'host'),
  ].filter((person) => person.name);
  // A helper who holds the key knows the wines, and is asked for no guess (backend services/tastingGuessTable).
  const guessed = tasting.me.role === 'helper' && tasting.keyHolder === 'helper' ? [] : tasting.guessFields;
  const gridded = gridFieldsOf(tasting).length > 0;
  const flavoured = asksForFlavours(tasting);

  // An invitation that has run out: how the evening would go is nothing to them any more.
  if (tasting.me.state === 'invited' && !tasting.can.respond) {
    return <p className="empty-state">{t('errors.codes.tasting_not_running', 'The tasting is not running.')}</p>;
  }

  return (
    <div className="tasting-lobby">
      {tasting.can.respond && (
        <div className="tasting-ask">
          <p className="tasting-ask-title">{t('tastings.lobby.invited', { host: tasting.host.name, defaultValue: '{{host}} invites you to this tasting.' })}</p>
          {counted && <p className="tasting-ask-text">{seatsTakenText(t, tasting)}</p>}
          {queues && <p className="tasting-ask-text">{seatsFullText(t)}</p>}
          <div className="tasting-ask-actions">
            <button type="button" className="btn btn-primary" onClick={() => act(respondToTasting(apiFetch, tasting.id, true))}>{queues ? joinWaitingText(t) : t('tastings.lobby.accept', 'Join')}</button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={async () => { const body = await act(respondToTasting(apiFetch, tasting.id, false)); if (body) onDeclined(); }}
            >
              {t('tastings.lobby.decline', 'Decline')}
            </button>
          </div>
        </div>
      )}
      {tasting.me.state === 'waiting' && <InLine tasting={tasting} guest={session.guest} />}

      <div className="tasting-card">
        {tasting.theme && <p className="tasting-theme">{tasting.theme}</p>}
        <p>{modeForTaster(t, tasting.mode)}</p>
        <p className="help-text">
          {isRanked(tasting) ? rankedAtRevealText(t) : tasting.ownScale
            ? t('tastings.lobby.ownScale', 'Score on the scale you are used to. Your score and note for a wine are shown to everyone in the tasting when the host reveals it.')
            : t('tastings.lobby.scale', { scale: scaleLabel(tasting.scale, t), defaultValue: 'Scored on: {{scale}}. Your score and note for a wine are shown to everyone in the tasting when the host reveals it.' })}
        </p>
        {guessed.length > 0 && <p>{t('tastings.guess.yours', 'Your guess')}: {guessed.map(({ field }) => guessFieldText(t, field)).join(', ')}</p>}
        {gridded && (
          <div className="tasting-grid-asked">
            <span>{t('tastings.grid.title', 'Tasting grid')}</span>
            <GridFields tasting={tasting} />
          </div>
        )}
        {flavoured && <p>{flavoursAskedText(t)}</p>}
        {(gridded || flavoured) && <p className="help-text">{shownAtRevealText(t)}</p>}
        {!joined && tasting.bring && <p>{t('tastings.setup.bring', 'Each taster brings a bottle')}</p>}
        {tasting.flight && tasting.flight.length > 0 ? (
          <>
            <h2>{tasting.mode === 'open' ? t('tastings.flight.title', 'The flight') : t('tastings.lobby.lineup', 'The wines, in no particular order')}</h2>
            <ul className="tasting-lineup">
              {tasting.flight.map((row, i) => <li key={i}>{lineupLine(row)}</li>)}
            </ul>
          </>
        ) : (
          <p>{t('tastings.wineCount', { count: tasting.counts.wines, defaultValue: '{{count}} wines' })}</p>
        )}
      </div>

      {joined && tasting.bring && <YourBottle tasting={tasting} session={session} act={act} vocabulary={vocabulary} />}

      {joined && (
        <div className="tasting-card">
          <h2>{t('tastings.people.title', 'People')}</h2>
          <p className="tasting-breaks">
            {people.map(({ id, name, me }, i) => <Fragment key={id}>{i > 0 && ', '}{me ? <strong>{name}</strong> : name}</Fragment>)}
          </p>
          {tasting.seats && <p>{seatsTakenText(t, tasting)}</p>}
          {tasting.status === 'planned' && (
            <p className="help-text" role="status">{t('tastings.lobby.waiting', 'The host has not started yet. This page updates by itself when they do.')}</p>
          )}
        </div>
      )}
    </div>
  );
}

TastingLobby.propTypes = {
  tasting: PropTypes.object.isRequired,
  session: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  onDeclined: PropTypes.func.isRequired,
  vocabulary: PropTypes.object,
};
