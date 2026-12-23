import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { ADD_ON_RIGHTS, BASE_RIGHT, addOnRightText } from '../config/addOnRights';
import AddOnRules from './AddOnRules';

// The fields of an add-on, for registering one and for editing it. The values
// live in BuildAddOnSection, so a dialog closed by accident keeps them. Return
// addresses are one text, an address on each line; toAddOnBody() makes the list.

export const EMPTY_ADD_ON = {
  name: '', purpose: '', operator: '', website: '', privacyUrl: '', contactEmail: '', cost: '',
  runsOn: '', rights: [BASE_RIGHT], redirectUris: '', acceptRules: false,
};

/** The form values of a registered add-on. Where it runs cannot be changed. */
export const formOfAddOn = (addOn) => ({
  name: addOn.name,
  purpose: addOn.purpose,
  operator: addOn.operator,
  website: addOn.website,
  privacyUrl: addOn.privacyUrl,
  contactEmail: addOn.contactEmail,
  cost: addOn.cost,
  rights: addOn.rights,
  redirectUris: addOn.redirectUris.join('\n'),
});

/** What the server gets: trimmed, and what it adds on one line. */
export const toAddOnBody = (values) => ({
  ...values,
  name: values.name.trim(),
  purpose: values.purpose.replace(/\s+/g, ' ').trim(),
  operator: values.operator.trim(),
  website: values.website.trim(),
  privacyUrl: values.privacyUrl.trim(),
  contactEmail: values.contactEmail.trim(),
  cost: values.cost.trim(),
  redirectUris: values.redirectUris.split('\n').map((line) => line.trim()).filter(Boolean),
});

/**
 * The label of a field, by its name in the API. A refusal names the field that
 * way too (`addon_field_invalid`), so BuildAddOnSection words it from here.
 */
export function addOnFieldLabel(t, field) {
  switch (field) {
    case 'name': return t('common.name', 'Name');
    case 'purpose': return t('settings.addOns.purposeLabel', 'What it adds');
    case 'operator': return t('settings.addOns.operatorLabel', 'Who runs it');
    case 'website': return t('settings.addOns.websiteLabel', 'Website');
    case 'privacyUrl': return t('settings.addOns.privacyLabel', 'Privacy policy');
    case 'contactEmail': return t('settings.addOns.emailLabel', 'Contact email');
    case 'cost': return t('settings.addOns.costLabel', 'What it costs');
    case 'runsOn': return t('settings.addOns.runsOnLabel', 'Where it runs');
    case 'rights': return t('settings.addOns.rightsLabel', 'What it may do');
    case 'redirectUris': return t('settings.addOns.redirectLabel', 'Return addresses');
    default: return field;
  }
}

