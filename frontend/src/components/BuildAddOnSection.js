import { useState, useEffect, useCallback, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { friendlyError, messageForResponse } from '../utils/friendlyError';
import { useFeature } from '../utils/featureFlags';
import { addOnFieldLabel, addOnRightText } from '../config/addOnRights';
import { checkedLabel } from '../config/addOnPlatforms';
import { listAddOns, registerAddOn, updateAddOn, replaceAddOnSecret, removeAddOn } from '../api/addOns';
import LoadError from './LoadError';
import Modal from './Modal';
import SetPasswordNotice from './SetPasswordNotice';
import AddOnForm, { EMPTY_ADD_ON, formOfAddOn, toAddOnBody } from './AddOnForm';
import { AddOnLogo } from './AddOnPageView';
import './BuildAddOnSection.css';

// Build your own add-on (pages/AddOnsBuild): a member registers an app or a service of
// their own, and gets the client id other members connect it with; one that runs on a
// server also gets a secret, shown once. Registering, editing, a new secret and removing
// all ask for the account password, in one kind of dialog (AddOnDialog).

/**
 * The guide's chapter for builders (backend openapi/guide.js). Redoc makes the
 * part after the # from the chapter's heading, so the two change together.
 */
const ADD_ON_GUIDE = '/developers#section/Build-an-add-on';

/** Only while the feature is on for this member: what is not shown must not ask the server for anything. */
export default function BuildAddOnSection() {
  return useFeature('addOns') ? <OwnAddOns /> : null;
}

function CopyButton({ value, labelledBy }) {
  const { t } = useTranslation();
  const id = useId();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch { /* no clipboard: the value is on screen to copy by hand */ }
  };

  // Named after what it copies too: the id and the secret each have one.
  return (
    <button type="button" id={id} className="btn btn-secondary btn-small" aria-labelledby={`${id} ${labelledBy}`} onClick={copy}>
      {copied ? t('settings.bridge.copiedBtn', 'Copied!') : t('settings.bridge.copyBtn', 'Copy')}
    </button>
  );
}

// The id or the secret in a dialog, in full.
function Credential({ label, value }) {
  const labelId = useId();
  return (
    <div className="form-group">
      <span id={labelId} className="add-on-label">{label}</span>
      <code className="add-on-credential">{value}</code>
      <CopyButton value={value} labelledBy={labelId} />
    </div>
  );
}

/**
 * One action on an add-on: what it is about (children), the account password,
 * and the answer. A refusal is shown here with the dialog still open.
 * `send(password)` makes the request and `onSent` runs once it is done; the
 * dialog then closes, or with `showsKeys` stays to show the id and the secret
 * under `sentText`, which only "Done" closes. After a failure `onStale` runs:
 * the server may have done the work, or the list on the page is out of date.
 * The password lives here, so closing forgets it.
 */
function AddOnDialog({ title, submitLabel, busyLabel, danger, wide, showsKeys, sentText, send, onSent, onStale, onClose, children }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const passwordId = useId();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [answer, setAnswer] = useState(null);

  // The button that was pressed loses the focus: it is off while the server
  // works, and gone when the answer takes the form's place. From outside the box
  // the keyboard would reach the page behind it, and another dialog opened there
  // would take the secret away.
  const answerRef = useRef(null);
  const errorRef = useRef(null);
  useEffect(() => { (answerRef.current || errorRef.current)?.focus(); }, [answer, error]);

  // A refusal names a field as the API does; the person knows it by its label.
  const named = (data) => (typeof data?.field === 'string' ? { ...data, field: addOnFieldLabel(t, data.field) } : data);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await send(password);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setError(messageForResponse(res, named(data), undefined, t));
        onStale();
        return;
      }
      setPassword('');
      onSent();
      if (showsKeys) setAnswer(data);
      else onClose();
    } catch (err) {
      setError(friendlyError(err, t));
      onStale();
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (answer) {
    body = (
      <div ref={answerRef} tabIndex={-1} className="add-on-answer">
        {sentText && <p>{sentText}</p>}
        {answer.clientSecret && (
          <p>{t('settings.addOns.secretOnce', 'Copy the secret now. It is not shown again. Keep it on your server, never in an app or on a web page.')}</p>
        )}
        <Credential label={t('settings.addOns.clientId', 'Client id')} value={answer.addOn.clientId} />
        {answer.clientSecret && (
          <Credential label={t('settings.addOns.clientSecret', 'Client secret')} value={answer.clientSecret} />
        )}
        <div className="modal-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>{t('common.done', 'Done')}</button>
        </div>
      </div>
    );
  } else if (user?.hasPassword === false) {
    // Nothing here can be sent without a password, and setting one signs the
    // person out: say so before they fill in a form.
    body = (
      <>
        <SetPasswordNotice />
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{t('common.cancel', 'Cancel')}</button>
        </div>
      </>
    );
  } else {
    body = (
      <form onSubmit={submit}>
        {children}
        {/* Tells a password manager whose password this is. Without it the browser
            takes the text field before it for the user name: the contact email. */}
        <input type="text" autoComplete="username" value={user?.email || ''} readOnly hidden />
        <div className="form-group">
          <label htmlFor={passwordId}>{t('settings.bridge.passwordLabel', 'Confirm with your password')}</label>
          <input
            id={passwordId}
            type="password"
            className="input"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>

        {error && <div className="alert alert-error" role="alert" ref={errorRef} tabIndex={-1}>{error}</div>}

        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            {t('common.cancel', 'Cancel')}
          </button>
          <button type="submit" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
            {busy ? busyLabel : submitLabel}
          </button>
        </div>
      </form>
    );
  }

  const closable = !busy && !answer;
  return (
    <Modal title={title} wide={wide} trapFocus onClose={closable ? onClose : undefined} showClose={closable}>
      {body}
    </Modal>
  );
}

