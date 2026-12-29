import { useState, useEffect, useMemo, useRef, Suspense } from 'react';
import { lazy } from '../utils/lazyWithReload';
import { useParams, useLocation, Link } from 'react-router-dom';
import AddedMoreNote from '../components/AddedMoreNote';
import BottleUndoNotice, { bottleNoticeName } from '../components/BottleUndoNotice';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useFeature } from '../utils/featureFlags';
import { getCellarVintage } from '../api/cellars';
import { getBottle, bulkUpdateBottles, openBottle } from '../api/bottles';
import { lookupMaturityProfile, lookupPriceHistory } from '../api/somm';
import AuthImage from '../components/AuthImage';
import CollapsibleBlock, { CollapseToggle } from '../components/CollapsibleBlock';
import { useCollapsedBlocks } from '../utils/collapsedBlocks';
import Modal from '../components/Modal';
import WineHeader from '../components/WineHeader';
import { cellarListFrom } from '../utils/useBackHere';
import MaturityPhaseTable from '../components/bottle/MaturityPhaseTable';
import MaturityTimeline from '../components/bottle/MaturityTimeline';
import DrinkWindowEditor from '../components/bottle/DrinkWindowEditor';
import { editorStart, personalPhaseLabels } from '../components/bottle/PersonalWindowTimeline';
import LotHistory from '../components/bottle/LotHistory';
import VintageBottleTable from '../components/bottle/VintageBottleTable';
import PersonalDataCard from '../components/bottle/PersonalDataCard';
import TastingProfileCard from '../components/bottle/TastingProfileCard';
import WindowNote from '../components/bottle/WindowNote';
import ServingLine from '../components/bottle/ServingLine';
import { VintageButtons } from '../components/winePages/OwnVintages';
import BottleRowMenu from '../components/winePages/BottleRowMenu';
import MaturityPill from '../components/winePages/MaturityPill';
import NextPageLink from '../components/winePages/NextPageLink';
import useOwnVintages from '../hooks/useOwnVintages';
import WineRecordSection from '../components/bottle/WineRecordSection';
import WineReviewsCard from '../components/bottle/WineReviewsCard';
import OwnerInquiryCard from '../components/bottle/OwnerInquiryCard';
import PriceHistoryTimeline from '../components/bottle/PriceHistoryTimeline';
import PriceTrackingToggle from '../components/bottle/PriceTrackingToggle';
import { fetchRates } from '../utils/currency';
import JournalPrompt, { journalPromptOptedOut } from '../components/JournalPrompt';
import { getMaturityStatus, getPersonalWindowStatus, personalWindowBadgeText } from '../utils/drinkStatus';
import { bottleAnchorYear, getMaturityPhases, getPersonalWindowPhases } from '../utils/maturityUtils';
import { totalsByCurrency } from '../utils/onOrder';
import { isReserved, reservationSummary } from '../utils/reservation';
import { glassesLeft, daysLeft, freshnessStatus } from '../utils/openBottle';
import { bottleSizeLabel, DEFAULT_SIZE } from '../config/bottleSizes';
import { sharedBarcode, vintageBarcodeTargets } from '../utils/barcode';
import { slotLabel, wallWords } from '../utils/slotLabel';
import './CellarDetail.css';
import './BottleDetail.css';
import './CellarVintage.css';
import '../components/winePages/winePages.css';
import { formatVintage } from '../utils/vintage';
import { useContributionReviewed } from '../utils/contributionReview';
import { formatDay, formatPrice } from '../utils/appLocale';
import { DOT } from '../utils/dot';
import useTaxonomyNames from '../hooks/useTaxonomyNames';
import { taxonomyName } from '../utils/taxonomyName';
import Icon from '../components/Icon';
import { BookOpen, Bookmark, EllipsisVertical, Flag, ImagePlus, ListPlus, LogOut, MapPin, Plus, ScanBarcode, Send, SquarePen, Wine, X } from 'lucide-react';

const DrinkOneModal = lazy(() => import('../components/DrinkOneModal'));
const AddToPickListModal = lazy(() => import('../components/AddToPickListModal'));
const EditVintageModal = lazy(() => import('../components/EditVintageModal'));
const AddMoreBottlesModal = lazy(() => import('../components/AddMoreBottlesModal'));
const ReportWineModal = lazy(() => import('../components/ReportWineModal'));
const RecommendWineModal = lazy(() => import('../components/RecommendWineModal'));
const BarcodeScanModal = lazy(() => import('../components/BarcodeScanModal'));
const ImageGallery = lazy(() => import('../components/ImageGallery'));
const PreservationPickerModal = lazy(() => import('../components/bottle/PreservationPickerModal'));
const ImageUpload = lazy(() => import('../components/ImageUpload'));

const filled = (v) => v !== null && v !== undefined && String(v).trim() !== '';

// More bottles than this and the list starts folded under its stock line.
const FOLD_BOTTLES_OVER = 6;

// The router hands the vintage over decoded already: a second decode is a
// no-op for an ordinary vintage, and must not throw on a lone '%' in an
// imported one.
const safeDecode = (s) => {
  try { return decodeURIComponent(s); } catch { return s; }
};

/**
 * One wine and vintage in a cellar. The same page whether the cellar holds
 * one bottle of the vintage or forty, reached by tapping any entry in the
 * cellar list, and in the same order: the wine, the vintage, the bottles —
 * or, with early access (flag bottlesFirst), the bottles first as a table,
 * then the vintage and the wine. Drink, Edit vintage and Add sit in a bar
 * that stays in reach.
 *
 * With the flag winePages it is the main page of the three: buttons for the
 * other vintages the member has, a menu of actions on every bottle, and one
 * kind of card (renderCards).
 *
 * Its data comes from GET
 * /api/cellars/:id/vintages/…, and every save goes through the routes the
 * other screens use (bulk update, consume, add bottles).
 */
