import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import Icon from '../../components/Icon';
import ActionNotice from '../../components/ActionNotice';
import ConfirmModal from '../../components/ConfirmModal';
import LoadError from '../../components/LoadError';
import NewTasting from '../../components/tastings/NewTasting';
import SavedField from '../../components/tastings/SavedField';
import GroupPeople from '../../components/tastings/GroupPeople';
import { BestGuessers, BestWines, GroupTastings } from '../../components/tastings/GroupHistory';
import { UnsentForms, useUnsentForms } from '../../hooks/useUnsentForms';
import { useAuth } from '../../contexts/AuthContext';
import { useFeature } from '../../utils/featureFlags';
import { createTasting, takeTastingSeat } from '../../api/tastings';
import {
  deleteTastingGroup, getTastingGroup, handOverTastingGroup, inviteToTastingGroup, leaveTastingGroup, removeTastingGroupMember, renameTastingGroup,
  respondToTastingGroup,
} from '../../api/tastingGroups';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { onSignOut } from '../../utils/signedOut';
import { LIMITS } from '../../config/tastings';
import './Tastings.css';

/**
 * A tasting group: members who meet again and again, one of whom organises it.
 * Any member starts the next evening here; the page shows the ones there were,
 * with what won, and the tables made of them. Somebody who is invited sees what
 * it means to be in it, and Join and Decline, and nothing else.
 *
 * Not behind the `tastings` flag: an invited member opens it from the
 * notification whether or not they see the menu entry. The flag decides who is
 * offered to start a tasting.
 */
export default function TastingGroup() {
  const { id } = useParams();
  return <GroupPage key={id} id={id} />;
}