export default function AddOnForm({ values, onChange, registering = false, rulesVersion }) {
  const { t } = useTranslation();
  const formId = useId();
  const id = (field) => `${formId}-${field}`;
  const set = (field, value) => onChange({ ...values, [field]: value });

  const toggleRight = (right) => set('rights', values.rights.includes(right)
    ? values.rights.filter((r) => r !== right)
    : [...values.rights, right]);

  // One labelled field; `input` holds what differs between them.
  const field = (name, { hint, as: Tag = 'input', ...input }) => (
    <div className="form-group">
      <label htmlFor={id(name)}>{addOnFieldLabel(t, name)}</label>
      <Tag
        id={id(name)}
        className="input"
        value={values[name]}
        onChange={(e) => set(name, e.target.value)}
        aria-describedby={hint ? id(`${name}-hint`) : undefined}
        required
        {...input}
      />
      {hint && <p id={id(`${name}-hint`)} className="settings-hint">{hint}</p>}
    </div>
  );

  const runsOnOption = (value, label) => (
    <label className="api-token-scope-option">
      <input type="radio" name={id('runsOn')} checked={values.runsOn === value} onChange={() => set('runsOn', value)} required />
      {' '}{label}
    </label>
  );

  return (
    <>
      <p className="settings-hint">
        {t('settings.addOns.whoSees', 'Members can see what you fill in here, except the contact email. Only Cellarion sees that.')}
      </p>

      {field('name', { type: 'text', minLength: 2, maxLength: 60 })}
      {field('purpose', {
        as: 'textarea', rows: 3, minLength: 10, maxLength: 200,
        hint: t('settings.addOns.purposeHint', 'One sentence that says what a member gets from it.'),
      })}
      {field('operator', {
        type: 'text', minLength: 2, maxLength: 80,
        hint: t('settings.addOns.operatorHint', 'Your own name, or the name of your company.'),
      })}
      {field('website', { type: 'url', maxLength: 300, placeholder: 'https://' })}
      {field('privacyUrl', { type: 'url', maxLength: 300, placeholder: 'https://' })}
      {/* Never the account's own address unless the builder types it. What keeps a
          browser from filling it in is the user name field in AddOnDialog
          (BuildAddOnSection). */}
      {field('contactEmail', { type: 'email', maxLength: 254, autoComplete: 'off' })}
      {field('cost', {
        type: 'text', maxLength: 120,
        hint: t('settings.addOns.costHint', 'In your own words. "Free" is an answer too.'),
      })}

      {registering && (
        <div className="form-group" role="radiogroup" aria-labelledby={id('runsOn')} aria-describedby={id('runsOn-hint')}>
          <span id={id('runsOn')} className="api-token-scopes-label">{addOnFieldLabel(t, 'runsOn')}</span>
          {runsOnOption('server', t('settings.addOns.runsOnServer', 'On a server'))}
          {runsOnOption('device', t('settings.addOns.runsOnDevice', 'In a phone or desktop app, with no server of its own'))}
          <p id={id('runsOn-hint')} className="settings-hint">
            {t('settings.addOns.runsOnHint', 'You cannot change this later. An add-on on a server also gets a secret. A web page without a server cannot connect.')}
          </p>
        </div>
      )}

      <div className="form-group" role="group" aria-labelledby={id('rights')} aria-describedby={id('rights-hint')}>
        <span id={id('rights')} className="api-token-scopes-label">{addOnFieldLabel(t, 'rights')}</span>
        <p id={id('rights-hint')} className="settings-hint">
          {registering
            ? t('settings.addOns.rightsHint', 'Members read these words before they connect. Choose only what your add-on needs.')
            : t('settings.addOns.rightsEditHint', 'What you take away ends at once for everyone who has connected. What you add starts for each member when they connect again.')}
        </p>
        {ADD_ON_RIGHTS.map((right) => {
          const { label, hint } = addOnRightText(t, right);
          return (
            <div key={right}>
              <label className="api-token-scope-option">
                <input
                  type="checkbox"
                  checked={right === BASE_RIGHT || values.rights.includes(right)}
                  disabled={right === BASE_RIGHT}
                  onChange={() => toggleRight(right)}
                  aria-describedby={id(right)}
                />
                {' '}{label}
              </label>
              <p id={id(right)} className="settings-hint">{hint}</p>
            </div>
          );
        })}
      </div>

      {field('redirectUris', {
        as: 'textarea', rows: 3, placeholder: 'https://example.com/callback', autoCapitalize: 'none', spellCheck: false,
        hint: t('settings.addOns.redirectHint', 'Where members are sent when they have connected your add-on. Put each address on its own line.'),
      })}

      {registering && (
        <>
          <AddOnRules version={rulesVersion} />
          <div className="form-group">
            <label className="api-token-scope-option">
              <input type="checkbox" checked={values.acceptRules} onChange={(e) => set('acceptRules', e.target.checked)} required />
              {' '}{t('settings.addOns.acceptRules', 'I accept the add-on rules')}
            </label>
          </div>
        </>
      )}
    </>
  );
}