function AddOnRow({ addOn, onAction }) {
  const { t } = useTranslation();
  const idLabel = useId();
  const action = (kind, label, style) => (
    <button type="button" className={`btn ${style} btn-small`} onClick={() => onAction(kind)}>{label}</button>
  );
  const remove = action('remove', t('settings.lightControllers.deleteBtn', 'Remove'), 'btn-danger');

  if (addOn.incomplete) {
    return (
      <li className="card own-add-on">
        <h2>{addOn.name}</h2>
        <p>{t('errors.codes.addon_incomplete', 'This add-on was not removed completely. Remove it again.')}</p>
        <div className="own-add-on-actions">{remove}</div>
      </li>
    );
  }
  return (
    <li className="card own-add-on">
      <div className="own-add-on-head">
        <AddOnLogo addOn={{ name: addOn.name, logoUrl: addOn.page?.logoUrl }} />
        <div>
          <h2>{addOn.name}</h2>
          <p>{addOn.purpose}</p>
        </div>
      </div>
      {addOn.stopped && (
        <p className="alert alert-warning" role="note">
          {t('settings.addOns.stopped', 'Cellarion has stopped this add-on. The reason: {{reason}} Put it right, and write to us on the support page.', { replace: { reason: addOn.stopped.reason } })}
        </p>
      )}
      <dl>
        <dt id={idLabel}>{t('settings.addOns.clientId', 'Client id')}</dt>
        <dd><code>{addOn.clientId}</code> <CopyButton value={addOn.clientId} labelledBy={idLabel} /></dd>
        <dt>{t('addOns.build.membersLabel', 'Members')}</dt>
        <dd>
          {addOn.members.max === null
            ? addOn.members.taken
            : t('addOns.build.members', '{{taken}} of {{max}}, until Cellarion has checked it', addOn.members)}
          {addOn.check.isChecked && <> · {checkedLabel(t, addOn.check.checkedAt)}</>}
          {addOn.check.isShown && !addOn.check.isChecked && <> · {t('addOns.page.soon', 'Coming soon')}</>}
          {addOn.check.state === 'waiting' && <> · {t('addOns.build.step3Waits', 'We are looking at it')}</>}
        </dd>
        <dt>{addOnFieldLabel(t, 'rights')}</dt>
        <dd>{addOn.rights.map((right) => addOnRightText(t, right).label).join(' · ')}</dd>
      </dl>
      <div className="own-add-on-actions">
        <Link to={`/add-ons/build/${addOn.id}`} className="btn btn-primary btn-small">{t('addOns.build.open', 'Its page, and the check')}</Link>
        {action('edit', t('common.edit', 'Edit'), 'btn-secondary')}
        {addOn.runsOn === 'server' && action('secret', t('settings.addOns.newSecretBtn', 'New secret'), 'btn-secondary')}
        {remove}
      </div>
    </li>
  );
}

