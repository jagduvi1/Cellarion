import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { respondToTasting } from '../../api/tastings';
import { scaleLabel } from '../../utils/ratingUtils';
import { asksForFlavours, flavoursAskedText, gridFieldsOf, isRanked, lineupLine, rankedAtRevealText, shownAtRevealText } from '../../config/tastings';
import { GridFields } from './GridSetup';
import YourBottle from './YourBottle';

/** What a mode means for someone tasting, in one sentence. */
function modeForTaster(t, mode) {
  if (mode === 'open') return t('tastings.lobby.modeOpen', 'An open tasting: you see which wine is in each glass.');
  if (mode === 'semi_blind') return t('tastings.lobby.modeSemi', 'A semi-blind tasting: you know which wines are poured, not which glass is which.');
  return t('tastings.lobby.modeBlind', 'A blind tasting: you see only letters until the host reveals the wines.');
}

/**
 * Before the tasting starts, for everyone but the host: an invitation to
 * answer, then what to expect and who is coming. The page updates by itself
 * when the host starts. It says before anyone writes that a score and a note
 * are shown to the whole table at the reveal, and with a tasting grid, or where
 * they name flavours, that all they enter is. Where each taster brings a
 * bottle an invitation says so, and once it is accepted this is where they say
 * which.
 */
export default function TastingLobby({ tasting, session, act, onDeclined, vocabulary }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const invited = tasting.me.state === 'invited';
  const others = tasting.tasters.filter((taster) => !taster.me && taster.state === 'joined');
  const gridded = gridFieldsOf(tasting).length > 0;
  const flavoured = asksForFlavours(tasting);

  return (
    <div className="tasting-lobby">
      {invited && (
        <div className="tasting-ask">
          <p className="tasting-ask-title">{t('tastings.lobby.invited', { host: tasting.host.name, defaultValue: '{{host}} invites you to this tasting.' })}</p>
          <div className="tasting-ask-actions">
            <button type="button" className="btn btn-primary" onClick={() => act(respondToTasting(apiFetch, tasting.id, true))}>{t('tastings.lobby.accept', 'Join')}</button>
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

      <div className="tasting-card">
        {tasting.theme && <p className="tasting-theme">{tasting.theme}</p>}
        <p>{modeForTaster(t, tasting.mode)}</p>
        <p className="help-text">
          {isRanked(tasting) ? rankedAtRevealText(t) : tasting.ownScale
            ? t('tastings.lobby.ownScale', 'Score on the scale you are used to. Your score and note for a wine are shown to everyone in the tasting when the host reveals it.')
            : t('tastings.lobby.scale', { scale: scaleLabel(tasting.scale, t), defaultValue: 'Scored on: {{scale}}. Your score and note for a wine are shown to everyone in the tasting when the host reveals it.' })}
        </p>
        {gridded && (
          <div className="tasting-grid-asked">
            <span>{t('tastings.grid.title', 'Tasting grid')}</span>
            <GridFields tasting={tasting} />
          </div>
        )}
        {flavoured && <p>{flavoursAskedText(t)}</p>}
        {(gridded || flavoured) && <p className="help-text">{shownAtRevealText(t)}</p>}
        {invited && tasting.bring && <p>{t('tastings.setup.bring', 'Each taster brings a bottle')}</p>}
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

      {!invited && tasting.bring && <YourBottle tasting={tasting} session={session} act={act} vocabulary={vocabulary} />}

      {!invited && (
        <div className="tasting-card">
          <h2>{t('tastings.people.title', 'People')}</h2>
          <p className="tasting-breaks">{[tasting.host.name, ...others.filter((taster) => taster.role !== 'host').map((taster) => taster.name)].filter(Boolean).join(', ')}</p>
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