function GroupPage({ id }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const navigate = useNavigate();
  const canHost = useFeature('tastings');
  const [group, setGroup] = useState(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  // Why the group cannot be shown at all, or null; `closed` is a server without tastings.
  const [gone, setGone] = useState(null);
  const [notice, setNotice] = useState('');
  // The question that is open: { what: 'remove' | 'handOver' | 'leave' | 'delete', member }.
  const [asking, setAsking] = useState(null);
  const seq = useRef(0);

  // The newest answer counts; one that comes after the page is gone changes nothing.
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await getTastingGroup(apiFetch, id, { page });
      const body = await res.json().catch(() => null);
      if (mine !== seq.current) return;
      if (res.status === 404) { setGone({ closed: !(body && body.code), why: messageForResponse(res, body, null, t) }); return; }
      if (!res.ok) { setError(messageForResponse(res, body, null, t)); return; }
      setError('');
      setGroup(body.group);
    } catch (err) {
      if (mine === seq.current) setError(friendlyError(err, t));
    }
  }, [apiFetch, id, page, t]);
  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  // Run a request and say why when it is refused. Resolves like TastingRoom's
  // act: to the answer's body, to null when the server said no, and to false
  // when nothing was settled, which a form that is `kept` sends again.
  const act = useCallback(async (call, { kept = false } = {}) => {
    if (!kept) setNotice('');
    try {
      const res = await call;
      const body = await res.json().catch(() => null);
      if (res.ok) return body || {};
      const unsettled = res.status === 401 || res.status === 429 || res.status >= 500;
      if (!(kept && unsettled)) setNotice(messageForResponse(res, body, null, t));
      return unsettled ? false : null;
    } catch (err) {
      if (!kept) setNotice(friendlyError(err, t));
      return false;
    }
  }, [t]);
  const latest = useRef(load);
  latest.current = load;
  const changes = useRef(0);
  // The same for what changes the group. The answer to a change is the group as
  // it is now, with the newest page of its history: it is shown, and not asked
  // for a second time. It is read again after a no, where another page is open,
  // and where something was asked for since, whose answer may be the newer one.
  const change = useCallback(async (call, options) => {
    const asked = seq.current;
    const mine = ++changes.current;
    const body = await act(call, options);
    if (body === false) return body;
    if (body && body.group && page === 1 && asked === seq.current && mine === changes.current) {
      seq.current += 1;
      setError('');
      setGroup(body.group);
    } else {
      await latest.current();
    }
    return body;
  }, [act, page]);

  const forms = useUnsentForms(user ? String(user.id || user._id) : null, id);
  const { discard } = forms;
  useEffect(() => { if (gone) discard(); }, [gone, discard]);
  useEffect(() => onSignOut(discard), [discard]);

  // A question is about the group as it was drawn some time ago, so it asks for
  // it again as it opens, and closes when there is nothing left to ask: the
  // member has gone, or the group is somebody else's to run.
  const ask = (what, member = null) => { setAsking({ what, member }); load(); };
  const about = asking && asking.member && group ? group.members.find((member) => member.id === asking.member.id && member.state === asking.member.state) : null;
  const stands = Boolean(asking && group && group.can[asking.what] && (!asking.member || about));
  useEffect(() => { if (asking && !stands) setAsking(null); }, [asking, stands]);

  const back = <Link to="/tastings" className="back-link"><Icon icon={ChevronLeft} /> {t('tastings.all', 'All tastings')}</Link>;
  if (gone && gone.closed) return <Navigate to="/tastings" replace />;
  if (gone || !group) {
    return (
      <div className="tastings-page">
        {back}
        {gone && <p className="empty-state">{gone.why}</p>}
        {!gone && (error ? <LoadError message={error} onRetry={() => { setError(''); load(); }} /> : <p className="loading">{t('common.loading', 'Loading…')}</p>)}
      </div>
    );
  }

  const joined = group.me.state === 'joined';
  const respond = async (accept) => {
    if (accept) { await change(respondToTastingGroup(apiFetch, id, true)); return; }
    const body = await act(respondToTastingGroup(apiFetch, id, false));
    if (body) navigate('/tastings');
    else if (body === null) await load();
  };
  const start = async (evening) => {
    const body = await act(createTasting(apiFetch, { group: id, ...evening }));
    if (body && body.tasting) navigate(`/tastings/${body.tasting.id}`);
  };
  const join = async (row) => {
    const body = await act(takeTastingSeat(apiFetch, row.id));
    if (body) navigate(`/tastings/${row.id}`);
    else if (body === null) await load();
  };
  // Out of the group, or the group gone: this page has nothing to show any more.
  const leaveFor = async (call) => {
    const body = await act(call);
    setAsking(null);
    if (body) navigate('/tastings');
    else if (body === null) await load();
  };
  const confirmed = async (call) => { await change(call); setAsking(null); };
  const nameOf = (member) => member.name || t('tastings.people.formerMember', 'Former member');
  // A name typed without a space breaks at the edge of the dialog it is said in.
  const said = (text) => <span className="tasting-breaks">{text}</span>;

  return (
    <UnsentForms.Provider value={forms}>
      <div className="tastings-page tasting-group">
        {back}
        <header className="tasting-head">
          <h1 className={group.can.rename ? 'tasting-sr' : undefined}>{group.name}</h1>
          {group.can.rename && (
            <SavedField
              name="name"
              label={t('tastings.setup.name', 'Name')}
              stored={group.name}
              maxLength={LIMITS.groupName}
              required
              onSave={(name) => change(renameTastingGroup(apiFetch, id, name), { kept: true })}
            />
          )}
          <p className="tasting-head-meta">
            <span>{t('tastings.groups.memberCount', { count: group.counts.members, defaultValue: '{{count}} members' })}</span>
            <span>{t('tastings.groups.tastingCount', { count: group.counts.tastings, defaultValue: '{{count}} tastings' })}</span>
          </p>
        </header>
        {error && <LoadError message={error} onRetry={() => { setError(''); load(); }} />}

        {!joined && (
          <div className="tasting-card">
            <p className="tasting-breaks">
              {t('tastings.groups.invited', {
                name: group.owner.name,
                defaultValue: '{{name}} invites you to this group. Its members are invited to its tastings and see its history: who took part, the winning wines and each member\'s points in the guessing game.',
              })}
            </p>
            <div className="tasting-ask-actions">
              <button type="button" className="btn btn-primary" onClick={() => respond(true)}>{t('tastings.lobby.accept', 'Join')}</button>
              {group.can.decline && <button type="button" className="btn btn-secondary" onClick={() => respond(false)}>{t('tastings.lobby.decline', 'Decline')}</button>}
            </div>
          </div>
        )}

        {joined && (
          <>
            {group.can.startTasting && canHost && (
              <NewTasting
                suggested={group.nextName}
                help={t('tastings.groups.newHelp', 'Every member is invited, and the tasting starts with the settings of the group\'s last one.')}
                onStart={start}
              />
            )}
            <GroupTastings history={group.history} onJoin={join} onPage={setPage} />
            <BestWines best={group.best} />
            <BestGuessers guessers={group.guessers} />
            <GroupPeople group={group} onInvite={(member) => change(inviteToTastingGroup(apiFetch, id, [member._id]))} onAsk={ask} />
            <div className="tasting-leave">
              {group.can.leave && <button type="button" className="tasting-link-btn" onClick={() => ask('leave')}>{t('tastings.groups.leave', 'Leave this group')}</button>}
              {group.can.delete && <button type="button" className="tasting-link-btn tasting-danger-link" onClick={() => ask('delete')}>{t('tastings.groups.delete', 'Delete this group')}</button>}
            </div>
          </>
        )}

        {stands && asking.what === 'remove' && (
          <ConfirmModal
            title={said(t('tastings.people.remove', { name: nameOf(about), defaultValue: 'Remove {{name}}' }))}
            message={said(t('tastings.groups.removeConfirm', { name: nameOf(about), defaultValue: '{{name}} is taken out of the group. The tastings they were in are not changed.' }))}
            confirmLabel={t('tastings.people.removeYes', 'Remove')}
            onConfirm={() => confirmed(removeTastingGroupMember(apiFetch, id, about.id))}
            onCancel={() => setAsking(null)}
          />
        )}
        {stands && asking.what === 'handOver' && (
          <ConfirmModal
            title={t('tastings.groups.makeOrganiser', 'Make organiser')}
            message={said(t('tastings.groups.makeOrganiserConfirm', { name: nameOf(about), defaultValue: '{{name}} takes over the group and decides who is in it. You stay as a member.' }))}
            confirmLabel={t('tastings.groups.makeOrganiser', 'Make organiser')}
            confirmClass="btn btn-primary btn-small"
            onConfirm={() => confirmed(handOverTastingGroup(apiFetch, id, about.id))}
            onCancel={() => setAsking(null)}
          />
        )}
        {stands && asking.what === 'leave' && (
          <ConfirmModal
            title={t('tastings.groups.leave', 'Leave this group')}
            message={t('tastings.groups.leaveConfirm', 'You are no longer invited to its tastings and no longer see its history. The tastings you were in stay in your list.')}
            confirmLabel={t('tastings.leaveYes', 'Leave')}
            onConfirm={() => leaveFor(leaveTastingGroup(apiFetch, id))}
            onCancel={() => setAsking(null)}
          />
        )}
        {stands && asking.what === 'delete' && (
          <ConfirmModal
            title={t('tastings.groups.delete', 'Delete this group')}
            message={t('tastings.groups.deleteConfirm', 'The group is deleted for every member. Its tastings stay, each with its own people and results.')}
            confirmText={group.name}
            onConfirm={() => leaveFor(deleteTastingGroup(apiFetch, id))}
            onCancel={() => setAsking(null)}
          />
        )}
        <ActionNotice message={notice} onDismiss={() => setNotice('')} />
      </div>
    </UnsentForms.Provider>
  );
}
GroupPage.propTypes = { id: PropTypes.string.isRequired };