function OwnAddOns() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();

  const [list, setList] = useState(null); // the server's answer: { addOns, max, rules }
  const [listError, setListError] = useState(null);
  const [dialog, setDialog] = useState(null); // { kind, addOn }: the open one
  // The register form outlives its dialog: closed by accident, it is still
  // filled in the next time. It is emptied once the add-on is registered.
  const [draft, setDraft] = useState(EMPTY_ADD_ON);
  const [edited, setEdited] = useState(null);

  // The latest list request wins; one that answers after a newer one was sent,
  // or after the page is gone, is dropped.
  const listSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++listSeq.current;
    const latest = () => seq === listSeq.current;
    try {
      const res = await listAddOns(apiFetch);
      const data = await res.json().catch(() => null);
      if (!latest()) return;
      if (!res.ok || !data) {
        setListError(messageForResponse(res, data, undefined, t));
        return;
      }
      setList(data);
      setListError(null);
    } catch (err) {
      if (latest()) setListError(friendlyError(err, t));
    }
  }, [apiFetch, t]);

  useEffect(() => {
    load();
    return () => { listSeq.current += 1; };
  }, [load]);

  const open = (kind, addOn) => {
    if (kind === 'edit') setEdited(formOfAddOn(addOn));
    setDialog({ kind, addOn });
  };
  const shared = { onSent: load, onStale: load, onClose: () => setDialog(null) };
  const target = dialog?.addOn;
  const atCap = list !== null && list.addOns.length >= list.max;
  const registerLabel = t('settings.addOns.registerBtn', 'Register add-on');

  return (
    <section>
      <p className="own-add-ons-intro">
        {t('settings.addOns.hint', 'Do you build an app or a service that does something extra with Cellarion? Register it here as an add-on. Members see what it may do and choose for themselves whether to connect it.')}
      </p>

      <div className="own-add-ons-start">
        <button type="button" className="btn btn-primary" onClick={() => open('register')} disabled={list === null || atCap}>
          {registerLabel}
        </button>
        {/* A new tab: a builder reads it with the form beside it, and leaving this page would empty the form. */}
        <a href={ADD_ON_GUIDE} target="_blank" rel="noopener noreferrer">
          {t('settings.addOns.guideLink', 'Read how to build an add-on')}
        </a>
      </div>
      {atCap && (
        <p className="add-on-hint">
          {t('errors.codes.addon_limit', 'An account can have {{max}} add-ons. Remove one to add another.', { max: list.max })}
        </p>
      )}

      {listError && <LoadError message={listError} onRetry={load} />}
      {list?.addOns.length === 0 && <p>{t('settings.addOns.empty', 'You have no add-ons yet.')}</p>}
      {list?.addOns.length > 0 && (
        <ul className="own-add-ons">
          {list.addOns.map((addOn) => (
            <AddOnRow key={addOn.id} addOn={addOn} onAction={(kind) => open(kind, addOn)} />
          ))}
        </ul>
      )}

      {dialog?.kind === 'register' && (
        <AddOnDialog
          {...shared}
          wide
          showsKeys
          title={registerLabel}
          submitLabel={registerLabel}
          busyLabel={t('settings.addOns.registering', 'Registering…')}
          sentText={t('settings.addOns.registered', 'Your add-on is registered. It connects to Cellarion with this client id.')}
          send={(password) => registerAddOn(apiFetch, { ...toAddOnBody(draft), password })}
          onSent={() => { setDraft(EMPTY_ADD_ON); load(); }}
        >
          <AddOnForm registering values={draft} onChange={setDraft} rulesVersion={list.rules.version} />
        </AddOnDialog>
      )}

      {dialog?.kind === 'edit' && (
        <AddOnDialog
          {...shared}
          wide
          title={t('settings.addOns.editTitle', 'Edit add-on')}
          submitLabel={t('common.save', 'Save')}
          busyLabel={t('common.saving', 'Saving…')}
          // Every field, changed or not: saving again then repairs a save that
          // stopped half-way on the server.
          send={(password) => updateAddOn(apiFetch, target.id, { ...toAddOnBody(edited), password })}
        >
          {target.check.isChecked && (
            <p className="alert alert-warning">
              {t('addOns.build.markGoes', 'Cellarion has checked this add-on as it is. With another name, website, privacy policy, return address or person who runs it, or with one more right, it does not count as checked until you ask again.')}
            </p>
          )}
          {target.check.isShown && !target.check.isChecked && (
            <p className="alert alert-warning">
              {t('addOns.build.soonGoes', 'Everybody sees this add-on as coming soon. With another name, website, privacy policy, return address or person who runs it, or with one more right, nobody sees it until you ask again.')}
            </p>
          )}
          <AddOnForm values={edited} onChange={setEdited} />
        </AddOnDialog>
      )}

      {dialog?.kind === 'secret' && (
        <AddOnDialog
          {...shared}
          showsKeys
          title={t('settings.addOns.newSecretBtn', 'New secret')}
          submitLabel={t('settings.addOns.newSecretBtn', 'New secret')}
          busyLabel={t('common.saving', 'Saving…')}
          send={(password) => replaceAddOnSecret(apiFetch, target.id, { password })}
        >
          <p>{t('settings.addOns.secretConfirm', 'Make a new secret for "{{name}}"? The old one stops working at once, so put the new one on your server straight away. Members stay connected.', { name: target.name })}</p>
        </AddOnDialog>
      )}

      {dialog?.kind === 'remove' && (
        <AddOnDialog
          {...shared}
          danger
          title={t('settings.addOns.removeTitle', 'Remove add-on')}
          submitLabel={t('settings.lightControllers.deleteBtn', 'Remove')}
          busyLabel={t('settings.lightControllers.deletingBtn', 'Removing…')}
          send={(password) => removeAddOn(apiFetch, target.id, { password })}
        >
          <p>{t('settings.addOns.removeConfirm', 'Remove "{{name}}"? Everyone who connected it loses the connection at once. This cannot be undone.', { name: target.name })}</p>
        </AddOnDialog>
      )}
    </section>
  );
}
