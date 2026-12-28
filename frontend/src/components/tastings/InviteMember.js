import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { searchFriends } from '../../api/recommendations';
import { searchUsers } from '../../api/profiles';

const SEARCH_AFTER_MS = 250;

/**
 * Find a member to invite, to a tasting or to a group: the people the host
 * follows first, then anyone with a public profile. `taken` holds the account
 * ids that are in already, which are not offered. `suggested` are members to
 * offer while nothing is typed, in the shape a search finds them ({ _id,
 * displayName }). `onInvite(member)` resolves to something true once they are
 * invited, which empties the field.
 */
export default function InviteMember({ taken, onInvite, suggested = [] }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState([]);
  const seq = useRef(0);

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
    if (await onInvite(user)) { setQuery(''); setFound([]); }
  };
  const offered = (query.trim().length < 2 ? suggested : found).filter((u) => !taken.has(u._id));

  return (
    <div className="tasting-invite">
      <label>
        <span>{t('tastings.people.invite', 'Invite a member')}</span>
        <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('tastings.people.invitePlaceholder', 'Name or username')} autoComplete="off" />
      </label>
      {offered.length > 0 && (
        <ul className="tasting-invite-found">
          {offered.map((u) => (
            <li key={u._id}>
              <button type="button" onClick={() => invite(u)}>
                <span>{u.displayName || u.username}</span>
                {u.displayName && u.username && <span className="tasting-invite-username">@{u.username}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
InviteMember.propTypes = { taken: PropTypes.instanceOf(Set).isRequired, onInvite: PropTypes.func.isRequired, suggested: PropTypes.array };
