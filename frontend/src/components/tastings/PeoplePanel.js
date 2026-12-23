import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import ConfirmModal from '../ConfirmModal';
import { useAuth } from '../../contexts/AuthContext';
import { searchFriends } from '../../api/recommendations';
import { searchUsers } from '../../api/profiles';
import {
  inviteToTasting, removeTaster, setTastingHelper, setTastingJoinLink, getTastingJoinQr,
} from '../../api/tastings';
import { needsHelper as asksForHelper } from '../../config/tastings';
import { SeatsSetting, WaitingList } from './TastingSeats';

const SEARCH_AFTER_MS = 250;

/** The host's link for people to join by, with its QR code for the table. */
function JoinLink({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [qr, setQr] = useState(null);
  const [copied, setCopied] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const { open, code } = tasting.join;
  const url = open && code ? `${window.location.origin}/tastings/join/${code}` : '';

  // A QR code is of one link: a new or closed link empties it, and one that
  // was asked for of the link before never lands under this one.
  const linkNow = useRef(url);
  linkNow.current = url;
  useEffect(() => { setQr(null); setCopied(false); }, [url]);

  const showQr = async () => {
    const asked = url;
    try {
      const res = await getTastingJoinQr(apiFetch, tasting.id);
      const body = res.ok ? await res.json() : null;
      if (body && linkNow.current === asked) setQr(body.dataUrl);
    } catch { /* the link itself is still on screen */ }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch { /* the address can still be selected by hand */ }
  };
  const share = () => navigator.share({ title: tasting.name, url }).catch(() => {});

  return (
    <div className="tasting-join">
      <label className="tasting-switch">
        <input
          type="checkbox"
          checked={open}
          onChange={(e) => act(setTastingJoinLink(apiFetch, tasting.id, { open: e.target.checked }), { join: { ...tasting.join, open: e.target.checked } })}
        />
        <span>{t('tastings.people.linkOn', 'Let people join by link or QR code')}</span>
      </label>
      <p className="help-text">{t('tastings.people.linkHelp', 'Members join with their account. Anyone else joins as a guest with just a name, no account needed.')}</p>
      {url && (
        <>
          <input className="input tasting-join-url" type="text" readOnly value={url} onFocus={(e) => e.target.select()} aria-label={t('tastings.people.link', 'Join link')} />
          <div className="tasting-join-actions">
            <button type="button" className="btn btn-secondary btn-small" onClick={copy}>
              {copied ? t('tastings.people.copied', 'Copied') : t('tastings.people.copy', 'Copy link')}
            </button>
            {typeof navigator.share === 'function' && (
              <button type="button" className="btn btn-secondary btn-small" onClick={share}>{t('tastings.people.share', 'Share')}</button>
            )}
            {!qr && <button type="button" className="btn btn-secondary btn-small" onClick={showQr}>{t('tastings.people.showQr', 'Show QR code')}</button>}
            <button type="button" className="tasting-link-btn" onClick={() => setConfirmReset(true)}>{t('tastings.people.newLink', 'Make a new link')}</button>
          </div>
          {qr && <img className="tasting-join-qr" src={qr} alt={t('tastings.people.qrAlt', 'QR code of the join link')} />}
        </>
      )}
      {confirmReset && (
        <ConfirmModal
          title={t('tastings.people.newLink', 'Make a new link')}
          message={t('tastings.people.newLinkConfirm', 'The old link stops working. People who already joined stay in the tasting.')}
          confirmLabel={t('tastings.people.newLink', 'Make a new link')}
          confirmClass="btn btn-primary btn-small"
          onConfirm={async () => { await act(setTastingJoinLink(apiFetch, tasting.id, { open: true, reset: true })); setConfirmReset(false); }}
          onCancel={() => setConfirmReset(false)}
        />
      )}
    </div>
  );
}
JoinLink.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };

