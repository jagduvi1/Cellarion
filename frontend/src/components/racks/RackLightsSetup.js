import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import Modal from '../Modal';
import {
  listLightControllers, getRackLightMap, saveRackLightMap, deleteRackLightMap, suggestRackLightRows,
} from '../../api/lights';
import { useLightProbe } from './useLightProbe';
import RackLightsRows from './RackLightsRows';
import RackLightsWalk from './RackLightsWalk';
import './RackLightsSetup.css';

// The lights protocol's last LED number and the furthest nudge, as the server
// holds them (backend utils/lightFrames LIMITS.leds, utils/lightMapping
// MAX_NUDGE).
const MAX_LED = 2047;
const MAX_NUDGE = 20;
const MAX_SIZE_NUDGE = 3;
const LEDS_PER_PLACE = [1, 2, 3, 4];

const isLed = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_LED;
const sameId = (a, b) => a != null && b != null && String(a) === String(b);

// The draft as the saved map leaves it: its controller when it is the
// caller's and still here, its LEDs for each bottle, its rows (those the rack
// still has) and nudges. A rack without a map starts at one LED each.
function startingDraft(data, here) {
  const map = data.map;
  const own = !!(map && map.controller && map.controller.mine && here.some((c) => sameId(c.id, map.controller.id)));
  const rowsNow = new Set((data.layout ? data.layout.rows : []).map((r) => r.row));
  return {
    controllerId: own ? map.controller.id : (here[0] ? here[0].id : ''),
    output: own ? map.output : 0,
    ledsPerPlace: map ? map.ledsPerPlace : 1,
    marks: Object.fromEntries((map ? map.rows : [])
      .filter((r) => rowsNow.has(r.row))
      .map((r) => [r.row, { ledFirst: r.ledFirst, ledLast: r.ledLast, marked: true }])),
    nudges: Object.fromEntries((map ? map.nudges : []).map((n) => [n.place, n.by])),
    sizes: Object.fromEntries((map ? map.nudges : []).filter((n) => n.size).map((n) => [n.place, n.size])),
  };
}

/**
 * "Set up lights" for one rack (Racks page → rack tools): which LEDs of a light controller sit behind which place.
 * The steps: choose the controller, say how many LEDs light behind one
 * bottle, find the LED behind the first and the last bottle of rows 1, 2 and
 * the last one, let the server guess the other rows, walk through the places
 * and nudge the ones that are off, save.
 *
 * The browser never works out a place or an LED. It sends its draft, and the
 * server lights a place the way it would light it once saved
 * (POST /api/racks/:id/light-map/probe), one probe at a time (useLightProbe).
 */
