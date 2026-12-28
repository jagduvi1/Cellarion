import { useEffect, useId, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import ConfirmModal from '../ConfirmModal';
import SaveState from './SaveState';
import { leaveOnEnter } from './leaveOnEnter';
import { directText, money, paidText, splitText } from './TastingCostShare';
import { useAuth } from '../../contexts/AuthContext';
import useOneChange from '../../hooks/useOneChange';
import { useUnsentForm } from '../../hooks/useUnsentForms';
import useWhenGone from '../../hooks/useWhenGone';
import { setTastingCost } from '../../api/tastings';
import { LIMITS, asksForPrice } from '../../config/tastings';

/** The name the total and its currency are kept under until they have got through: the one form a closed tasting still takes (TastingRoom). */
export const COST_FORM = 'cost';

/**
 * The amount a typed text says: null for none, undefined for one that says no
 * amount there can be. A comma or a point parts the decimals, of which money
 * has two at most, so before three figures either of them parts thousands.
 */
function amountIn(text) {
  const plain = text.replace(/[\s'’]/g, '').replace(/[.,](?=\d{3}(\D|$))/g, '');
  if (!plain) return null;
  if (!/^\d+([.,]\d{1,2})?$/.test(plain)) return undefined;
  const amount = Number(plain.replace(',', '.'));
  return amount > LIMITS.cost ? undefined : amount || null;
}

/** What the wines the host put in cost, those with a price in this currency: a bottle somebody else brought is theirs. */
function sumOfPrices(tasting, currency) {
  const own = (tasting.flight || []).filter((row) => !('broughtBy' in row) && row.answer && row.answer.price > 0 && (row.answer.currency || currency) === currency);
  return Math.round(own.reduce((sum, row) => sum + row.answer.price, 0) * 100) / 100;
}

/**
 * A field that is saved when the host leaves it or presses Enter, and when the results take its place with them still in
 * it: `onSave(text, found)`, with what they found in it. What they left as it was is nothing they said.
 */
function CostField({ value, onSave, className = '', ...input }) {
  const [typing, setTyping] = useState(null);
  const found = useRef(null);
  const save = () => { if (typing !== null && typing !== found.current) onSave(typing, found.current); };
  useWhenGone(save);
  return (
    <input
      {...input}
      className={`input ${className}`}
      type="text"
      autoComplete="off"
      value={typing ?? value}
      onFocus={() => { found.current = value; setTyping(value); }}
      onChange={(e) => setTyping(e.target.value)}
      onBlur={() => { save(); setTyping(null); }}
      onKeyDown={leaveOnEnter}
    />
  );
}
CostField.propTypes = { value: PropTypes.string.isRequired, onSave: PropTypes.func.isRequired, className: PropTypes.string };

/**
 * The host's note of what the evening cost, also once it is closed: one total,
 * who shares it and who has paid. The total and its currency are kept on the
 * phone until they have got through (hooks/useUnsentForms), as one form, so
 * they arrive in the order they were typed. That may be days later, and the
 * total another by then, noted on another screen. So they are kept with what
 * stood in the two fields while they were typed (`shown`), and the server refuses
 * them over anything else.
 *
 * The figures are the server's (backend services/tastingCost): a tick in or
 * out waits for them. "Paid" shows at once, and goes back where it did not get
 * through. The shares of people who have left do not come back once they are
 * taken out, so that asks first, for the tasting as it is now (`lookAgain`), and
 * about as many as there were when it was asked.
 */
export default function CostPanel({ tasting, act, lookAgain }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const id = useId();
  const { cost, status } = tasting;
  const send = (change) => setTastingCost(apiFetch, tasting.id, change);

  const form = useUnsentForm(COST_FORM, (value) => act(send(value), undefined, { kept: true }));
  const { total = cost.total, currency = tasting.currency || user?.preferences?.currency || 'USD' } = form.value || {};
  // Kept with what is still on its way. That may have got through already, only its answer lost, so what it says is one
  // of the values this one was typed over, after those of the tasting. `stood` is the total the host had before them.
  const keep = (change, stood = total) => {
    const onItsWay = form.now() || {};
    const { totals = [], currencies = [] } = onItsWay.shown || {};
    const beside = onItsWay.currency || tasting.currency || null;
    form.put({ ...onItsWay, ...change, shown: { totals: [...new Set([...totals, stood])], currencies: [...new Set([...currencies, beside])] } });
  };
  // An amount brings along the currency beside it where the tasting has none.
  const saveTotal = (next, stood) => {
    if (next === undefined || next === total) return;
    keep({ total: next, ...(tasting.currency || next === null ? {} : { currency }) }, stood);
  };
  const saveCurrency = (text) => {
    const next = text.trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(next) && next !== currency) keep({ currency: next });
  };
  // Where a price was guessed in it, or the closed results show their prices in it, the server keeps the one there is.
  const currencyStands = Boolean(tasting.currency)
    && ((status !== 'planned' && asksForPrice(tasting.guessFields)) || (status === 'closed' && tasting.showPrices));
  const wines = sumOfPrices(tasting, currency);

  const { change } = useOneChange(act);
  const tickIn = (row) => change(() => send({ people: [{ id: row.id, inSplit: !row.inSplit }] }), { waits: true });
  // The "Paid" ticks on their way, by person.
  const [paying, setPaying] = useState({});
  const tickPaid = async (row) => {
    if (row.id in paying) return;
    setPaying((now) => ({ ...now, [row.id]: !row.paid }));
    await act(send({ people: [{ id: row.id, paid: !row.paid }] }));
    setPaying((now) => Object.fromEntries(Object.entries(now).filter(([who]) => who !== String(row.id))));
  };

  // How many shares left behind the host is asked about. With another number of them by now it is another question.
  const [dropping, setDropping] = useState(null);
  const settled = dropping !== null && dropping !== cost.gone;
  useEffect(() => { if (settled) setDropping(null); }, [settled]);

  const title = t('tastings.cost.title', 'Cost of the evening');
  const gone = t('tastings.cost.gone', { n: cost.gone, defaultValue: 'No longer in the tasting: {{n}}' });
  const people = new Map(cost.people.map((row) => [row.id, row]));
  return (
    <div className="tasting-card tasting-cost">
      <h2 id={`${id}title`}>{title}</h2>
      <div className="tasting-cost-amount">
        <CostField value={total === null ? '' : String(total)} onSave={(text, found) => saveTotal(amountIn(text), amountIn(found))} inputMode="decimal" maxLength={12} aria-labelledby={`${id}title`} />
        {currencyStands
          ? <span>{tasting.currency}</span>
          : <CostField value={currency} onSave={saveCurrency} className="tasting-currency" maxLength={3} aria-label={t('tastings.guess.currency', 'Prices are in')} />}
      </div>
      {form.waiting && <SaveState state="waiting" />}
      {wines > 0 && wines !== total && wines <= LIMITS.cost && (
        <button type="button" className="btn btn-secondary tasting-wide-btn" onClick={() => saveTotal(wines)}>
          {t('tastings.cost.fromWines', { amount: money(wines, currency), defaultValue: 'Use the wines\' prices: {{amount}}' })}
        </button>
      )}
      <p className="help-text" id={`${id}help`}>
        {t('tastings.cost.help', 'Split evenly between the people ticked. Each sees their own share once every wine is revealed. Only you see who has paid.')} {directText(t)}
      </p>
      {cost.share !== null && <p className="tasting-cost-split" role="status">{splitText(t, cost, tasting.currency)}</p>}

      <fieldset className="tasting-cost-people" aria-labelledby={`${id}title`} aria-describedby={`${id}help`}>
        {tasting.tasters.filter((taster) => people.has(taster.id)).map((taster) => {
          const row = people.get(taster.id);
          const paid = paying[row.id] ?? row.paid;
          return (
            <div key={taster.id} className="tasting-cost-person">
              <label className="tasting-switch">
                <input type="checkbox" checked={row.inSplit} onChange={() => tickIn(row)} />
                <span id={`${id}${taster.id}`}>{taster.name || t('tastings.people.formerMember', 'Former member')}</span>
              </label>
              {taster.role === 'host' && <span className="tasting-tag">{t('tastings.people.host', 'Host')}</span>}
              {taster.guest && <span className="tasting-tag tasting-tag--quiet">{t('tastings.people.guest', 'Guest')}</span>}
              {cost.total !== null && row.inSplit && (
                <button
                  type="button"
                  id={`${id}${taster.id}paid`}
                  className={`tasting-chip${paid ? ' tasting-chip--on' : ''}`}
                  aria-pressed={paid}
                  aria-labelledby={`${id}${taster.id} ${id}${taster.id}paid`}
                  onClick={() => tickPaid(row)}
                >
                  {paidText(t)}
                </button>
              )}
            </div>
          );
        })}
        {cost.gone > 0 && (
          <div className="tasting-cost-person">
            <span className="tasting-cost-gone">{gone}</span>
            <button type="button" className="tasting-icon-btn" onClick={() => { setDropping(cost.gone); lookAgain(); }} aria-label={t('tastings.people.remove', { name: gone, defaultValue: 'Remove {{name}}' })}>
              <Icon icon={X} />
            </button>
          </div>
        )}
      </fieldset>
      {dropping !== null && !settled && (
        <ConfirmModal
          title={title}
          message={gone}
          confirmLabel={t('tastings.people.removeYes', 'Remove')}
          onConfirm={async () => { await act(send({ gone: 0, shown: { gone: dropping } })); setDropping(null); }}
          onCancel={() => setDropping(null)}
        />
      )}
    </div>
  );
}
CostPanel.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired, lookAgain: PropTypes.func.isRequired };
