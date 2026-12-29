import { useTranslation } from 'react-i18next';

// The first half of "Set up lights" (RackLightsSetup): a slider that lights
// one LED, and the rack's rows, each with the LED behind its first and its
// last place. "First" and "Last" take the slider's LED; the numbers can be
// typed too. Rows 1 and 2 (better also the last) are enough: the server
// guesses the others.

const isLed = Number.isInteger;

export default function RackLightsRows({
  rows, marks, led, maxLed, canEdit, canLight, onLed, onMark, canGuess, guessing, onGuess, guess,
}) {
  const { t } = useTranslation();

  const typed = (raw) => {
    if (raw === '') return undefined;
    const n = Math.round(Number(raw));
    return Number.isFinite(n) ? Math.max(0, Math.min(maxLed, n)) : undefined;
  };

  const warningText = (w) => {
    switch (w.code) {
      case 'last_row_direction':
        return t('rackLights.warnings.lastRowDirection', 'Row {{row}} runs the other way than rows 1 and 2 suggest: check its first and its last LED.', { row: w.row });
      case 'before_first_led':
        return t('rackLights.warnings.beforeFirstLed', 'Some rows would start before the first LED: check rows 1 and 2.');
      case 'past_last_led':
        return t('rackLights.warnings.pastLastLed', 'Some rows would end past the last LED of the strip ({{leds}} LEDs): check the last row.', { leds: w.count });
      default:
        return w.text || '';
    }
  };

  const end = (row, key, value, label, aria) => (
    <span className="rack-lights-row-end">
      <button type="button" className="btn btn-secondary btn-small" onClick={() => onMark(row, key, led)} disabled={!canEdit}>
        {label}
      </button>
      <input
        type="number"
        inputMode="numeric"
        className="rack-lights-num"
        min={0}
        max={maxLed}
        value={isLed(value) ? value : ''}
        onChange={(e) => onMark(row, key, typed(e.target.value))}
        disabled={!canEdit}
        aria-label={aria}
      />
    </span>
  );

  return (
    <>
      <section className="rack-lights-step">
        <h3>{t('rackLights.sliderTitle', 'Find an LED')}</h3>
        <p className="rack-lights-hint">
          {t('rackLights.sliderHint', 'Move the lit LED along the strip until it sits behind the bottle you are marking.')}
        </p>
        <div className="rack-lights-slider">
          <button type="button" className="btn btn-secondary btn-small" onClick={() => onLed(led - 1)} disabled={!canLight || led <= 0} aria-label={t('rackLights.ledBack', 'One LED back')}>
            −1
          </button>
          <input
            type="range"
            min={0}
            max={maxLed}
            value={led}
            onChange={(e) => onLed(e.target.value)}
            disabled={!canLight}
            aria-label={t('rackLights.sliderLabel', 'LED to light')}
          />
          <button type="button" className="btn btn-secondary btn-small" onClick={() => onLed(led + 1)} disabled={!canLight || led >= maxLed} aria-label={t('rackLights.ledOn', 'One LED on')}>
            +1
          </button>
          <output className="rack-lights-led" aria-live="polite">{t('rackLights.ledNow', 'LED {{led}}', { led })}</output>
        </div>
      </section>

      <section className="rack-lights-step">
        <h3>{t('rackLights.rowsTitle', 'Rows')}</h3>
        <p className="rack-lights-hint">
          {t('rackLights.rowsHint', 'For the first and the last bottle of row 1, row 2 and the last row: light the LED behind the middle of the bottle, not the end of the strip, and press First or Last. Then let Cellarion guess the other rows.')}
        </p>
        <ol className="rack-lights-rows">
          {rows.map(({ row }) => {
            const m = marks[row] || {};
            const both = isLed(m.ledFirst) && isLed(m.ledLast);
            const guessed = both && !m.marked;
            let dir = '';
            if (both) dir = m.ledLast >= m.ledFirst ? '→' : '←';
            return (
              <li key={row} className={`rack-lights-row${m.marked ? ' is-marked' : ''}${guessed ? ' is-guessed' : ''}`}>
                <span className="rack-lights-row-name">{t('rackLights.rowLabel', 'Row {{row}}', { row })}</span>
                <span className="rack-lights-row-dir" aria-hidden="true">{dir}</span>
                {end(row, 'ledFirst', m.ledFirst, t('rackLights.first', 'First'), t('rackLights.firstLed', 'Row {{row}}: LED behind the first place', { row }))}
                {end(row, 'ledLast', m.ledLast, t('rackLights.last', 'Last'), t('rackLights.lastLed', 'Row {{row}}: LED behind the last place', { row }))}
                {guessed && <span className="rack-lights-row-tag">{t('rackLights.guessed', 'guessed')}</span>}
              </li>
            );
          })}
        </ol>
        {rows.length > 2 && (
          <div className="rack-lights-guess">
            <button type="button" className="btn btn-secondary" onClick={onGuess} disabled={!canEdit || !canGuess || guessing}>
              {guessing ? t('rackLights.guessing', 'Guessing…') : t('rackLights.guessBtn', 'Guess the other rows')}
            </button>
            {canEdit && !canGuess && (
              <span className="rack-lights-hint">{t('rackLights.guessNeeds', 'Mark rows 1 and 2 first; marking the last row too makes the guess better.')}</span>
            )}
          </div>
        )}
        {guess && (
          <div className={`alert ${guess.warnings.length ? 'alert-warning' : 'alert-info'} rack-lights-guess-note`} role="status">
            <p>
              {guess.alternates
                ? t('rackLights.snake', 'The strip snakes: it turns at the end of each row.')
                : t('rackLights.sameWay', 'Every row runs the same way.')}
            </p>
            {guess.warnings.map((w) => <p key={w.code}>{warningText(w)}</p>)}
          </div>
        )}
      </section>
    </>
  );
}