export default function RackLightsSetup({ rack, onClose }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const rackId = rack._id;
  const cellarId = String((rack.cellar && rack.cellar._id) || rack.cellar || '');

  const [info, setInfo] = useState(null);
  const [controllers, setControllers] = useState([]);
  const [loadError, setLoadError] = useState(null);

  const [controllerId, setControllerId] = useState('');
  const [output, setOutput] = useState(0);
  const [ledsPerPlace, setLedsPerPlace] = useState(1); // 1 to 4, or null (the whole cell)
  const [marks, setMarks] = useState({}); // row → { ledFirst, ledLast, marked }
  const [nudges, setNudges] = useState({}); // place → by
  const [sizes, setSizes] = useState({}); // place → LEDs wider (or narrower)
  const [led, setLed] = useState(0);
  const [place, setPlace] = useState(null);
  const [placeLeds, setPlaceLeds] = useState(null); // { first, count } of the lit place
  const [notReached, setNotReached] = useState(false); // a probe was told "not connected"
  const [guess, setGuess] = useState(null); // { alternates, warnings }
  const [notice, setNotice] = useState(null); // { kind, text }
  const [busy, setBusy] = useState(null); // 'save' | 'remove' | 'guess'
  const [confirmRemove, setConfirmRemove] = useState(false);

  const probe = useLightProbe(apiFetch, rackId);

  const alive = useRef(true);
  useEffect(() => {
    // Set here as well as cleared: StrictMode runs the cleanup and then the
    // effect again, and a flag only cleared would stay false for good.
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  // The map and the person's controllers in this cellar. The latest read
  // wins; one that answers after a newer one, or after the screen is gone, is
  // dropped. `fill` starts the draft from the saved map.
  const loadSeq = useRef(0);
  const load = useCallback(async ({ fill }) => {
    const seq = ++loadSeq.current;
    const latest = () => seq === loadSeq.current && alive.current;
    try {
      const [mapRes, listRes] = await Promise.all([getRackLightMap(apiFetch, rackId), listLightControllers(apiFetch)]);
      const [mapData, listData] = await Promise.all([mapRes.json().catch(() => null), listRes.json().catch(() => null)]);
      if (!latest()) return;
      if (!mapRes.ok) {
        setLoadError(messageForResponse(mapRes, mapData, undefined, t));
        return;
      }
      const here = listRes.ok ? (listData?.controllers || []).filter((c) => sameId(c.cellar?.id, cellarId)) : [];
      setLoadError(null);
      setInfo(mapData);
      setControllers(here);
      setNotReached(false);
      if (fill) {
        const draft = startingDraft(mapData, here);
        setControllerId(draft.controllerId);
        setOutput(draft.output);
        setLedsPerPlace(draft.ledsPerPlace);
        setMarks(draft.marks);
        setNudges(draft.nudges);
        setSizes(draft.sizes);
      }
    } catch (err) {
      if (latest()) setLoadError(friendlyError(err, t));
    }
  }, [apiFetch, rackId, cellarId, t]);

  useEffect(() => {
    load({ fill: true });
    return () => { loadSeq.current += 1; };
  }, [load]);

  const layoutRows = useMemo(() => (info?.layout ? info.layout.rows : []), [info]);
  const bottles = useMemo(() => new Map((info?.bottles || []).map((b) => [b.place, b])), [info]);
  const unusable = useMemo(() => new Set(info?.disabled || []), [info]);

  const map = info?.map || null;
  const controller = controllers.find((c) => sameId(c.id, controllerId)) || null;
  const strips = controller?.outputs || [];
  const maxLed = (strips[output]?.leds || MAX_LED + 1) - 1;
  const takenByOther = !!(map && map.controller && !map.controller.mine && map.controller.here);
  const canEdit = !!info?.supported && !!controller && !takenByOther;
  const connected = !!controller?.connected && !notReached;
  const canLight = canEdit && connected;

  const completeRows = layoutRows
    .filter((r) => isLed(marks[r.row]?.ledFirst) && isLed(marks[r.row]?.ledLast))
    .map((r) => ({ row: r.row, ledFirst: marks[r.row].ledFirst, ledLast: marks[r.row].ledLast }));
  const markedRow = (row) => marks[row]?.marked && isLed(marks[row].ledFirst) && isLed(marks[row].ledLast);
  const canGuess = layoutRows.length > 2 && markedRow(1) && markedRow(2);

  // What the server is sent: the complete rows, and the nudges (moves and
  // widenings) of the places those rows hold.
  const draftWith = (nextNudges, nextSizes = sizes) => {
    const done = new Set(completeRows.map((r) => r.row));
    const places = new Set(layoutRows.filter((r) => done.has(r.row)).flatMap((r) => r.places));
    return {
      controllerId,
      output,
      ledsPerPlace,
      rows: completeRows,
      nudges: [...new Set([...Object.keys(nextNudges), ...Object.keys(nextSizes)])]
        .map((p) => ({ place: Number(p), by: nextNudges[p] || 0, ...(nextSizes[p] ? { size: nextSizes[p] } : {}) }))
        .filter((n) => (n.by || n.size) && places.has(n.place)),
    };
  };

  const failed = (res, data) => setNotice({ kind: 'error', text: messageForResponse(res, data, undefined, t) });

  const answered = (kind) => ({ res, data, error }) => {
    if (error) {
      if (error.name !== 'AbortError') setNotice({ kind: 'error', text: friendlyError(error, t) });
      return;
    }
    if (!res.ok) {
      if (data?.code === 'lights_controller_not_connected') setNotReached(true);
      if (kind === 'place') setPlaceLeds(null);
      failed(res, data);
      return;
    }
    setNotice((n) => (n && n.kind === 'error' ? null : n));
    if (kind === 'place') setPlaceLeds(data?.leds || null);
  };

  const lightLed = (value) => {
    const next = Math.max(0, Math.min(maxLed, Math.round(Number(value) || 0)));
    setLed(next);
    if (canLight) probe({ controllerId, output, led: next }, answered('led'));
  };

  const lightPlace = (p, nextNudges = nudges, nextSizes = sizes) => {
    setPlace(p);
    setPlaceLeds(null);
    if (canLight && completeRows.length) probe({ draft: draftWith(nextNudges, nextSizes), place: p }, answered('place'));
  };

  const nudge = (by) => {
    if (place == null) return;
    const next = { ...nudges, [place]: Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, (nudges[place] || 0) + by)) };
    if (!next[place]) delete next[place];
    setNudges(next);
    lightPlace(place, next, sizes);
  };

  const widen = (by) => {
    if (place == null) return;
    const next = { ...sizes, [place]: Math.max(-MAX_SIZE_NUDGE, Math.min(MAX_SIZE_NUDGE, (sizes[place] || 0) + by)) };
    if (!next[place]) delete next[place];
    setSizes(next);
    lightPlace(place, nudges, next);
  };

  const mark = (row, key, value) => setMarks((m) => ({ ...m, [row]: { ...(m[row] || {}), [key]: value, marked: true } }));

  const guessRows = async () => {
    const marked = layoutRows.map((r) => r.row).filter(markedRow)
      .map((row) => ({ row, ledFirst: marks[row].ledFirst, ledLast: marks[row].ledLast }));
    setBusy('guess');
    setGuess(null);
    setNotice(null);
    try {
      const res = await suggestRackLightRows(apiFetch, rackId, { controllerId, output, marked });
      const data = await res.json().catch(() => null);
      if (!alive.current) return;
      if (!res.ok) { failed(res, data); return; }
      // A row someone marked keeps their LEDs; every other row takes the guess.
      setMarks((m) => {
        const next = { ...m };
        for (const r of data.rows || []) {
          if (!next[r.row]?.marked) next[r.row] = { ledFirst: r.ledFirst, ledLast: r.ledLast, marked: false };
        }
        return next;
      });
      setGuess({ alternates: !!data.alternates, warnings: data.warnings || [] });
    } catch (err) {
      if (alive.current) setNotice({ kind: 'error', text: friendlyError(err, t) });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const save = async () => {
    setBusy('save');
    setNotice(null);
    try {
      const res = await saveRackLightMap(apiFetch, rackId, draftWith(nudges, sizes));
      const data = await res.json().catch(() => null);
      if (!alive.current) return;
      if (!res.ok) { failed(res, data); return; }
      setInfo(data);
      setNotice({ kind: 'success', text: t('rackLights.saved', 'Saved. These lights are set up for this rack.') });
    } catch (err) {
      if (alive.current) setNotice({ kind: 'error', text: friendlyError(err, t) });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const remove = async () => {
    setConfirmRemove(false);
    setBusy('remove');
    setNotice(null);
    try {
      const res = await deleteRackLightMap(apiFetch, rackId);
      const data = await res.json().catch(() => null);
      if (!alive.current) return;
      if (!res.ok) { failed(res, data); return; }
      setMarks({});
      setNudges({});
      setSizes({});
      setGuess(null);
      setPlace(null);
      setPlaceLeds(null);
      setNotice({ kind: 'success', text: t('rackLights.removed', 'The light map of this rack is removed.') });
      await load({ fill: false });
    } catch (err) {
      if (alive.current) setNotice({ kind: 'error', text: friendlyError(err, t) });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const mayRemove = !!map && (map.controller?.mine || !map.controller?.here);
  const removeButton = mayRemove && (
    confirmRemove ? (
      <span className="rack-lights-confirm">
        <span>{t('rackLights.removeConfirm', 'Remove these lights? Setting them up again means walking through the rack again.')}</span>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setConfirmRemove(false)}>{t('common.cancel', 'Cancel')}</button>
        <button type="button" className="btn btn-danger btn-small" onClick={remove}>{t('rackLights.removeYes', 'Remove')}</button>
      </span>
    ) : (
      <button type="button" className="btn btn-danger" onClick={() => setConfirmRemove(true)} disabled={busy !== null}>
        {busy === 'remove' ? t('rackLights.removing', 'Removing…') : t('rackLights.removeBtn', 'Remove the light map')}
      </button>
    )
  );

  const title = t('rackLights.title', 'Lights for {{rack}}', { rack: rack.name });

  if (!info) {
    return (
      <Modal title={title} onClose={onClose} showClose wide>
        {loadError
          ? <div className="alert alert-error">{loadError}</div>
          : <p className="rack-lights-hint">{t('common.loading', 'Loading…')}</p>}
      </Modal>
    );
  }

  return (
    <Modal title={title} onClose={onClose} showClose wide>
      <div className="rack-lights">
        {loadError && <div className="alert alert-error">{loadError}</div>}

        {!info.supported ? (
          <div className="alert alert-info">
            {t('rackLights.notSupported', 'Lights cannot be set up for this kind of rack yet. They work with grid racks and with shelves that hold one bottle in each place.')}
          </div>
        ) : (
          <>
            <p className="rack-lights-hint">
              {t('rackLights.intro', 'Mark where the LED strip runs behind this rack, then walk through the places to check them. The places are numbered as Cellarion draws the rack: place 1 is top left, then row by row.')}
            </p>

            {info.stale && (
              <div className="alert alert-warning">
                {t('rackLights.stale', 'This rack changed since its lights were set up: check and save again.')}
              </div>
            )}
            {takenByOther && (
              <div className="alert alert-info">
                {t('rackLights.takenByOther', 'Another member set up the lights of this rack with their own light controller ({{name}}). Only they can change them.', { name: map.controller.name })}
              </div>
            )}
            {map && map.controller && !map.controller.here && (
              <div className="alert alert-warning">
                {t('rackLights.controllerAway', 'The light controller of this map is no longer placed in this cellar, so the map lights nothing. Save a new one, or remove it.')}
              </div>
            )}
            {controllers.length === 0 && (
              <div className="alert alert-info">
                {t('rackLights.noController', 'Place one of your light controllers in this cellar first: Settings → Light controllers.')}
              </div>
            )}

            {controllers.length > 0 && (
              <section className="rack-lights-step rack-lights-fields">
                <div className="form-group">
                  <label htmlFor="rack-lights-controller">{t('rackLights.controllerLabel', 'Light controller')}</label>
                  <select
                    id="rack-lights-controller"
                    value={controllerId}
                    onChange={(e) => { setControllerId(e.target.value); setOutput(0); setNotReached(false); }}
                    disabled={takenByOther}
                  >
                    {controllers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.connected ? c.name : t('rackLights.controllerNotConnected', '{{name}} (not connected)', { name: c.name })}
                      </option>
                    ))}
                  </select>
                </div>
                {strips.length > 1 && (
                  <div className="form-group">
                    <label htmlFor="rack-lights-strip">{t('rackLights.stripLabel', 'Strip')}</label>
                    <select id="rack-lights-strip" value={output} onChange={(e) => setOutput(Number(e.target.value))} disabled={!canEdit}>
                      {strips.map((s, i) => (
                        // A strip is its number: the index is the key.
                        <option key={i} value={i}>{t('rackLights.stripOption', 'Strip {{n}} · {{leds}} LEDs', { n: i + 1, leds: s.leds })}</option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="form-group">
                  <label htmlFor="rack-lights-width">{t('rackLights.ledsPerPlaceLabel', 'LEDs for each bottle')}</label>
                  <select
                    id="rack-lights-width"
                    value={ledsPerPlace === null ? '' : String(ledsPerPlace)}
                    onChange={(e) => setLedsPerPlace(e.target.value === '' ? null : Number(e.target.value))}
                    disabled={!canEdit}
                  >
                    {LEDS_PER_PLACE.map((n) => <option key={n} value={String(n)}>{n}</option>)}
                    {ledsPerPlace === null && <option value="">{t('rackLights.ledsPerPlaceAuto', 'Automatic')}</option>}
                  </select>
                </div>
              </section>
            )}

            {controller && !connected && !takenByOther && (
              <div className="alert alert-warning rack-lights-offline">
                <span>
                  {t('rackLights.notConnected', '"{{name}}" is not connected. The slider and the walk-through need it switched on and on your Wi-Fi; in Settings → Light controllers, Test lights shows whether Cellarion reaches it.', { name: controller.name })}
                </span>
                <button type="button" className="btn btn-secondary btn-small" onClick={() => load({ fill: false })}>
                  {t('rackLights.checkAgain', 'Check again')}
                </button>
              </div>
            )}

            <RackLightsRows
              rows={layoutRows}
              marks={marks}
              led={Math.min(led, maxLed)}
              maxLed={maxLed}
              canEdit={canEdit}
              canLight={canLight}
              onLed={lightLed}
              onMark={mark}
              canGuess={canGuess}
              guessing={busy === 'guess'}
              onGuess={guessRows}
              guess={guess}
            />

            <RackLightsWalk
              rows={layoutRows}
              bottles={bottles}
              unusable={unusable}
              place={place}
              placeLeds={placeLeds}
              nudges={nudges}
              sizes={sizes}
              ready={completeRows.length > 0}
              canLight={canLight && completeRows.length > 0}
              onPick={lightPlace}
              onNudge={nudge}
              onWiden={widen}
              left={info.layout ? info.layout.left.length : 0}
            />
          </>
        )}

        {notice && <div className={`alert alert-${notice.kind}`} role="status">{notice.text}</div>}

        <div className="modal-actions rack-lights-actions">
          {removeButton}
          <button type="button" className="btn btn-secondary" onClick={onClose}>{t('common.close', 'Close')}</button>
          {info.supported && (
            <button type="button" className="btn btn-primary" onClick={save} disabled={!canEdit || completeRows.length === 0 || busy !== null}>
              {busy === 'save' ? t('rackLights.saving', 'Saving…') : t('rackLights.save', 'Save')}
            </button>
          )}
        </div>
        {info.supported && canEdit && completeRows.length === 0 && (
          <p className="rack-lights-hint">{t('rackLights.saveNeedsRow', 'Mark at least one row with its first and its last LED to save.')}</p>
        )}
      </div>
    </Modal>
  );
}