function CellarVintage() {
  const { t } = useTranslation();
  const taxonomyNames = useTaxonomyNames();
  const reviewed = useContributionReviewed();
  const { id, wineId, vintage: vintageParam } = useParams();
  const { apiFetch, user } = useAuth();
  // Blocks the member folded away, remembered on the account: the three
  // sections, and the cards with a title of their own.
  const newPages = useFeature('winePages');
  const { isCollapsed, toggle, expand } = useCollapsedBlocks({ startFolded: newPages });
  const blockProps = (blockId, label) => ({ id: blockId, label, collapsed: isCollapsed(blockId), onToggle: () => toggle(blockId) });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [profile, setProfile] = useState(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  // What a bottle's row menu opened: { what: 'open' | 'drink', bottle }.
  const [rowAction, setRowAction] = useState(null);
  const [opening, setOpening] = useState(false);
  const [modal, setModal] = useState(null); // 'drink' | 'pickList' | 'edit' | 'add' | 'report' | 'reportWine' | 'recommend' | 'barcode'
  const [priceHistory, setPriceHistory] = useState(null);
  const [rates, setRates] = useState(null);
  const [galleryEmpty, setGalleryEmpty] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photosOpen, setPhotosOpen] = useState(false);
  const galleryRef = useRef(null);
  const [addTemplate, setAddTemplate] = useState(null);
  const [moreOpen, setMoreOpen] = useState(null); // 'top' | 'bar'
  const [suggestSignal, setSuggestSignal] = useState(0);
  const [journalBottle, setJournalBottle] = useState(null);
  const [notice, setNotice] = useState(null);
  // The bottle just taken out here, said with Undo (components/BottleUndoNotice).
  // It belongs to this vintage and this moment: another vintage, or another
  // notice taking its place, ends it.
  const [drunkNotice, setDrunkNotice] = useState(null);
  useEffect(() => { setDrunkNotice(null); }, [id, wineId, vintageParam]);
  useEffect(() => { if (notice) setDrunkNotice(null); }, [notice]);
  // The vintage's own window slid on the timeline's bar, in place. It
  // belongs to this vintage's bottles.
  const [windowEdit, setWindowEdit] = useState(null);
  useEffect(() => { setWindowEdit(null); }, [id, wineId, vintageParam]);
  // Closing the editor hands the keyboard back to the window's action.
  const windowActionRef = useRef(null);
  const windowRefocus = useRef(false);
  useEffect(() => {
    if (windowEdit || !windowRefocus.current) return;
    windowRefocus.current = false;
    windowActionRef.current?.focus();
  }, [windowEdit]);

  const vintage = safeDecode(vintageParam || 'NV');
  const pagePath = `/cellars/${id}/vintages/${wineId}/${encodeURIComponent(vintage)}`;
  // Opened from the cellar list (this cellar's, or another's with "all my
  // cellars" chosen): back leads to that list as it was left, and the bottles
  // opened from here hand it on, so Drink, Delete or Move there lands on it too.
  const location = useLocation();
  const cellarList = cellarListFrom(location.state);
  const listIsThisCellar = !cellarList || /^\/cellars\/([^/?#]+)/.exec(cellarList)?.[1] === id;

  // Whether a long list is unfolded, remembered for this page in this tab:
  // back from one of its bottles, the list is as the user left it.
  const foldKey = `cvb-unfolded:${pagePath}`;
  const [showAllBottles, setShowAllBottlesState] = useState(() => {
    try { return window.sessionStorage.getItem(foldKey) === '1'; } catch { return false; }
  });
  const setShowAllBottles = (open) => {
    setShowAllBottlesState(open);
    try {
      if (open) window.sessionStorage.setItem(foldKey, '1');
      else window.sessionStorage.removeItem(foldKey);
    } catch { /* storage off: the list just folds again next time */ }
  };

  const load = async () => {
    try {
      const res = await getCellarVintage(apiFetch, id, wineId, vintage);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setError(body.error || t('cellarVintage.loadFailed', 'Could not load this vintage.')); return; }
      setData(body);
    } catch {
      setError(t('cellarVintage.loadFailed', 'Could not load this vintage.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [id, wineId, vintage]); // eslint-disable-line react-hooks/exhaustive-deps

  // The sommelier window for this vintage, as on the bottle page.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await lookupMaturityProfile(apiFetch, wineId, vintage);
        const body = await res.json().catch(() => ({}));
        if (!cancelled) setProfile(res.ok ? body.profile || null : null);
      } catch {
        if (!cancelled) setProfile(null);
      } finally {
        if (!cancelled) setProfileLoaded(true);
      }
    })();
    return () => { cancelled = true; };
  }, [apiFetch, wineId, vintage]);

  // What the vintage is worth on the market, as on the bottle page (not for
  // NV or an unknown year), with the rates to show it in the reader's currency.
  useEffect(() => {
    if (!vintage || vintage === 'NV' || vintage === 'Unknown') { setPriceHistory(null); return undefined; }
    let cancelled = false;
    (async () => {
      try {
        const res = await lookupPriceHistory(apiFetch, wineId, vintage);
        const body = await res.json().catch(() => ({}));
        if (!cancelled) setPriceHistory(res.ok ? body.history || [] : []);
      } catch {
        if (!cancelled) setPriceHistory([]);
      }
    })();
    fetchRates().then((r) => { if (!cancelled && r) setRates(r); }).catch(() => {});
    return () => { cancelled = true; };
  }, [apiFetch, wineId, vintage]);

  const bottles = data?.bottles || [];
  const wine = data?.wine || null;
  const cellar = data?.cellar || null;
  const canEdit = !!cellar && ['owner', 'editor'].includes(cellar.userRole);
  // Early access: the shared top of the vintage and bottle pages.
  // Early access: the bottles first, as a table that edits several at once.
  const bottlesFirst = useFeature('bottlesFirst');
  const ownVintages = useOwnVintages(wineId, { enabled: newPages && !!data, version: `${bottles.length}:${data?.consumedCount}` });
  // Bottles of this wine and year go on a pick list from here, not only from
  // each bottle's own page. Same rule as the bottle page: an owner or editor,
  // bottles still in the cellar.
  const pickable = bottles.filter((b) => b.status === 'active');
  const canPickList = canEdit && pickable.length > 0;
  const canSuggest = !!wine && !user?.isDemo && wine.draft !== true;
  const canAdd = canEdit && !!wine && !user?.isDemo && (bottles.length > 0 || !!data?.historyBottleId);
  const first = bottles[0] || null;
  const title = wine ? `${wine.name} ${formatVintage(vintage, t)}` : t('cellarVintage.title', 'Vintage');
  // Photos are filed under a bottle and its vintage (BottleImage.vintage), so
  // a photo added here goes through a bottle of this vintage — one still in
  // the cellar, else the last one drunk — and shows on every bottle of it.
  const photoBottleId = first?._id || data?.historyBottleId || null;
  const canPhoto = canEdit && !user?.isDemo && !!wine && !!photoBottleId;
  // The gallery goes through that bottle: when it changes (the first bottle
  // drunk), look again rather than keep the last one's "no photos".
  useEffect(() => { setGalleryEmpty(false); }, [photoBottleId]);
  // The photo window closes before a cut-out may be done (the upload's own
  // "processed" callback dies with it): look again now and a little later.
  const photoTimers = useRef([]);
  useEffect(() => () => photoTimers.current.forEach(clearTimeout), []);
  const refreshPhotos = () => { setGalleryEmpty(false); galleryRef.current?.refresh(); };
  const closePhoto = () => {
    setPhotoOpen(false);
    refreshPhotos();
    load();
    photoTimers.current.forEach(clearTimeout);
    photoTimers.current = [6000, 20000].map((ms) => setTimeout(refreshPhotos, ms));
  };
  // A barcode belongs to the product: it goes on the bottles of the
  // vintage's main size that have no code of their own (utils/barcode).
  const barcodeTargets = useMemo(() => vintageBarcodeTargets(bottles), [bottles]);
  const canBarcode = canEdit && !user?.isDemo && barcodeTargets.length > 0;
  // A private draft is not registry content: it is never reported,
  // recommended or price-tracked (the server refuses all three).
  const isDraft = wine?.draft === true;
  const canReport = !!wine && !user?.isDemo && !isDraft;
  const canTrackPrice = !user?.isDemo && !isDraft && !!photoBottleId;

  // Where the bottles sit, as one line per rack: "Left wall · slots 3, 7".
  const placements = useMemo(() => {
    const byRack = new Map();
    for (const b of bottles) {
      if (!b.rackInfo) continue;
      const key = String(b.rackInfo.rackId);
      if (!byRack.has(key)) byRack.set(key, { id: key, name: b.rackInfo.rackName, positions: [], walls: [] });
      // A wall rack is read by box and spot, not by slot number.
      if (b.rackInfo.wall) byRack.get(key).walls.push({ position: b.rackInfo.position, wall: b.rackInfo.wall });
      else if (b.rackInfo.position != null) byRack.get(key).positions.push(b.rackInfo.position);
    }
    return [...byRack.values()].map((r) => ({
      ...r,
      positions: r.positions.sort((a, b) => a - b),
      walls: r.walls.sort((a, b) => a.position - b.position).map((w) => w.wall),
    }));
  }, [bottles]);
  const unplaced = bottles.filter((b) => !b.rackInfo).length;
  const totals = useMemo(() => totalsByCurrency(bottles), [bottles]);
  const totalText = totals
    .map(({ currency, total }) => `${formatPrice(total)} ${currency}`)
    .join(' + ');
  const pricedCount = bottles.filter((b) => Number(b.price) > 0).length;

  // The stock line at the head of the bottle list: where they sit, what is on
  // order or was drunk, what was paid — singular for one ("slot 147", "Paid").
  const stockItems = [
    ...placements.map((r) => (
      <span key={`rack-${r.id}`} className="cvb-summary-item">
        <Icon icon={MapPin} size="sm" /> {r.walls.length
          ? t('places.inRack', '{{rack}} · {{place}}', { rack: r.name, place: r.walls.map((w) => wallWords(w, t)).join('; ') })
          : r.positions.length
            ? t('cellarVintageBeta.rackSlots', { rack: r.name, slots: r.positions.join(', '), count: r.positions.length })
            : r.name}
      </span>
    )),
    placements.length > 0 && unplaced > 0 && (
      <span key="unplaced" className="cvb-summary-item">{t('cellarVintage.unplaced', { count: unplaced })}</span>
    ),
    data?.onOrderCount > 0 && (
      <Link key="on-order" to={`/cellars/${id}/on-order`} className="cvb-summary-item">{t('cellarVintage.onOrder', { count: data.onOrderCount })}</Link>
    ),
    data?.consumedCount > 0 && (
      <Link key="drunk" to={`/cellars/${id}/history`} className="cvb-summary-item">{t('cellarVintage.drunk', { count: data.consumedCount })}</Link>
    ),
    totalText && (
      <span key="paid" className="cvb-summary-item">{t('cellarVintageBeta.paid', { amount: totalText, count: pricedCount })}</span>
    ),
  ].filter(Boolean);
  const foldable = bottles.length > FOLD_BOTTLES_OVER;
  const bottlesFolded = foldable && !showAllBottles;

  // What the bottles share, per field: the common value, nothing at all, or
  // values that differ — the vintage section says which.
  const sharedState = (field) => {
    const values = new Set(bottles.map((b) => (filled(b[field]) ? String(b[field]).trim() : '')));
    if (values.size === 1) {
      const [only] = [...values];
      return only ? { kind: 'shared', value: only } : { kind: 'none' };
    }
    return { kind: 'differs' };
  };
  const windowFields = ['drinkFrom', 'drinkTo', 'peakFrom', 'peakUntil'].map(sharedState);
  const windowDiffers = windowFields.some((s) => s.kind === 'differs');
  const [from, to, peakFrom, peakUntil] = windowFields.map((s) => (s.kind === 'shared' ? s.value : null));
  const notes = sharedState('notes');
  // The shared window in whole years, as the bottle page reads a bottle's
  // own: the early-access timeline draws it. None while the bottles differ.
  const toYear = (v) => (v === null ? null : parseInt(v, 10));
  const ownWindow = windowDiffers ? null : getPersonalWindowStatus({
    drinkFrom: toYear(from), drinkTo: toYear(to), peakFrom: toYear(peakFrom), peakUntil: toYear(peakUntil),
  });

  const anchorYear = bottleAnchorYear(first);
  // An NV window is meaningful only in relative mode (offsets from purchase)
  // and with a year to measure from — the bottle page's rule (ViewDetails).
  // An old absolute NV profile waits for review; a relative one with no
  // bottle left to anchor it shows no years at all (offsets read as years
  // would say "Declining", "0–1").
  const isNv = String(vintage || '').toUpperCase() === 'NV';
  const nvUnanchored = isNv && !!profile?.relative && !Number.isFinite(anchorYear);
  const profileReviewed = profile?.status === 'reviewed' && (!isNv || !!profile.relative);
  const maturityStatus = profile && !nvUnanchored ? getMaturityStatus(profile, anchorYear) : null;

  // Hero, in the cards' order: a chosen or own photo of this vintage, the
  // vintage's official photo, the wine's image, then an own photo of another year.
  const heroOwn = first?.defaultImageUrl || first?.pendingImageUrl || null;
  const heroRegistry = first?.vintageImageUrl || wine?.image || null;
  const heroSrc = heroOwn || heroRegistry || first?.otherVintageImageUrl || null;
  const heroCredit = heroOwn || !heroRegistry ? null : (first?.vintageImageUrl ? first?.vintageImageCredit : wine?.imageCredit);

  const handleDrunk = (bottle, reason) => {
    setModal(null);
    setRowAction(null);
    // The line now offers Undo (the 2-day restore), not just "Logged".
    setNotice(null);
    setDrunkNotice({ kind: 'consumed', reason, bottleId: bottle._id, name: bottleNoticeName({ ...bottle, wineDefinition: wine || bottle.wineDefinition }), at: Date.now() });
    if (reason === 'drank' && !journalPromptOptedOut()) setJournalBottle(bottle);
    else load();
  };

  // "Open bottle…" in a row's menu: the bottle stays, open, and leaves its
  // slot when the member said so.
  const handleOpen = async (method, takeOutOfRack) => {
    const { bottle } = rowAction;
    setOpening(true);
    try {
      const res = await openBottle(apiFetch, bottle._id, method, bottle.rackInfo ? { takeOutOfRack } : {});
      const body = await res.json().catch(() => ({}));
      if (res.ok) await load();
      else setError(body.error || t('common.networkError'));
    } catch {
      setError(t('common.networkError'));
    } finally {
      setOpening(false);
      setRowAction(null);
    }
  };

  // "Add": more of this vintage, copied from a bottle of it — one still in
  // the cellar, or else the last one drunk (buying the same vintage again).
  const openAdd = async () => {
    setMoreOpen(null);
    if (first) { setAddTemplate(first); setModal('add'); return; }
    try {
      const res = await getBottle(apiFetch, data.historyBottleId);
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.bottle) throw new Error();
      setAddTemplate(body.bottle);
      setModal('add');
    } catch {
      setError(t('cellarVintageBeta.addFailed', 'Could not start adding a bottle. Please try again.'));
    }
  };

  const suggestFix = () => {
    setMoreOpen(null);
    // The form opens in the wine record: unfold it if the member folded it.
    expand('vintage.wine', 'vintage.record');
    setSuggestSignal((n) => n + 1);
  };

  const pick = (next) => () => { setMoreOpen(null); setModal(next); };
  const moreItems = (
    <>
      {canPickList && (
        <button type="button" className="bd-overflow-item" role="menuitem" onClick={pick('pickList')}>
          <Icon icon={ListPlus} /> {t('pickLists.addAction', 'Add to pick list')}
        </button>
      )}
      {canPhoto && (
        <button type="button" className="bd-overflow-item" role="menuitem" onClick={() => { setMoreOpen(null); setPhotoOpen(true); }}>
          <Icon icon={ImagePlus} /> {t('cellarVintageBeta.addPhoto', 'Add a photo of this vintage')}
        </button>
      )}
      {canBarcode && (
        <button type="button" className="bd-overflow-item" role="menuitem" onClick={pick('barcode')}>
          <Icon icon={ScanBarcode} /> {sharedBarcode(barcodeTargets) ? t('barcodeScan.titleChange', 'Change barcode') : t('barcodeScan.title', 'Add barcode')}
        </button>
      )}
      {canSuggest && (
        <button type="button" className="bd-overflow-item" role="menuitem" onClick={suggestFix}>
          <Icon icon={SquarePen} /> {t('cellarVintageBeta.editWine', 'Suggest a fix to the wine')}
        </button>
      )}
      {canReport && (
        <button type="button" className="bd-overflow-item" role="menuitem" onClick={pick('reportWine')}>
          <Icon icon={Flag} /> {t('cellarVintageBeta.reportWine', 'Report a problem with this wine')}
        </button>
      )}
      {canReport && (
        <button type="button" className="bd-overflow-item" role="menuitem" onClick={pick('recommend')}>
          <Icon icon={Send} /> {t('cellarVintageBeta.recommend', 'Recommend to a friend')}
        </button>
      )}
      {wine?.slug && (
        <Link to={`/wines/${wine.slug}`} className="bd-overflow-item" role="menuitem" onClick={() => setMoreOpen(null)}>
          <Icon icon={BookOpen} /> {t('cellarVintageBeta.openRegistry', 'Open in the shared registry')}
        </Link>
      )}
    </>
  );
  const hasMore = canPickList || canPhoto || canBarcode || canSuggest || canReport || !!wine?.slug;
  const canDrink = canEdit && bottles.length > 0;
  const canEditVintage = canEdit && bottles.length > 0;
  const hasActions = canDrink || canEditVintage || canAdd || hasMore;

  // The way to the vintage's own window, for whoever may edit it: the sliding
  // editor in place — from the window the bottles share, else from the
  // sommelier's reviewed years, else from this year.
  const thisYear = new Date().getFullYear();
  const ownLabels = personalPhaseLabels(t);
  const openWindowEditor = () => {
    const sommPhases = profileReviewed && !nvUnanchored ? getMaturityPhases(profile, ownLabels, anchorYear) : [];
    setWindowEdit(editorStart({ personalWindow: ownWindow, sommPhases, vintageYear: parseInt(vintage, 10), labels: ownLabels, year: thisYear }));
  };
  const closeWindowEditor = () => { windowRefocus.current = true; setWindowEdit(null); };
  // Saved on every bottle of the vintage here through the bulk route Edit
  // vintage uses: a bottle it may not change is skipped and counted, as there.
  const saveVintageWindow = async (fields) => {
    try {
      const res = await bulkUpdateBottles(apiFetch, bottles.map((b) => b._id), fields);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, error: body.error || t('bulk.failed') };
      const skipped = (body.skipped || []).length;
      setNotice(skipped
        ? `${t('bulk.doneInfo', { count: body.done ?? 0 })} ${t('bulk.windowSkippedInfo', { count: skipped })}`
        : t('cellarVintageBeta.savedNote', 'Saved for the vintage.'));
    } catch {
      return { ok: false, error: t('bulk.failed') };
    }
    // The editor closes on the page as reloaded, where its action now is.
    await load();
    return { ok: true, stored: fields };
  };
  // A quiet link after the window's words: a middle dot after the years
  // ("2025–2045 · Change"), a space after a whole sentence ("Not set yet.").
  // Offered once the sommelier's window has loaded: the editor starts from it.
  const windowLink = (label, { ariaLabel, afterSentence = false } = {}) => canEditVintage && profileLoaded && (
    <span>
      {afterSentence ? ' ' : DOT}
      <button ref={windowActionRef} type="button" className="cvb-inline-link" aria-label={ariaLabel} onClick={openWindowEditor}>
        {label}
      </button>
    </span>
  );

  // On the phone bar, Add sits in the ⋮ menu (as on the bottle page), so
  // Drink, Edit vintage and ⋮ fit on one line; the header keeps its button.
  const barAddItem = canAdd && (
    <button type="button" className="bd-overflow-item" role="menuitem" onClick={openAdd}>
      <Icon icon={Plus} /> {t('cellarVintageBeta.add', 'Add bottle')}
    </button>
  );
  const moreMenu = (where) => (hasMore || (where === 'bar' && canAdd)) && (
    <div className={`bd-overflow-wrap${where === 'bar' ? ' bd-overflow-wrap--mobile' : ''}`}>
      <button
        type="button"
        className={where === 'bar' ? 'bd-mobile-action-btn bd-mobile-action-more' : 'btn btn-secondary btn-small'}
        onClick={() => setMoreOpen((o) => (o === where ? null : where))}
        aria-label={t('cellarDetail.moreActions')}
        aria-haspopup="menu"
        aria-expanded={moreOpen === where}
      >
        <Icon icon={EllipsisVertical} size={where === 'bar' ? 'lg' : 'sm'} />
      </button>
      {moreOpen === where && (
        <>
          <div className="bd-overflow-backdrop" onClick={() => setMoreOpen(null)} aria-hidden="true" />
          <div className={`bd-overflow-menu${where === 'bar' ? ' bd-overflow-menu--up' : ''}`} role="menu">{where === 'bar' && barAddItem}{moreItems}</div>
        </>
      )}
    </div>
  );

  // Desktop: the actions next to the title. Phone: the same in a fixed bar
  // at the bottom (the bottle page's two surfaces).
  const headerActions = !loading && data && hasActions ? (
    <div className="bd-header-actions">
      {canDrink && (
        <button type="button" className="btn btn-consume btn-small" onClick={() => setModal('drink')}>
          <Icon icon={LogOut} size="sm" /> {t('cellarVintageBeta.drink', 'Drink a bottle')}
        </button>
      )}
      {canEditVintage && (
        <button type="button" className="btn btn-secondary btn-small" onClick={() => setModal('edit')}>
          {t('cellarVintageBeta.editVintage', 'Edit vintage')}
        </button>
      )}
      {canAdd && (
        <button type="button" className="btn btn-secondary btn-small" onClick={openAdd}>
          <Icon icon={Plus} size="sm" /> {t('cellarVintageBeta.add', 'Add bottle')}
        </button>
      )}
      {moreMenu('top')}
    </div>
  ) : null;

  // The registry's record of the wine, with what a member may suggest.
  const renderRecord = () => wine && (
    <CollapsibleBlock nested {...blockProps('vintage.record', t('wineRecord.title', 'Wine record'))}>
      <section className="card cellar-vintage-section">
        <WineRecordSection
          wine={wine}
          vintage={vintage}
          canSuggest={canSuggest}
          apiFetch={apiFetch}
          promptMissingGrapes={canEdit}
          suggestSignal={suggestSignal}
          onWineChanged={load}
        />
      </section>
    </CollapsibleBlock>
  );
  // What the member keeps about the vintage in fields of their own.
  const renderPersonal = () => data.historyBottleId && !user?.isDemo && (
    <CollapsibleBlock {...blockProps('vintage.personal', t('personalData.title', 'Your wine data'))}>
      <PersonalDataCard
        apiFetch={apiFetch}
        bottleId={data.historyBottleId}
        currentUserId={user?.id}
        wineId={wine?._id}
        vintage={vintage}
        scope="vintage"
        // "This vintage" is scoped through that bottle's own
        // vintage; an NV group of imported bottles may have none.
        vintageScopable={!!data.historyBottleVintage}
      />
    </CollapsibleBlock>
  );
  // What the vintage is worth, or the request to track it.
  const renderPrice = () => priceHistory.length > 0 ? (
    <PriceHistoryTimeline history={priceHistory} rates={rates} userCurrency={user?.preferences?.currency || 'USD'} />
  ) : (
    <PriceTrackingToggle bottleId={photoBottleId} vintage={vintage} />
  );
  // The page's parts, placed in one of two orders below: the bottles first
  // (flag bottlesFirst), or the wine, the vintage, then the bottles. `inside`
  // is placed at the end of a section's body, so it folds with the section.
  const renderWine = (inside = null) => (
    <>
      {/* 1. The wine: who made it, where, the grapes, the description. */}
      <section aria-labelledby="cvb-wine-title">
        <div className="cvb-h2-row">
          <h2 id="cvb-wine-title" className="cvb-h2">{t('cellarVintageBeta.wineTitle', 'The wine')}</h2>
          <CollapseToggle
            collapsed={isCollapsed('vintage.wine')}
            onToggle={() => toggle('vintage.wine')}
            label={t('cellarVintageBeta.wineTitle', 'The wine')}
            controls="cvb-wine-body"
          />
        </div>
        <div id="cvb-wine-body" className="cvb-section-body" hidden={isCollapsed('vintage.wine')}>
        {wine && !user?.isDemo && <OwnerInquiryCard apiFetch={apiFetch} wineId={wine._id} />}
        <CollapsibleBlock {...blockProps('vintage.tasting', t('bottleDetail.tastingProfile', 'Tasting profile'))}>
          <TastingProfileCard wine={wine} onReport={canSuggest ? () => setModal('report') : undefined} />
        </CollapsibleBlock>
        {renderRecord()}
        {inside}
        </div>
      </section>
    </>
  );
  // The sommelier's window with how to serve it, and the member's own.
  const renderWindows = () => (
    <>
      <div className="cvb-block">
        <span className="bd-section-label">{t('bottleDetail.sommMaturity')}</span>
        {!profileLoaded ? (
          <span className="bd-no-dates">{t('bottleDetail.loadingMaturity')}</span>
        ) : !profileReviewed ? (
          <div className="bd-maturity-pending">
            <span className="badge maturity-badge maturity-badge--pending">{t('bottleDetail.awaitingSommelier')}</span>
            <span className="bd-maturity-note">{t('bottleDetail.sommelierWillSet')}</span>
          </div>
        ) : (
          <div className="bd-maturity-reviewed">
            {/* An NV window with no purchase year to count from
                has no years to draw, and no status. */}
            {!nvUnanchored && (
              <MaturityTimeline
                profile={profile}
                anchorYear={anchorYear}
                status={maturityStatus}
                details={<MaturityPhaseTable profile={profile} anchorYear={anchorYear} />}
              />
            )}
            <WindowNote profile={profile} />
          </div>
        )}
        {/* The phase as the bottle page reads it: the window the bottles
            share first, then the sommelier's. */}
        <ServingLine wine={wine} phase={ownWindow?.status || (profileReviewed ? maturityStatus?.status : null) || null} />
      </div>
      <div className="cvb-block">
        <span className="bd-section-label">{t('cellarVintage.yourWindow', 'Your drink window')}</span>
        {bottles.length === 0 ? (
          <span className="cvb-muted">{t('cellarVintageBeta.noBottlesForWindow', 'Kept on the bottles; none left in this cellar.')}</span>
        ) : windowEdit ? (
          <DrinkWindowEditor
            initial={windowEdit.initial}
            axis={windowEdit.axis}
            labels={ownLabels}
            year={thisYear}
            canRemove={!!ownWindow}
            openSides={windowEdit.openSides}
            save={saveVintageWindow}
            // One window for every bottle here: the editor says how
            // many, as Edit vintage does.
            intro={t('editVintage.intro', { count: bottles.length })}
            saveLabel={t('editVintage.submit', 'Save for the vintage')}
            onCancel={closeWindowEditor}
            onSaved={closeWindowEditor}
          />
        ) : windowDiffers ? (
          <span className="cvb-muted">
            {t('cellarVintageBeta.windowDiffers', 'Differs between the bottles. Edit vintage sets one for all of them.')}
            {windowLink(t('cellarVintageBeta.windowSetForAll', 'Set one window for all'), { afterSentence: true })}
          </span>
        ) : !(from || to || peakFrom || peakUntil) ? (
          <span className="cvb-muted">
            {t('cellarVintageBeta.notSet', 'Not set yet.')}
            {windowLink(t('bottleDetail.windowSetOwn', 'Set your own window'), { afterSentence: true })}
          </span>
        ) : ownWindow ? (
          // The bottle page's own-window timeline, its status on the marker.
          <>
            <MaturityTimeline
              phases={getPersonalWindowPhases(ownWindow, ownLabels, thisYear)}
              status={ownWindow}
              statusLabel={personalWindowBadgeText(ownWindow, t)}
              year={thisYear}
            />
            {canEditVintage && (
              <button
                ref={windowActionRef}
                type="button"
                className="bd-somm-notes-btn dwe-link"
                onClick={openWindowEditor}
                aria-label={t('bottleDetail.windowAdjustLabel', 'Adjust your drink window')}
              >
                {t('bottleDetail.windowAdjust', 'Adjust')}
              </button>
            )}
          </>
        ) : (
          <span>
            <span>
              {from || to ? `${from || '…'}–${to || '…'}` : null}
              {(peakFrom || peakUntil) && (
                <span className="cellar-vintage-peak">{from || to ? DOT : ''}{t('cellarVintage.peak', 'peak {{range}}', { range: `${peakFrom || '…'}–${peakUntil || '…'}` })}</span>
              )}
            </span>
            {windowLink(t('bottleDetail.windowChange', 'Change'), { ariaLabel: t('bottleDetail.windowChangeLabel', 'Change your drink window') })}
          </span>
        )}
      </div>
    </>
  );
  const renderVintage = (inside = null) => (
    <>
      {/* 2. The vintage: the sommelier's window, what you keep for it. */}
      <section aria-labelledby="cvb-vintage-title">
        <div className="cvb-h2-row">
          <h2 id="cvb-vintage-title" className="cvb-h2">{t('cellarVintageBeta.vintageTitle', 'This vintage: {{vintage}}', { vintage: formatVintage(vintage, t) })}</h2>
          <CollapseToggle
            collapsed={isCollapsed('vintage.vintage')}
            onToggle={() => toggle('vintage.vintage')}
            label={t('cellarVintageBeta.vintageTitle', 'This vintage: {{vintage}}', { vintage: formatVintage(vintage, t) })}
            controls="cvb-vintage-body"
          />
        </div>
        <div id="cvb-vintage-body" className="cvb-section-body" hidden={isCollapsed('vintage.vintage')}>
        <div className="card cvb-vintage">
          {renderWindows()}
          <div className="cvb-block">
            <span className="bd-section-label">{t('common.notes')}</span>
            {notes.kind === 'shared' ? (
              <p className="cellar-vintage-notes">{notes.value}</p>
            ) : notes.kind === 'differs' ? (
              <span className="cvb-muted">
                {bottlesFirst
                  ? t('cellarVintageBeta.notesDifferAbove', 'Each bottle has its own note: see your bottles above.')
                  : t('cellarVintageBeta.notesDiffer', 'Each bottle has its own note: see the bottles below.')}
                {/* The notes are on the rows: a folded list opens from here too. */}
                {bottlesFolded && (
                  <>
                    {' '}
                    <button type="button" className="cvb-inline-link" onClick={() => { setShowAllBottles(true); expand('vintage.bottles'); }}>
                      {t('cellarVintageBeta.showBottles', { count: bottles.length })}
                    </button>
                  </>
                )}
              </span>
            ) : (
              <span className="cvb-muted">{t('cellarVintageBeta.noNotes', 'No notes yet.')}</span>
            )}
          </div>
          {/* What the vintage is worth, as on the bottle page — and,
              while nobody has priced it, the request to track it. */}
          {vintage !== 'NV' && vintage !== 'Unknown' && priceHistory !== null && (priceHistory.length > 0 || canTrackPrice) && (
            <div className="cvb-block">
              <span className="bd-section-label">{t('bottleDetail.priceEvolution')}</span>
              {renderPrice()}
            </div>
          )}
          {canEditVintage && (
            <button type="button" className="btn btn-secondary btn-small cvb-edit-vintage" onClick={() => setModal('edit')}>
              {t('cellarVintageBeta.editVintage', 'Edit vintage')}
            </button>
          )}
        </div>
        {renderPersonal()}
        {inside}
        </div>
      </section>
    </>
  );
  const rowMenu = (bottle, linkState) => (
    <BottleRowMenu
      bottle={bottle}
      cellarId={id}
      cellarHasRacks={!!data?.cellarHasRacks}
      canEdit={canEdit}
      canEditDetails={canEdit && !user?.isDemo}
      linkState={linkState}
      onOpen={(b) => setRowAction({ what: 'open', bottle: b })}
      onDrink={(b) => setRowAction({ what: 'drink', bottle: b })}
    />
  );
  // The bottles in one card; `heading` is its title where no section has one,
  // `end` closes it.
  const renderBottleCard = (heading = null, end = null) => (
    <div className="card cvb-bottles">
      {heading}
      {stockItems.length > 0 && <div className="cvb-stock">{stockItems}</div>}
      {bottles.length === 0 ? (
        <p className="cellar-vintage-empty">{t('cellarVintage.noneLeft', 'None of this vintage left in this cellar.')}</p>
      ) : (
        <>
          {/* One toggle that stays put: focus never falls off a
              button that vanished under the keyboard. */}
          {foldable && (
            <button
              type="button"
              className="cvb-bottles-toggle"
              aria-expanded={!bottlesFolded}
              aria-controls="cvb-bottle-list"
              onClick={() => setShowAllBottles(bottlesFolded)}
            >
              {bottlesFolded
                ? t('cellarVintageBeta.showBottles', { count: bottles.length })
                : t('cellarVintageBeta.hideBottles', 'Fold the list')}
              <span aria-hidden="true">{bottlesFolded ? ' ▾' : ' ▴'}</span>
            </button>
          )}
          {!bottlesFolded && (bottlesFirst || newPages ? (
            <VintageBottleTable
              id="cvb-bottle-list"
              bottles={bottles}
              cellarId={id}
              fromPath={pagePath}
              cellarList={cellarList}
              showNote={notes.kind === 'differs'}
              canEdit={canEdit && !user?.isDemo}
              onPurchaseSaved={() => { setNotice(t('bulk.purchaseDoneTitle', 'Purchase details saved')); load(); }}
              rowMenu={newPages ? rowMenu : null}
            />
          ) : (
            <ul id="cvb-bottle-list" className="cvb-bottle-list">
              {bottles.map((b) => (
                <BottleRow key={b._id} bottle={b} cellarId={id} fromPath={pagePath} cellarList={cellarList} showNote={notes.kind === 'differs'} />
              ))}
            </ul>
          ))}
        </>
      )}
      {end}
    </div>
  );
  const renderBottles = () => (
    <>
      {/* 3. The bottles: where they sit, what came and went, what was
          paid — once, at the head of the list (the page label above
          already says how many) — then one row each with what differs
          between them. A long list starts folded: the stock line is
          the glance, the rows are a tap away. */}
      <section aria-labelledby="cvb-bottles-title">
        <div className="cvb-h2-row">
          <h2 id="cvb-bottles-title" className="cvb-h2">{t('cellarVintage.bottlesTitle', 'Your bottles')}</h2>
          <CollapseToggle
            collapsed={isCollapsed('vintage.bottles')}
            onToggle={() => toggle('vintage.bottles')}
            label={t('cellarVintage.bottlesTitle', 'Your bottles')}
            controls="cvb-bottles-body"
          />
        </div>
        <div id="cvb-bottles-body" className="cvb-section-body" hidden={isCollapsed('vintage.bottles')}>
        {renderBottleCard()}
        {!bottlesFirst && renderHistory()}
        </div>
      </section>
    </>
  );
  const renderHistory = () => (
    <>
      {/* What happened to the bottles already drunk, and the other
          vintages of the wine as links to their own pages. */}
      {data.historyBottleId && (
        <CollapsibleBlock {...blockProps('vintage.history', t('cellarVintageBeta.historyLabel', 'Drunk and other vintages'))}>
          <LotHistory
            apiFetch={apiFetch}
            bottleId={data.historyBottleId}
            vintage={vintage}
            isOwner={cellar?.userRole === 'owner'}
            vintagePage={{ cellarId: id, fromPath: pagePath, consumedCount: data.consumedCount || 0, ...(newPages ? { drunkOnly: true } : {}) }}
          />
        </CollapsibleBlock>
      )}
    </>
  );
  const renderReviews = () => (
    <>
      {/* Reviews of the wine, this vintage first — as on the bottle page. */}
      {wine && (
        <CollapsibleBlock {...blockProps('vintage.reviews', t('reviews.communityReviews', 'Reviews'))}>
          <WineReviewsCard wine={wine} vintage={vintage} communityRating={wine.communityRating} />
        </CollapsibleBlock>
      )}
    </>
  );

  // Flag winePages: the bottles across the page, then one kind of card in two
  // columns — when to drink it and how it tastes, then the rest.
  const priceShown = vintage !== 'NV' && vintage !== 'Unknown' && priceHistory !== null && (priceHistory.length > 0 || canTrackPrice);
  const renderCards = () => (
    <>
      <div className="wp-first">
        <CollapsibleBlock {...blockProps('vintage.bottles', t('cellarVintage.bottlesTitle', 'Your bottles'))}>
          {renderBottleCard(
            <h2>{t('cellarVintage.bottlesTitle', 'Your bottles')}</h2>,
            notes.kind === 'shared' && (
              <div className="wp-block">
                <span className="bd-section-label">{t('common.notes')}</span>
                <p className="cellar-vintage-notes">{notes.value}</p>
              </div>
            ),
          )}
        </CollapsibleBlock>
      </div>
      <div className="wp-grid">
        <div className="wp-col">
          {wine && !user?.isDemo && <OwnerInquiryCard apiFetch={apiFetch} wineId={wine._id} />}
          <CollapsibleBlock {...blockProps('vintage.vintage', t('wineDetail.whenToDrink', 'When to drink'))}>
            <section className="card cvb-vintage">
              <h2>{t('wineDetail.whenToDrink', 'When to drink')}</h2>
              {renderWindows()}
            </section>
          </CollapsibleBlock>
          <CollapsibleBlock {...blockProps('vintage.tasting', t('bottleDetail.tastingProfile', 'Tasting profile'))}>
            <TastingProfileCard wine={wine} bars onReport={canSuggest ? () => setModal('report') : undefined} />
          </CollapsibleBlock>
        </div>
        <div className="wp-col">
          {renderHistory()}
          {renderPersonal()}
          {priceShown && (
            <CollapsibleBlock {...blockProps('vintage.price', t('bottleDetail.priceEvolution'))}>
              <section className="card wp-card">
                <h2>{t('bottleDetail.priceEvolution')}</h2>
                {renderPrice()}
              </section>
            </CollapsibleBlock>
          )}
          {renderRecord()}
          {renderReviews()}
          {wine?.slug && !isDraft && (
            <NextPageLink
              to={`/wines/${wine.slug}`}
              state={{ fromVintage: pagePath, ...(cellarList ? { cellarList } : {}) }}
              title={t('winePages.toWine', 'The wine page')}
              hint={t('winePages.toWineHint', 'Where it comes from, similar wines and discussions')}
            />
          )}
        </div>
      </div>
    </>
  );

  return (
    <div className={`cellar-detail-page cellar-vintage-page cvb-page${!loading && data && hasActions ? ' cvb-page--bar' : ''}${newPages ? ' wp-page' : ''}`}>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
          <button type="button" className="btn btn-small btn-secondary" style={{ marginLeft: '0.75rem' }} onClick={() => setError(null)} aria-label={t('common.close', 'Close')}><Icon icon={X} size="sm" /></button>
        </div>
      )}
      {/* The wine first, as on a bottle's page; the photo opens the gallery. */}
      <WineHeader
        backTo={cellarList || `/cellars/${id}`}
        backLabel={listIsThisCellar ? t('history.backTo', { cellarName: cellar?.name || '…' }) : t('bottleDetail.backToCellar', 'Back to cellar')}
        actions={headerActions}
        loading={loading}
        title={title}
        userColor={cellar?.userColor}
        origin={wine ? <>
          {/* A wine whose producer is not confirmed yet says so, as on a bottle's page. */}
          {wine.producer || <em className="bd-producer-pending">{t('bottleDetail.producerPending')}</em>}
          {[taxonomyName(wine.region, taxonomyNames), taxonomyName(wine.country, taxonomyNames)].filter(Boolean).map((part) => `${DOT}${part}`).join('')}
        </> : null}
        kind={t('cellarVintageBeta.kind', 'Vintage')}
        wine={wine}
        vintage={vintage}
        phase={newPages && !windowDiffers && !nvUnanchored ? <MaturityPill own={ownWindow} sommelier={profileReviewed ? maturityStatus : null} /> : null}
        line={cellar ? (bottles.length > 0
          ? t('cellarVintageBeta.kindLine', { count: bottles.length, cellar: cellar.name })
          : t('cellarVintageBeta.kindLineNone', 'This wine and year · none left in {{cellar}}', { cellar: cellar.name })) : null}
        photoSrc={heroSrc}
        onOpenPhoto={() => setPhotosOpen(true)}
      />

      {/* No cellar menu here: it belongs to the cellar, not to the wine, and
          "Back to the cellar" above already leads there. */}

      {notice && (
        <div className="alert alert-success cellar-vintage-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="cellar-vintage-notice-close" aria-label={t('common.close', 'Close')} onClick={() => setNotice(null)}><Icon icon={X} size="sm" /></button>
        </div>
      )}
      {drunkNotice && (
        <BottleUndoNotice
          key={`${drunkNotice.bottleId}:${drunkNotice.at}`}
          floating
          notice={drunkNotice}
          cellarId={id}
          onUndone={load}
          onDismiss={() => setDrunkNotice(null)}
        />
      )}

      {loading ? (
        <div className="loading">{t('common.loading')}</div>
      ) : !data ? null : (
        <>
          {newPages && <VintageButtons vintages={ownVintages} current={vintage} wineId={wineId} cellarId={id} linkState={cellarList ? { cellarList } : undefined} />}
          {newPages ? renderCards() : bottlesFirst ? (
            // What is in the cellar first, across the page; then the vintage
            // and the wine side by side (one column on a phone). Every card
            // sits inside one of the three sections and folds with it: what
            // was drunk and the other vintages under the vintage, the reviews
            // under the wine.
            <>
              <div className="cvb-first">{renderBottles()}</div>
              <div className="cvb-grid">
                <div className="cvb-col">
                  {renderVintage(renderHistory())}
                </div>
                <div className="cvb-col">
                  {renderWine(renderReviews())}
                </div>
              </div>
            </>
          ) : (
            <div className="cvb-grid">
              <div className="cvb-col">
                {renderWine()}
              </div>
              <div className="cvb-col">
                {renderVintage()}
                {renderBottles()}
                {renderReviews()}
              </div>
            </div>
          )}
        </>
      )}

      {/* Phone: the actions in a bar that stays in reach. */}
      {!loading && data && hasActions && (
        <div className="bd-mobile-actions cvb-mobile-actions">
          {canDrink && (
            <button type="button" className="bd-mobile-action-btn bd-mobile-action-consume" onClick={() => setModal('drink')}>
              <Icon icon={LogOut} size="lg" /> {t('cellarVintageBeta.drinkShort', 'Drink')}
            </button>
          )}
          {canEditVintage && (
            <button type="button" className="bd-mobile-action-btn bd-mobile-action-edit" onClick={() => setModal('edit')}>
              {t('cellarVintageBeta.editVintage', 'Edit vintage')}
            </button>
          )}
          {moreMenu('bar')}
        </div>
      )}

      <Suspense fallback={null}>
        {modal === 'drink' && (
          <DrinkOneModal bottles={bottles} wineName={title} placesKnown={data?.placesKnown !== false} onClose={() => setModal(null)} onDone={handleDrunk} />
        )}
        {rowAction?.what === 'drink' && (
          <DrinkOneModal bottles={[rowAction.bottle]} wineName={title} onClose={() => setRowAction(null)} onDone={handleDrunk} />
        )}
        {rowAction?.what === 'open' && (
          <PreservationPickerModal
            inRack={!!rowAction.bottle.rackInfo}
            confirmLabel={t('openBottle.confirmBtn', 'Open bottle')}
            busy={opening}
            onConfirm={handleOpen}
            onClose={() => setRowAction(null)}
          />
        )}
        {modal === 'pickList' && (
          <AddToPickListModal choices={pickable} onClose={() => setModal(null)} onDone={() => setModal(null)} />
        )}
        {modal === 'edit' && (
          <EditVintageModal
            bottles={bottles}
            title={title}
            onClose={() => setModal(null)}
            onDone={() => { setModal(null); setNotice(t('cellarVintageBeta.savedNote', 'Saved for the vintage.')); load(); }}
          />
        )}
        {modal === 'add' && addTemplate && (
          <AddMoreBottlesModal
            bottle={addTemplate}
            onClose={() => setModal(null)}
            onAdded={(n, vintage, ids) => {
              setModal(null);
              setNotice(<AddedMoreNote count={n} vintage={vintage} ownVintage={addTemplate.vintage} ids={ids} cellarId={id} hasRacks={placements.length > 0} />);
              load();
            }}
          />
        )}
        {(modal === 'report' || modal === 'reportWine') && wine && (
          <ReportWineModal
            wine={wine}
            defaultReason={modal === 'report' ? 'wrong_tasting_profile' : null}
            onSuggestFix={canSuggest ? () => { setModal(null); expand('vintage.wine', 'vintage.record'); setSuggestSignal((n) => n + 1); } : undefined}
            onClose={() => setModal(null)}
          />
        )}
        {modal === 'recommend' && wine && (
          <RecommendWineModal wineId={wine._id} wineName={wine.name} onClose={() => setModal(null)} />
        )}
        {modal === 'barcode' && barcodeTargets.length > 0 && (
          <BarcodeScanModal
            bottles={barcodeTargets}
            otherCount={bottles.length - barcodeTargets.length}
            onClose={() => setModal(null)}
            onSaved={(code, { done, total } = { done: 1, total: 1 }) => {
              setModal(null);
              if (done < total) {
                setNotice(code
                  ? t('barcodeScan.savedSome', { count: done, total, code })
                  : t('barcodeScan.removedSome', { count: done, total }));
              } else if (!code) {
                setNotice(t('barcodeScan.removed', 'Barcode removed.'));
              } else {
                // "all" only when it went on every bottle of the vintage.
                setNotice(done < bottles.length
                  ? t('barcodeScan.savedOn', { count: done, code })
                  : t('barcodeScan.savedAll', { count: done, code }));
              }
              load();
            }}
          />
        )}
        {/* A photo of this vintage's label: filed under a bottle of the
            vintage, shown on every bottle of it, reviewed before others see it. */}
        {/* The shared top's photo: this vintage's gallery, else the hero
            with its credit. */}
        {photosOpen && (
          <Modal title={t('wineHeader.photos', 'Photos')} onClose={() => setPhotosOpen(false)} showClose trapFocus>
            {photoBottleId && !galleryEmpty ? (
              <ImageGallery ref={galleryRef} bottleId={photoBottleId} vintage={vintage} vintageScope size="large" onEmpty={() => setGalleryEmpty(true)} />
            ) : heroSrc && (
              <div className="bd-wine-image-wrap">
                <AuthImage src={heroSrc} alt={title} className="bd-wine-image" />
                {heroCredit && <span className="bd-wine-image-credit">{heroCredit}</span>}
              </div>
            )}
          </Modal>
        )}
        {photoOpen && wine && photoBottleId && (
          <Modal title={t('cellarVintageBeta.addPhoto', 'Add a photo of this vintage')} onClose={closePhoto} showClose trapFocus>
            <p className="cvb-photo-hint">{t('cellarVintageBeta.photoHint', 'A photo of this vintage’s label. It shows on all your bottles of this vintage.')}</p>
            <ImageUpload
              bottleId={photoBottleId}
              wineDefinitionId={wine._id}
              onUploadComplete={refreshPhotos}
              onProcessingComplete={refreshPhotos}
            />
            <p className="cvb-photo-hint">{reviewed
            ? t('bottleDetail.imageNotice', 'Images are reviewed by an admin before being added to the shared wine registry, where they will be visible to all Cellarion users.')
            : t('bottleDetail.imageNoticeUnreviewed', 'Photos are added to the wine registry as soon as you upload them, where everyone on this server can see them.')}</p>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" onClick={closePhoto}>{t('common.done', 'Done')}</button>
            </div>
          </Modal>
        )}
      </Suspense>
      {journalBottle && (
        <JournalPrompt bottle={journalBottle} onDone={() => { setJournalBottle(null); load(); }} />
      )}
    </div>
  );
}

