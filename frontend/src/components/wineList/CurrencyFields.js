import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { CURRENCIES, CURRENCY_OF_SYMBOL, listCurrency } from '../../config/currencies';

/**
 * The currency of a wine list and the symbol it prints beside a price, which a
 * menu may write its own way (CAD as $). They go together: a chosen currency
 * brings its symbol, and a symbol that stands for one currency only brings that.
 *
 * @param {Object} props.currency  the list's currency code
 * @param {string} props.symbol
 * @param {(change: Object) => void} props.onChange  gets what changes in the
 *   list's layout
 */
function CurrencyFields({ currency, symbol, onChange }) {
  const { t } = useTranslation();
  const id = useId();
  const codes = CURRENCIES.includes(currency) ? CURRENCIES : [currency, ...CURRENCIES];
  const changeSymbol = (typed) => {
    const its = CURRENCY_OF_SYMBOL[typed.trim()];
    onChange({ currencySymbol: typed, ...(its ? { currency: its } : {}) });
  };
  return (
    <>
      <div className="form-group">
        <label htmlFor={`${id}-currency`}>{t('common.currency')}</label>
        <select
          id={`${id}-currency`}
          value={currency}
          onChange={(e) => onChange(listCurrency(e.target.value))}
          className="filter-select"
          aria-describedby={`${id}-hint`}
        >
          {codes.map((code) => <option key={code} value={code}>{code}</option>)}
        </select>
        <p id={`${id}-hint`} className="help-text">{t('wineLists.currencyHint')}</p>
      </div>
      <div className="form-group">
        <label htmlFor={`${id}-symbol`}>{t('wineLists.currencySymbol')}</label>
        <input
          id={`${id}-symbol`}
          value={symbol}
          onChange={(e) => changeSymbol(e.target.value)}
          maxLength={5}
          style={{ width: '80px' }}
        />
      </div>
    </>
  );
}

export default CurrencyFields;
