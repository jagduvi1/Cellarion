import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ADD_ON_LANGUAGES } from '../config/addOnLanguages';
import { languageName } from '../utils/blogLanguage';

const PURPOSE_MAX = 200;
const ABOUT_MAX = 2000;

/**
 * The sentence and the longer text of an add-on in more languages, for its builder
 * (pages/AddOnBuilder). `texts` is [{ language, purpose, about }] in the order of the list,
 * as the server answers it; `onChange` gets the whole list again.
 */
export default function AddOnTextsEditor({ texts, onChange }) {
  const { t, i18n } = useTranslation();
  const formId = useId();
  const id = (...parts) => [formId, ...parts].join('-');
  const nameOf = (language) => languageName(language, i18n.language);
  const free = ADD_ON_LANGUAGES.filter((language) => !texts.some((text) => text.language === language));
  const [picked, setPicked] = useState('');
  const next = free.includes(picked) ? picked : free[0];

  const add = () => onChange(ADD_ON_LANGUAGES
    .map((language) => texts.find((text) => text.language === language) || (language === next ? { language, purpose: '', about: '' } : null))
    .filter(Boolean));
  const change = (language, field, value) => onChange(texts.map((text) => (text.language === language ? { ...text, [field]: value } : text)));

  return (
    <div className="form-group" role="group" aria-labelledby={id('title')} aria-describedby={id('hint')}>
      <span id={id('title')} className="add-on-build-label">{t('addOns.build.texts', 'The texts in other languages')}</span>
      <p id={id('hint')} className="add-on-build-hint">
        {t('addOns.build.textsHint', 'Members read them in their own language. In every other language they read the texts above.')}
      </p>
      {texts.map(({ language, purpose, about }) => (
        <div key={language} className="add-on-build-text">
          <label htmlFor={id(language, 'purpose')}>{t('settings.addOns.purposeLabel', 'What it adds')} ({nameOf(language)})</label>
          <input id={id(language, 'purpose')} type="text" className="input" lang={language} maxLength={PURPOSE_MAX} value={purpose} onChange={(e) => change(language, 'purpose', e.target.value)} />
          <label htmlFor={id(language, 'about')}>{t('addOns.build.about', 'More about it')} ({nameOf(language)})</label>
          <textarea id={id(language, 'about')} className="input" lang={language} rows={5} maxLength={ABOUT_MAX} value={about} onChange={(e) => change(language, 'about', e.target.value)} />
          <button type="button" className="btn btn-secondary btn-small" aria-label={`${t('addOns.build.removePicture', 'Remove')} (${nameOf(language)})`} onClick={() => onChange(texts.filter((text) => text.language !== language))}>
            {t('addOns.build.removePicture', 'Remove')}
          </button>
        </div>
      ))}
      {free.length > 0 && (
        <div className="add-on-build-add">
          <select className="input" aria-label={t('addOns.build.addLanguage', 'Add a language')} value={next} onChange={(e) => setPicked(e.target.value)}>
            {free.map((language) => <option key={language} value={language}>{nameOf(language)}</option>)}
          </select>
          <button type="button" className="btn btn-secondary btn-small" onClick={add}>{t('addOns.build.addLanguage', 'Add a language')}</button>
        </div>
      )}
    </div>
  );
}