/**
 * One bottle of the vintage: what differs between them — where it sits, the
 * size when it is not a standard bottle, the price, the shop, when it was
 * bought, open or spoken for, and its own note when the bottles do not share
 * one. The row opens the bottle's own page, which leads back here.
 */
function BottleRow({ bottle, cellarId, fromPath, cellarList, showNote }) {
  const { t } = useTranslation();
  const slot = slotLabel(bottle.rackInfo, t);
  const facts = [
    bottle.bottleSize && bottle.bottleSize !== DEFAULT_SIZE ? bottleSizeLabel(bottle.bottleSize, t) : null,
    filled(bottle.price) ? `${formatPrice(bottle.price)} ${bottle.currency || ''}`.trim() : null,
    filled(bottle.purchaseLocation) ? bottle.purchaseLocation : null,
    bottle.purchaseDate ? formatDay(bottle.purchaseDate, { year: 'numeric', month: 'short' }) : null,
  ].filter(Boolean);
  const open = bottle.openedAt && bottle.status === 'active';
  const reserved = bottle.status === 'active' && isReserved(bottle);
  const note = showNote ? (bottle.notes || '').split('\n')[0].trim() : '';

  return (
    <li>
      <Link to={`/cellars/${cellarId}/bottles/${bottle._id}`} state={cellarList ? { fromVintage: fromPath, cellarList } : { fromVintage: fromPath }} className="cvb-bottle">
        <span className="cvb-bottle-main">
          <span className="cvb-bottle-slot"><Icon icon={MapPin} size="sm" /> {slot}</span>
          {facts.length > 0 && <span className="cvb-bottle-facts">{facts.join(DOT)}</span>}
          {note && <span className="cvb-bottle-note">{note}</span>}
        </span>
        {(open || reserved) && (
          <span className="cvb-bottle-badges">
            {open && (
              <span className={`badge open-bottle-badge open-bottle-badge--${freshnessStatus(bottle) || 'ok'}`}>
                <Icon icon={Wine} size={12} /> {t('bottleCard.openBadge', '{{glasses}} gl · {{days}}d', { glasses: glassesLeft(bottle), days: Math.max(0, daysLeft(bottle) ?? 0) })}
              </span>
            )}
            {reserved && (
              <span className="badge reserved-badge" title={reservationSummary(bottle, t)}>
                <Icon icon={Bookmark} size={12} /> {bottle.reservedUntil != null
                  ? t('bottleCard.reservedUntil', { year: bottle.reservedUntil })
                  : t('bottleCard.reserved')}
              </span>
            )}
          </span>
        )}
        {/* Each bottle still has its own page: its price, slot, opening it. */}
        <span className="cvb-bottle-open">{t('cellarVintageBeta.viewBottle', 'View bottle')} <span aria-hidden="true">›</span></span>
      </Link>
    </li>
  );
}

export default CellarVintage;