/** Find a member to invite: the people the host follows first, then anyone with a public profile. */
function InviteMember({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState([]);
  const seq = useRef(0);
  const inTasting = new Set(tasting.tasters.map((taster) => taster.userId).filter(Boolean));

  useEffect(() => {
    const mine = ++seq.current;
    const q = query.trim();
    if (q.length < 2) { setFound([]); return undefined; }
    const timer = setTimeout(async () => {
      try {
        const [friends, others] = await Promise.all([searchFriends(apiFetch, q), searchUsers(apiFetch, q)]);
        const lists = await Promise.all([friends, others].map((res) => (res.ok ? res.json() : { users: [] })));
        if (mine !== seq.current) return;
        const seen = new Set();
        setFound(lists.flatMap((list) => list.users || []).filter((u) => !seen.has(u._id) && seen.add(u._id)).slice(0, 8));
      } catch {
        if (mine === seq.current) setFound([]);
      }
    }, SEARCH_AFTER_MS);
    // An answer still on its way when the query changes or the panel goes is dropped.
    return () => { clearTimeout(timer); seq.current += 1; };
  }, [query, apiFetch]);

  const invite = async (user) => {
    const body = await act(inviteToTasting(apiFetch, tasting.id, [user._id]));
    if (body) { setQuery(''); setFound([]); }
  };

  return (
    <div className="tasting-invite">
      <label>
        <span>{t('tastings.people.invite', 'Invite a member')}</span>
        <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('tastings.people.invitePlaceholder', 'Name or username')} autoComplete="off" />
      </label>
      {found.length > 0 && (
        <ul className="tasting-invite-found">
          {found.filter((u) => !inTasting.has(u._id)).map((u) => (
            <li key={u._id}>
              <button type="button" onClick={() => invite(u)}>
                <span>{u.displayName || u.username}</span>
                {u.displayName && <span className="tasting-invite-username">@{u.username}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
InviteMember.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };

/**
 * Who is in the tasting, for the host: how many seats there are, the join link,
 * inviting a member, the list with each person's state, and whoever waits for a
 * seat in a list of their own (TastingSeats). In a double-blind tasting the list is
 * also where the helper is chosen, before the start. The join link is
 * offered while the tasting is planned or running: once every wine is
 * revealed the server lets nobody in by it. `lookAgain` asks for the tasting as
 * it is now, before a question about something that is not taken back.
 */
export default function PeoplePanel({ tasting, act, lookAgain }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [removing, setRemoving] = useState(null);
  const needsHelper = asksForHelper(tasting);
  const canChooseHelper = needsHelper && tasting.status === 'planned';

  return (
    <div className="tasting-people">
      {tasting.can.edit && <SeatsSetting tasting={tasting} act={act} lookAgain={lookAgain} />}
      {tasting.can.invite && (tasting.status === 'planned' || tasting.status === 'running') && <JoinLink tasting={tasting} act={act} />}
      {tasting.can.invite && <InviteMember tasting={tasting} act={act} />}

      <ul className="tasting-people-list">
        {tasting.tasters.filter((taster) => taster.state !== 'waiting').map((taster) => (
          <li key={taster.id} className={`tasting-person${taster.state === 'declined' ? ' tasting-person--declined' : ''}`}>
            <span className="tasting-person-name">{taster.name || t('tastings.people.formerMember', 'Former member')}</span>
            {taster.role === 'host' && <span className="tasting-tag">{t('tastings.people.host', 'Host')}</span>}
            {needsHelper && taster.role === 'helper' && <span className="tasting-tag">{t('tastings.people.helper', 'Helper')}</span>}
            {taster.guest && <span className="tasting-tag tasting-tag--quiet">{taster.paper ? t('tastings.people.paper', 'On paper') : t('tastings.people.guest', 'Guest')}</span>}
            {/* A guest gets no notification that a seat is theirs: the host tells them. */}
            {taster.waited && <span className="tasting-tag tasting-tag--quiet">{t('tastings.seats.fromWaiting', 'From the waiting list')}</span>}
            {taster.state === 'invited' && <span className="tasting-tag tasting-tag--quiet">{t('tastings.people.invited', 'Invited')}</span>}
            {taster.state === 'declined' && <span className="tasting-tag tasting-tag--quiet">{t('tastings.people.declined', 'Declined')}</span>}
            {canChooseHelper && taster.role !== 'host' && taster.state !== 'declined' && !taster.paper && (
              <button
                type="button"
                className="tasting-link-btn"
                onClick={() => act(setTastingHelper(apiFetch, tasting.id, taster.role === 'helper' ? null : taster.id))}
              >
                {taster.role === 'helper' ? t('tastings.people.notHelper', 'Not the helper') : t('tastings.people.makeHelper', 'Make helper')}
              </button>
            )}
            {/* A member who said no stays on the list, so they are not asked again: the server keeps that row.
                After the closing a member leaves by themselves. A guest may have lost the page that lets them, and
                somebody on paper never had one: for them the host does it as long as they are listed. */}
            {taster.role !== 'host' && taster.state !== 'declined' && (tasting.can.invite || taster.guest) && (
              <button type="button" className="tasting-icon-btn" onClick={() => setRemoving(taster)} aria-label={t('tastings.people.remove', { name: taster.name, defaultValue: 'Remove {{name}}' })}>
                <Icon icon={X} />
              </button>
            )}
          </li>
        ))}
      </ul>
      <WaitingList tasting={tasting} act={act} onRemove={setRemoving} />
      {needsHelper && tasting.status === 'planned' && !tasting.tasters.some((taster) => taster.role === 'helper') && (
        <p className="alert alert-info">{t('tastings.people.helperNeeded', 'Choose a helper: in a double-blind tasting someone other than you holds the key.')}</p>
      )}

      {removing && (
        <ConfirmModal
          title={t('tastings.people.removeTitle', 'Remove from the tasting?')}
          message={t('tastings.people.removeConfirm', { name: removing.name, defaultValue: '{{name}} leaves the tasting, and what they entered in it is deleted. Before the start, a bottle they were bringing leaves the flight too.' })}
          confirmLabel={t('tastings.people.removeYes', 'Remove')}
          onConfirm={async () => { await act(removeTaster(apiFetch, tasting.id, removing.id)); setRemoving(null); }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}

PeoplePanel.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  lookAgain: PropTypes.func,
};
