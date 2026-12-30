import { useState, useEffect, useRef, Suspense } from 'react';
import { lazy } from '../utils/lazyWithReload';
import { useParams, useNavigate, Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getBottle, consumeBottle, setBottleDefaultImage, undoBottle, openBottle, restoreBottle, markBottleArrived } from '../api/bottles';
import { TRASH_DAYS } from '../utils/trash';
import { withinRestoreWindow } from '../utils/restoreWindow';
import { wineRequestState } from '../utils/wineRequestState';
import { bottleNoticeName } from '../components/BottleUndoNotice';
import { lookupMaturityProfile, lookupPriceHistory } from '../api/somm';
import { isOnOrder, formatArrivalMonth, isArrivalLate } from '../utils/onOrder';
import { isReserved, reservationSummary } from '../utils/reservation';
import OpenBottlePanel from '../components/bottle/OpenBottlePanel';
import TakeOutOfRackChoice, { takeOutState } from '../components/bottle/TakeOutOfRackChoice';
import ShowInCellarButton, { ShowInCellarNotice, useShowInCellar } from '../components/bottle/ShowInCellar';
import { PRESERVATION_METHODS } from '../utils/openBottle';
import { fetchRates } from '../utils/currency';
import SITE_URL from '../config/siteUrl';
import { API_URL } from '../api/apiConstants';
import ShareButton from '../components/ShareButton';
import Icon from '../components/Icon';
import { ArrowRightLeft, EllipsisVertical, ImagePlus, ListPlus, LogOut, Plus, RefreshCw, RotateCcw, ScanBarcode, SquarePen, Truck, Undo2, Wine, X } from 'lucide-react';
import HeroImage from '../components/bottle/HeroImage';
import WineHeader from '../components/WineHeader';
import Modal from '../components/Modal';
import ConsumedDetails from '../components/bottle/ConsumedDetails';
import EditForm from '../components/bottle/EditForm';
import ViewDetails from '../components/bottle/ViewDetails';
import BottlePlace from '../components/bottle/BottlePlace';
import DraftWineBanner from '../components/bottle/DraftWineBanner';
import BottleFacts from '../components/winePages/BottleFacts';
import MaturityPill from '../components/winePages/MaturityPill';
import { useFeature } from '../utils/featureFlags';
import { bottlePhase } from '../utils/bottlePhase';
import { getMyWineProposals } from '../api/wineProposals';
import BottleJourney from '../components/BottleJourney';
import OwnerInquiryCard from '../components/bottle/OwnerInquiryCard';
import DeclinedFixCard from '../components/bottle/DeclinedFixCard';
import DeclinedRequestCard from '../components/bottle/DeclinedRequestCard';
import PersonalDataCard from '../components/bottle/PersonalDataCard';
import LotHistory from '../components/bottle/LotHistory';
import TastingProfileCard from '../components/bottle/TastingProfileCard';
import WineReviewsCard from '../components/bottle/WineReviewsCard';
import CollapsibleBlock from '../components/CollapsibleBlock';
import { useCollapsedBlocks } from '../utils/collapsedBlocks';
import { useContributionReviewed } from '../utils/contributionReview';
import DialogBox from '../components/DialogBox';
import JournalPrompt, { journalPromptOptedOut } from '../components/JournalPrompt';
import { formatVintage } from '../utils/vintage';
import AddedMoreNote from '../components/AddedMoreNote';
import { DOT } from '../utils/dot';
import { producerOnLabel, otherProducerWords } from '../utils/producerNames';
import useTaxonomyNames from '../hooks/useTaxonomyNames';
import { taxonomyName } from '../utils/taxonomyName';
import './BottleDetail.css';
import '../components/winePages/winePages.css';
import { isSafeInternalPath } from '../utils/postLoginRedirect';
import { backPlaceLabel, cellarListFrom, RETURNING } from '../utils/useBackHere';
import { keepSweetnessReading } from '../utils/sweetnessCategory';

// Lazy-load heavy components only needed on user interaction
const ReportWineModal = lazy(() => import('../components/ReportWineModal'));
const MoveBottleModal = lazy(() => import('../components/MoveBottleModal'));
const ChangeWineModal = lazy(() => import('../components/ChangeWineModal'));
const ConsumeModal = lazy(() => import('../components/ConsumeModal').then(m => ({ default: m.ConsumeModal })));
const RecommendWineModal = lazy(() => import('../components/RecommendWineModal'));
const AddMoreBottlesModal = lazy(() => import('../components/AddMoreBottlesModal'));
const AddToPickListModal = lazy(() => import('../components/AddToPickListModal'));
const BarcodeScanModal = lazy(() => import('../components/BarcodeScanModal'));
const ImageUpload = lazy(() => import('../components/ImageUpload'));

function BottleDetail() {
  const { t, i18n } = useTranslation();
  const taxonomyNames = useTaxonomyNames();
  const { id: cellarId, bottleId } = useParams();
  const { apiFetch, user } = useAuth();
  // The short page: only what belongs to this bottle.
  const newPages = useFeature('winePages');
  const [photosOpen, setPhotosOpen] = useState(false);
  const [photoAddOpen, setPhotoAddOpen] = useState(false);
  // Whether "Add a photo" says a curator reviews the photo or that it is
  // public at once, as the edit form's upload and the vintage page's do.
  const contributionReviewed = useContributionReviewed();
  const defaultChanged = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();
  const fromHistory = location.state?.fromHistory === true;
  const fromChat = location.state?.fromChat === true;
  // Any other page that opened this one (racks, the room, a pick list,
  // statistics, all bottles) hands over where it is and which page it is, so
  // the back link returns there instead of to the bottle list. In-app paths
  // only — the same check the post-login return uses — and only known pages;
  // the label is looked up here, so it follows a language switch.
  const handedPlace = backPlaceLabel(location.state?.backFrom);
  const handedBack = handedPlace && isSafeInternalPath(location.state?.backTo)
    ? { to: location.state.backTo, label: t(handedPlace[0], handedPlace[1]) }
    : null;
  // After an action that ends the visit (Drink, Delete, Move), go back to the
  // cellar list the visit started from when that list handed itself over
  // (directly, or through the vintage page) — as a coming back, so its scope
  // ("all my cellars"), filters and place are restored the way Back restores
  // them. Otherwise this bottle's own cellar list. The notice (with Undo)
  // rides along either way.
  const cellarList = cellarListFrom(location.state);
  const leaveToList = (bottleNotice) => {
    const notice = bottleNotice ? { bottleNotice } : {};
    if (cellarList) navigate(cellarList, { state: { ...RETURNING, ...notice } });
    else navigate(`/cellars/${cellarId}`, bottleNotice ? { state: notice } : undefined);
  };
  // Opened from a row on the vintage page: back goes there.
  // Only an in-app cellar path is taken from the router state.
  const fromVintage = typeof location.state?.fromVintage === 'string' && location.state.fromVintage.startsWith('/cellars/')
    ? location.state.fromVintage
    : null;
  // Opened from the pencil in the vintage page's bottle table: straight into
  // the edit form, and back to the vintage page once it is saved or
  // cancelled — the edit was the errand. 'pending' until the bottle has
  // loaded, 'open' while that form is up, then done: a later reload opens
  // the ordinary view.
  const editErrand = useRef(location.state?.edit === true && fromVintage ? 'pending' : null);
  const [bottle, setBottle] = useState(null);
  const [userRole, setUserRole] = useState(null);
  const [cellarColor, setCellarColor] = useState(null);
  const [rackInfo, setRackInfo] = useState(null);
  const showInCellar = useShowInCellar(cellarId, bottleId, rackInfo); // cellar lights, early access
  // Whether the cellar has any rack: an unplaced bottle offers "Place in a
  // rack" only then.
  const [cellarHasRacks, setCellarHasRacks] = useState(false);
  // The other active bottles of this wine and vintage in the viewer's own
  // cellars (from the bottle response) — drives the edit form's "also apply
  // the drink window and price to the other N" checkbox, and the outcome
  // banner after such a save.
  const [lotSiblingIds, setLotSiblingIds] = useState([]);
  const [lotMsg, setLotMsg] = useState(null);
  const [vintageProfile, setVintageProfile] = useState(null);
  // Bumped when the consumed card shares the bottle as a review: the reviews card reloads.
  const [reviewsVersion, setReviewsVersion] = useState(0);
  const [priceHistory, setPriceHistory] = useState(null);
  const [currentRelease, setCurrentRelease] = useState(null);
  const [rates, setRates] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(false);
  const [consumeOpen, setConsumeOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [changeWineOpen, setChangeWineOpen] = useState(false);
  // The wine "Change wine" opens with: the one a curator named (a question,
  // a reply, a fix that was not applied), or none.
  const [changeWineTo, setChangeWineTo] = useState(null);
  // The viewer's own suggested fixes for this wine, as the wine record
  // section read them, with the wine they are about.
  const [myProposals, setMyProposals] = useState({ wineId: null, rows: [] });
  // The short page (flag winePages) has no wine record section to bring them.
  const loadedWineId = bottle?.wineDefinition?._id || null;
  useEffect(() => {
    if (!newPages || !loadedWineId || user?.isDemo) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await getMyWineProposals(apiFetch, loadedWineId);
        const body = await res.json();
        if (!cancelled && res.ok) setMyProposals({ wineId: loadedWineId, rows: body.proposals || [] });
      } catch { /* the page works without them */ }
    })();
    return () => { cancelled = true; };
  }, [newPages, loadedWineId, apiFetch, user?.isDemo]);
  const [bdMoreOpen, setBdMoreOpen] = useState(false); // ⋮ overflow (Move, Added by mistake)
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [arriveBusy, setArriveBusy] = useState(false);
  const [restoreError, setRestoreError] = useState(null);
  const [mistakeOpen, setMistakeOpen] = useState(false);
  const [mistakeBusy, setMistakeBusy] = useState(false);
  // Bumped to send the reader to the wine record in "suggest a fix" mode —
  // wrong DATA is corrected there, with the right value, not reported in prose.
  const [suggestFixSignal, setSuggestFixSignal] = useState(0);
  // Cards that fold to their title row and stay folded, as on the vintage
  // page. The SAME block names as there: the same card folded on
  // one page is folded on the other — "the stuff I don't want to see" is not
  // per page. Remembered on the account (preferences.collapsedBlocks).
  const { isCollapsed, toggle: toggleBlock, expand: expandBlocks } = useCollapsedBlocks({ startFolded: newPages });
  const blockProps = (blockId, label) => ({ id: blockId, label, collapsed: isCollapsed(blockId), onToggle: () => toggleBlock(blockId) });
  // What the last draft publish / attach did; survives the refetch that
  // unmounts the draft banner.
  const [draftNotice, setDraftNotice] = useState(null);
  const [addMoreOpen, setAddMoreOpen] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const [barcodeOpen, setBarcodeOpen] = useState(false);
  const [addMoreMsg, setAddMoreMsg] = useState(null); // success banner after "Add more bottles"
  const [reportWineOpen, setReportWineOpen] = useState(false);
  const [reportDefaultReason, setReportDefaultReason] = useState(null);
  const [recommendOpen, setRecommendOpen] = useState(false);
  const [journalPromptOpen, setJournalPromptOpen] = useState(false);
  // What the list we go back to should say (with Undo) about this bottle —
  // held while the journal prompt is open, handed over as router state.
  const leaveNoticeRef = useRef(null);
  const [openPickerOpen, setOpenPickerOpen] = useState(false);
  const [openingMethod, setOpeningMethod] = useState('coravin');
  // "Take it out of the rack": null follows the method's default (Coravin
  // stays in its slot); true/false once ticked or unticked. Each opening of
  // the dialog starts from the default again.
  const [takeOutTouched, setTakeOutTouched] = useState(null);
  useEffect(() => { if (openPickerOpen) setTakeOutTouched(null); }, [openPickerOpen]);
  const takeOut = takeOutState(openingMethod, takeOutTouched);
  const [openingBusy, setOpeningBusy] = useState(false);
  const [pendingImage, setPendingImage] = useState(null);
  const [defaultImage, setDefaultImage] = useState(null);
  // The vintage's official photo with its credit, and the viewer's own photo
  // of another vintage as the last resort.
  const [vintageImage, setVintageImage] = useState(null);
  const [otherVintageImage, setOtherVintageImage] = useState(null);

  useEffect(() => {
    fetchBottle();
  }, [bottleId]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchBottle = async () => {
    // Every load starts from the view: the lot banner goes and an open edit
    // form closes. (Another bottle is another page: see BottlePage below.)
    setLotMsg(null);
    setEditing(false);
    try {
      const res = await getBottle(apiFetch, bottleId);
      const data = await res.json();
      if (res.ok) {
        setBottle(data.bottle);
        setUserRole(data.userRole);
        setCellarColor(data.cellarColor || null);
        setCurrentRelease(data.currentRelease || null);
        // The bottle's rack placement arrives ON the bottle response: the
        // server finds it with one indexed query, where finding it in the
        // browser would download every rack with all slots plus the full 3D
        // layout — the two heaviest requests on this page — on every open,
        // enough for an ordinary editing session to hit the API rate limit.
        setRackInfo(data.rackInfo || null);
        setCellarHasRacks(!!data.cellarHasRacks);
        setLotSiblingIds(Array.isArray(data.lotSiblingIds) ? data.lotSiblingIds : []);
        if (editErrand.current === 'pending') {
          // The rule canEdit below applies: an owner or editor, a bottle in
          // the cellar or on order.
          const editable = ['owner', 'editor'].includes(data.userRole)
            && (data.bottle?.status === 'active' || isOnOrder(data.bottle));
          editErrand.current = editable ? 'open' : null;
          if (editable) setEditing(true);
        }
        // The photos are what THIS answer says, also when it says "none": a
        // reload after the photo went must not keep showing it.
        const absolute = (url) => (!url ? null : url.startsWith('http') ? url : `${API_URL}${url}`);
        setPendingImage(absolute(data.pendingImageUrl));
        setDefaultImage(absolute(data.defaultImageUrl));
        setVintageImage(data.vintageImageUrl
          ? { url: absolute(data.vintageImageUrl), credit: data.vintageImageCredit || null }
          : null);
        setOtherVintageImage(absolute(data.otherVintageImageUrl));
        // Fetch the sommelier maturity profile. NV bottles (non-vintage
        // Champagne / Cap Classique blends) get a profile too — somms can set a
        // drink window for them — so we fetch it for NV as well; only truly
        // unknown vintages are skipped. Price history stays vintage-specific.
        const wine = data.bottle?.wineDefinition;
        const vintage = data.bottle?.vintage;
        if (wine?._id && vintage && vintage !== 'Unknown') {
          fetchVintageProfile(wine._id, vintage);
          if (vintage !== 'NV') {
            fetchPriceHistory(wine._id, vintage);
            fetchRates().then(r => { if (r) setRates(r); });
          }
        }
      } else {
        setError(data.error || 'Failed to load bottle');
      }
    } catch {
      setError('Network error');
    } finally {
      setLoading(false);
    }
  };

  const fetchVintageProfile = async (wineId, vintage) => {
    try {
      const res = await lookupMaturityProfile(apiFetch, wineId, vintage);
      const data = await res.json();
      if (res.ok) setVintageProfile(data.profile);
    } catch {
      // Non-critical — silently ignore
    }
  };

  const fetchPriceHistory = async (wineId, vintage) => {
    try {
      const res = await lookupPriceHistory(apiFetch, wineId, vintage);
      const data = await res.json();
      if (res.ok) setPriceHistory(data.history || []);
      else setPriceHistory([]);
    } catch {
      setPriceHistory([]);
    }
  };

  // The page's own bottle replaced by a write's answer: the wine keeps the
  // sweetness reading the page read with it (utils/sweetnessCategory).
  const takeBottle = (updated) => setBottle((prev) => (updated && typeof updated === 'object'
    ? { ...updated, wineDefinition: keepSweetnessReading(prev?.wineDefinition, updated.wineDefinition) }
    : updated));

  // Moved to Other from the edit form or a drunk bottle's editor: the page
  // shows the drink as Other at once. Not a reload: that closes an open edit
  // form, and the move's message with it. A draft also loses its type and
  // colour on the server (services/wineDraftOps), so its editor opens on Other.
  const markWineOther = ({ draft = false } = {}) => setBottle((prev) => (prev?.wineDefinition && typeof prev.wineDefinition === 'object'
    ? { ...prev, wineDefinition: { ...prev.wineDefinition, nonWine: true, ...(draft ? { type: null, colour: null } : {}) } }
    : prev));

  // The errand from the vintage page's table ends where it began; a copy to
  // the other bottles that failed stays here, where its banner says so.
  const endEditErrand = () => {
    editErrand.current = null;
    navigate(fromVintage, { state: cellarList ? { ...RETURNING, cellarList } : RETURNING });
  };

  const handleBottleUpdated = (updated, lotOutcome = null) => {
    if (editErrand.current === 'open' && !lotOutcome?.error) { endEditErrand(); return; }
    editErrand.current = null;
    takeBottle(updated);
    setEditing(false);
    setLotMsg(lotOutcome);
  };

  // The name the list's notice uses for this bottle ("Château X 2018").
  const noticeName = () => bottleNoticeName(bottle);

  // "Added by mistake?" / "Cancel order": the bottle goes to the cellar's
  // Recently deleted (POST /:id/undo trashes it), not away for good — the
  // same TRASH_DAYS way back as a delete from the cellar list. The list it
  // returns to offers Undo at once.
  const handleMistakeConfirm = async () => {
    if (mistakeBusy) return;
    setMistakeBusy(true);
    try {
      const res = await undoBottle(apiFetch, bottleId);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.batchId) {
        // cellarId: the batch is in THIS cellar's Recently deleted, also when the
        // list it returns to is another cellar's "all my cellars" view.
        const bottleNotice = { kind: 'deleted', bottleId, batchId: data.batchId, cellarId, name: noticeName(), onOrder: isOnOrder(bottle) };
        // A cancelled order goes back to the list it came from.
        if (isOnOrder(bottle)) navigate(`/cellars/${cellarId}/on-order`, { state: { bottleNotice } });
        else leaveToList(bottleNotice);
      } else {
        setMistakeOpen(false);
        setError(data.error || t('bottleDetail.mistakeError', 'Could not move the bottle to Recently deleted. Please try again.'));
        setMistakeBusy(false);
      }
    } catch {
      setMistakeOpen(false);
      setError(t('bottleDetail.mistakeError', 'Could not move the bottle to Recently deleted. Please try again.'));
      setMistakeBusy(false);
    }
  };

  const handleOpenBottle = async () => {
    setOpeningBusy(true);
    try {
      // Only a bottle in a rack has a slot to leave.
      const res = await openBottle(apiFetch, bottleId, openingMethod, rackInfo ? { takeOutOfRack: takeOut } : {});
      const data = await res.json();
      if (res.ok) {
        // Out of its slot now (also when the open was queued offline).
        if (rackInfo && takeOut) setRackInfo(null);
        setBottle(prev => ({
          ...prev,
          openedAt: data.bottle.openedAt,
          preservationMethod: data.bottle.preservationMethod,
          pours: data.bottle.pours,
        }));
      } else {
        setError(data.error || t('common.networkError'));
      }
    } catch {
      setError(t('common.networkError'));
    } finally {
      setOpeningBusy(false);
      setOpenPickerOpen(false);
    }
  };

  const handleConsumeConfirm = async (reason, note, rating, consumedRatingScale, consumedAt) => {
    try {
      const res = await consumeBottle(apiFetch, bottleId, { reason, note, rating, consumedRatingScale, consumedAt });
      const data = await res.json();
      if (res.ok) {
        // The cellar list says what happened and offers Undo (the restore this
        // page offers for two days, which nobody found from History).
        leaveNoticeRef.current = { kind: 'consumed', reason, bottleId, name: noticeName() };
        // Prompt for journal entry if user hasn't opted out
        if (!journalPromptOptedOut() && reason === 'drank') {
          setConsumeOpen(false);
          setJournalPromptOpen(true);
        } else {
          leaveToList(leaveNoticeRef.current);
        }
      } else {
        // Close the modal so the inline error banner is visible behind it.
        setConsumeOpen(false);
        setError(data.error || t('bottleDetail.consumeError'));
      }
    } catch {
      setConsumeOpen(false);
      setError(t('common.networkError'));
    }
  };

  // Only replace the whole page when nothing has loaded yet; once the bottle
  // is loaded, action failures render as a dismissible inline banner instead.
  if (error && !bottle) return <div className="alert alert-error">{error}</div>;

  const wine = bottle?.wineDefinition;
  const requestState = wineRequestState(bottle);
  const isPending = requestState === 'pending';
  const displayName = wine?.name || bottle?.pendingWineRequest?.wineName;
  const displayProducer = producerOnLabel(wine, bottle?.vintage) || bottle?.pendingWineRequest?.producer;
  const otherNames = otherProducerWords(wine, displayProducer, t);
  // On order = bought, not delivered yet: editable and movable, but nothing
  // can be opened, drunk or racked until it is marked as arrived.
  const onOrderNow = isOnOrder(bottle);
  const isConsumed = bottle?.status && bottle.status !== 'active' && !onOrderNow;
  const canEdit = !isConsumed && (userRole === 'owner' || userRole === 'editor');
  const canEditConsumed = isConsumed && (userRole === 'owner' || userRole === 'editor');
  // "Change wine" from where a member meets the need for it (the fix form, a
  // curator's question), not only from the overflow menu.
  const openChangeWine = canEdit ? () => setChangeWineOpen(true) : null;
  // One tap from a curator's message that names the wine: the dialog opens
  // with it chosen and the member confirms there.
  const openMoveTo = canEdit ? (target) => { setChangeWineTo(target); setChangeWineOpen(true); } : null;
  const closeChangeWine = () => { setChangeWineOpen(false); setChangeWineTo(null); };
  // Active (or on-order) bottles move between cellars the user owns or edits:
  // the same rights as editing the bottle (the server's rackOps.MOVE_MIN_ROLE).
  const canMove = canEdit;
  const arrivalMonth = onOrderNow ? formatArrivalMonth(bottle.expectedArrival, i18n.language) : '';
  const arrivalLate = onOrderNow && isArrivalLate(bottle.expectedArrival);
  const backTo = fromChat
    ? '/cellar-chat'
    : handedBack
      ? handedBack.to
    : onOrderNow
      ? `/cellars/${cellarId}/on-order`
      : fromVintage
        ? fromVintage
        : (isConsumed || fromHistory ? `/cellars/${cellarId}/history` : `/cellars/${cellarId}`);
  const backLabel = fromChat
    ? t('bottleDetail.backToChat', 'Back to chat')
    : handedBack
      ? handedBack.label
    : onOrderNow
      ? t('onOrder.backToOnOrder')
      : fromVintage
        ? t('bottleDetail.backToVintage', 'Back to the vintage')
        : (isConsumed || fromHistory ? t('bottleDetail.backToHistory', 'Back to history') : t('bottleDetail.backToCellar'));

  // "Move back to cellar" (undo an accidental removal) — only for a bottle
  // consumed within the last 2 days (utils/restoreWindow, the server's rule);
  // past it the button is hidden and the endpoint refuses.
  const canRestore = canEditConsumed && withinRestoreWindow(bottle);
  // "Add again": new bottles of this wine and vintage, copied from this one —
  // the drunk bottle's way to buy it again (Add more bottles is for bottles
  // still in the cellar). Same gate as Add more bottles.
  const canAddAgain = canEditConsumed && !!wine && !user?.isDemo;

  // Shared overflow-menu contents — same list used by the desktop header ⋮ and
  // the mobile bar ⋮, so these actions live in exactly one place and can never
  // drift between the page's two action surfaces.
  const overflowItems = (
    <>
      {/* Cellar lights (early access): an owner's or editor's action rows are
          full, so it is here; a viewer gets it as the one button. */}
      <ShowInCellarButton state={showInCellar} variant="menu" onPick={() => setBdMoreOpen(false)} />
      {/* "Add more bottles" — more of this wine and vintage (one bottle
          becomes six) without re-searching in Add Bottle. Needs a real
          registry wine to clone (pending-request bottles have none) and a
          non-demo account (POST /api/bottles is requireNonDemo, same gate
          that hides the Add Bottle form in the demo). */}
      {canEdit && wine && !user?.isDemo && !onOrderNow && (
        <button className="bd-overflow-item" role="menuitem" onClick={() => { setAddMoreOpen(true); setBdMoreOpen(false); }}>
          <Icon icon={Plus} /> {t('bottleDetail.addMore.action', 'Add more bottles')}
        </button>
      )}
      {/* Put this bottle on a pick list, which shows where each bottle sits
          so they can be fetched in one go. */}
      {canEdit && bottle?.status === 'active' && (
        <button className="bd-overflow-item" role="menuitem" onClick={() => { setPickOpen(true); setBdMoreOpen(false); }}>
          <Icon icon={ListPlus} /> {t('pickLists.addAction', 'Add to pick list')}
        </button>
      )}
      {/* "Add a photo" is here, with or without one. */}
      {canEdit && wine && !user?.isDemo && (
        <button className="bd-overflow-item" role="menuitem" onClick={() => { setPhotoAddOpen(true); setBdMoreOpen(false); }}>
          <Icon icon={ImagePlus} /> {t('bottleDetail.contributePhotoAction', 'Add a photo')}
        </button>
      )}
      {/* The retail barcode, for a bottle already in the cellar, not only at
          the add. Demo accounts cannot (each code is a vote in the shared
          barcode lookup; the server refuses too). */}
      {canEdit && !user?.isDemo && (
        <button className="bd-overflow-item" role="menuitem" onClick={() => { setBarcodeOpen(true); setBdMoreOpen(false); }}>
          <Icon icon={ScanBarcode} /> {bottle?.barcode ? t('barcodeScan.titleChange', 'Change barcode') : t('barcodeScan.title', 'Add barcode')}
        </button>
      )}
      {canMove && (
        <button className="bd-overflow-item" role="menuitem" onClick={() => { setMoveOpen(true); setBdMoreOpen(false); }}>
          <Icon icon={ArrowRightLeft} /> {t('moveBottle.action')}
        </button>
      )}
      {/* Saved under the wrong wine (the estate's white instead of its red,
          a near-twin from the search): move it, keeping all its own data. */}
      {canEdit && (
        <button className="bd-overflow-item" role="menuitem" onClick={() => { setChangeWineOpen(true); setBdMoreOpen(false); }}>
          <Icon icon={RefreshCw} /> {t('changeWine.action')}
        </button>
      )}
      {canEdit && (
        <button className="bd-overflow-item bd-overflow-item--danger" role="menuitem" onClick={() => { setMistakeOpen(true); setBdMoreOpen(false); }}>
          <Icon icon={Undo2} /> {onOrderNow ? t('onOrder.cancelOrder') : t('bottleDetail.mistakeLink', 'Added by mistake?')}
        </button>
      )}
    </>
  );

  // The order arrived: the bottle becomes an ordinary, unplaced bottle and the
  // page re-reads it (rack slot, lot, journey all change with the status).
  const handleArrive = async () => {
    if (arriveBusy) return;
    setArriveBusy(true);
    setError(null);
    try {
      const res = await markBottleArrived(apiFetch, bottleId);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || t('onOrder.arriveFailed'));
        return;
      }
      setAddMoreMsg(t('onOrder.arrivedOne'));
      fetchBottle();
    } catch {
      setError(t('onOrder.arriveFailed'));
    } finally {
      setArriveBusy(false);
    }
  };

  const handleMoved = () => {
    setMoveOpen(false);
    leaveToList(); // stay with the source cellar (or the list this visit started from)
  };

  const handleAddedMore = (n, vintage, ids) => {
    setAddMoreOpen(false);
    setAddMoreMsg(<AddedMoreNote count={n} vintage={vintage} ownVintage={bottle?.vintage} ids={ids} cellarId={cellarId} hasRacks={cellarHasRacks} />);
    // Same refresh path every other mutation on this page uses (edit, open):
    // re-pull the bottle + its cellar/rack context after the cellar changed.
    fetchBottle();
  };

  const handleRestore = async () => {
    if (restoreBusy) return;
    setRestoreBusy(true);
    setRestoreError(null);
    try {
      const res = await restoreBottle(apiFetch, bottleId);
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        navigate(`/cellars/${cellarId}`); // back to the active cellar — the bottle is there now
      } else {
        setRestoreError(data.error || t('bottleDetail.restoreError', 'Could not move it back — try again'));
        setRestoreBusy(false);
      }
    } catch {
      setRestoreError(t('bottleDetail.restoreError', 'Could not move it back — try again'));
      setRestoreBusy(false);
    }
  };

  // What the last publish or attach of a private draft did, kept through the
  // reload that takes the draft banner away.
  const takeDraftChange = (notice) => { setDraftNotice(typeof notice === 'string' ? notice : null); fetchBottle(); };

  // Personal typed key/value data: a content card, rendered once. Demo
  // visitors are left out: writes are requireNonDemo and their ephemeral
  // accounts would orphan rows a shared cellar can see.
  const personalCard = !user?.isDemo && (
    <CollapsibleBlock {...blockProps('vintage.personal', t('personalData.title', 'Your wine data'))}>
      <PersonalDataCard key={wine?._id || 'no-wine'} apiFetch={apiFetch} bottleId={bottleId} currentUserId={user?.id} wineId={wine?._id} vintage={bottle?.vintage} />
    </CollapsibleBlock>
  );

  // The page's actions beside the back link (desktop; a phone has the bar).
  const headerActions = !loading && !editing ? (
    <div className="bd-header-actions">
      {!canEdit && <ShowInCellarButton state={showInCellar} variant="header" />}
      {canEdit && (
        <>
          <button className="btn btn-secondary btn-small" onClick={() => setEditing(true)}>
            <Icon icon={SquarePen} size="sm" />
            <span className="bd-btn-label">{t('bottleDetail.editDetails')}</span>
          </button>
          {/* A bottle on order cannot be opened or drunk yet; its one
              action, "Mark as arrived", lives in the on-order banner. */}
          {!onOrderNow && (
            <>
              {!bottle?.openedAt && (
                <button className="btn btn-secondary btn-small" onClick={() => setOpenPickerOpen(true)}>
                  <Icon icon={Wine} size="sm" /><span className="bd-btn-label">{t('openBottle.openBtn', 'Open bottle…')}</span>
                </button>
              )}
              <button className="btn btn-consume btn-small" onClick={() => setConsumeOpen(true)}>
                <Icon icon={LogOut} size="sm" />
                <span className="bd-btn-label">{t('bottleDetail.removeBottle')}</span>
              </button>
            </>
          )}
        </>
      )}
      {/* Less-frequent actions (Add more, Move, Added by mistake) live
          in the overflow — frequent actions stay visible, so the bar
          fits on phones too */}
      {(canMove || canEdit) && (
        <div className="bd-overflow-wrap">
          <button
            className="btn btn-secondary btn-small"
            onClick={() => setBdMoreOpen(o => !o)}
            aria-label={t('cellarDetail.moreActions')}
            aria-haspopup="menu"
            aria-expanded={bdMoreOpen}
          >
            <Icon icon={EllipsisVertical} size="sm" />
          </button>
          {bdMoreOpen && (
            <>
              <div className="bd-overflow-backdrop" onClick={() => setBdMoreOpen(false)} aria-hidden="true" />
              <div className="bd-overflow-menu" role="menu">
                {overflowItems}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  ) : null;

  // The wine first, as on the vintage page. The photo follows HeroImage's
  // rule; its gallery opens in a window.
  const vintageWords = bottle?.vintage && String(bottle.vintage).toLowerCase() !== 'unknown' ? formatVintage(bottle.vintage, t) : '';
  const headerPhoto = defaultImage || pendingImage || vintageImage?.url || wine?.image || otherVintageImage;
  const vintageHref = wine?._id ? `/cellars/${cellarId}/vintages/${wine._id}/${encodeURIComponent(bottle?.vintage || 'NV')}` : null;
  const phase = bottlePhase(bottle, vintageProfile);
  const wineHeader = (
    <WineHeader
      backTo={backTo}
      backState={cellarList && backTo === fromVintage ? { ...RETURNING, cellarList } : RETURNING}
      backLabel={backLabel}
      actions={headerActions}
      loading={loading}
      title={[displayName || t('common.unknownWine'), vintageWords].filter(Boolean).join(' ')}
      titleExtra={wine && (
        <ShareButton
          title={displayName}
          text={`Check out ${displayName}${displayProducer ? ` by ${displayProducer}` : ''} on Cellarion`}
          url={`${SITE_URL}/wines/${wine.slug || wine._id}`}
          onRecommend={() => setRecommendOpen(true)}
          variant="icon"
        />
      )}
      userColor={cellarColor}
      origin={<>
        {/* A pending-identity wine has no producer yet: say so (see below).
            Nobody confirms it any more once the request was declined. */}
        {displayProducer || (requestState !== 'declined' && <em className="bd-producer-pending">{t('bottleDetail.producerPending')}</em>)}
        {otherNames && ` (${otherNames})`}
        {[taxonomyName(wine?.region, taxonomyNames), taxonomyName(wine?.country, taxonomyNames)].filter(Boolean).map((part) => `${DOT}${part}`).join('')}
      </>}
      kind={t('bottleDetail.kind', 'Bottle')}
      wine={wine}
      vintage={bottle?.vintage}
      phase={newPages && !isConsumed ? <MaturityPill {...phase} /> : null}
      line={bottle && (newPages || (!isConsumed && !onOrderNow)) ? <>
        {!isConsumed && !onOrderNow && <BottlePlace bottle={bottle} rackInfo={rackInfo} cellarHasRacks={cellarHasRacks} cellarId={cellarId} canEdit={canEdit} />}
        {vintageHref && (
          <Link to={vintageHref}>
            {t('bottleDetail.allOfVintage', 'All bottles of this vintage')} ›
          </Link>
        )}
      </> : null}
      photoSrc={headerPhoto}
      onOpenPhoto={() => setPhotosOpen(true)}
    />
  );

  return (
    <div className={`bottle-detail-page${newPages ? ' wp-page' : ''}`}>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
          <button
            type="button"
            className="btn btn-small btn-secondary"
            style={{ marginLeft: '0.75rem' }}
            onClick={() => setError(null)}
            aria-label={t('common.close', 'Close')}
          >
            <Icon icon={X} size="sm" />
          </button>
        </div>
      )}
      {/* Outcome of "also apply to the other N bottles" from the edit form. */}
      {lotMsg && (
        <div className={`alert ${lotMsg.error ? 'alert-error' : 'alert-success'}`} role={lotMsg.error ? 'alert' : 'status'}>
          {lotMsg.error
            ? t('bottleDetail.lotFailed', { error: lotMsg.error })
            : lotMsg.nothing
              ? t('bottleDetail.lotNothing')
              : `${t('bottleDetail.lotApplied', { count: lotMsg.done })}${lotMsg.skipped ? ` ${t('bottleDetail.lotSkipped', { count: lotMsg.skipped })}` : ''}`}
          <button
            type="button"
            className="btn btn-small btn-secondary"
            style={{ marginLeft: '0.75rem' }}
            onClick={() => setLotMsg(null)}
            aria-label={t('common.close', 'Close')}
          >
            <Icon icon={X} size="sm" />
          </button>
        </div>
      )}
      {/* Confirmation after "Add more bottles" — same dismissible-banner shape
          as the error banner above, since the modal is gone by the time the
          batch result matters. */}
      {addMoreMsg && (
        <div className="alert alert-success" role="status">
          {addMoreMsg}
          <button
            type="button"
            className="btn btn-small btn-secondary"
            style={{ marginLeft: '0.75rem' }}
            onClick={() => setAddMoreMsg(null)}
            aria-label={t('common.close', 'Close')}
          >
            <Icon icon={X} size="sm" />
          </button>
        </div>
      )}
      {wineHeader}

      <ShowInCellarNotice state={showInCellar} />
      {loading ? (
        <div className="loading">{t('bottleDetail.loadingBottle')}</div>
      ) : <>
      {/* ── Open-bottle (Coravin / preservation) status ── */}
      {bottle?.openedAt && !isConsumed && (
        <OpenBottlePanel
          bottle={bottle}
          canEdit={canEdit}
          onBottleChange={(patch, data) => {
            setBottle(prev => ({ ...prev, ...patch }));
            // Undoing an open that took it out of its rack put it back: show where.
            if (data?.putBack) fetchBottle();
          }}
          onFinish={() => setConsumeOpen(true)}
        />
      )}

      {/* ── On order: bought, not delivered yet ── */}
      {onOrderNow && (
        <div className={`bd-on-order card${arrivalLate ? ' is-late' : ''}`} role="status">
          <div className="bd-on-order-text">
            <strong><Icon icon={Truck} size="sm" /> {t('onOrder.badge')}</strong>
            <span className="bd-on-order-when">
              {arrivalMonth
                ? (arrivalLate ? t('onOrder.expectedLate', { month: arrivalMonth }) : t('onOrder.expected', { month: arrivalMonth }))
                : t('onOrder.noDate')}
            </span>
            <p className="bd-on-order-hint">{t('onOrder.bottleHint')}</p>
          </div>
          {canEdit && (
            <button type="button" className="btn btn-primary btn-small" onClick={handleArrive} disabled={arriveBusy}>
              {arriveBusy ? t('common.saving', 'Saving…') : t('onOrder.markArrived')}
            </button>
          )}
        </div>
      )}


      {/* ── Curator owner-inquiry (content card — renders only when this
          wine has an open inquiry addressed to the viewer). Demo visitors are
          excluded: their ephemeral accounts can never respond (requireNonDemo)
          and the shop-window must not dead-end into a 403. ── */}
      {/* Keyed by the wine: after "change wine" the question, the typed
          answer and its "sent" belong to the wine before. */}
      {wine?._id && !user?.isDemo && <OwnerInquiryCard key={wine._id} apiFetch={apiFetch} wineId={wine._id} onChangeWine={openChangeWine} onMoveTo={openMoveTo} canOpenBottle={false} />}
      {/* A fix of theirs that was not applied because the bottle is another
          wine: the reason, and the move with that wine chosen. */}
      {wine?._id && myProposals.wineId === wine._id && <DeclinedFixCard proposals={myProposals.rows} onMoveTo={openMoveTo} />}

      <DeclinedRequestCard bottle={bottle} onChangeWine={openChangeWine} />

      {/* ── Consumption details (history bottles only) ── */}
      {isConsumed && (
        <ConsumedDetails bottle={bottle} canEdit={canEditConsumed} onUpdate={takeBottle} onReviewSaved={() => setReviewsVersion((v) => v + 1)} onMovedToOther={markWineOther} />
      )}

      {/* Undo an accidental removal — only within the 2-day restore window */}
      {canRestore && (
        <div className="bd-restore-row">
          <button type="button" className="bd-restore-btn" onClick={handleRestore} disabled={restoreBusy}>
            <Icon icon={RotateCcw} />
            {restoreBusy ? t('bottleDetail.restoring', 'Moving back…') : t('bottleDetail.restore', 'Move back to cellar')}
          </button>
          <span className="bd-restore-hint">{t('bottleDetail.restoreHint', 'Removed by mistake? Put it back as active (within 2 days).')}</span>
          {restoreError && <span className="bd-restore-error">{restoreError}</span>}
        </div>
      )}
      {canAddAgain && (
        <div className="bd-restore-row">
          <button type="button" className="bd-restore-btn" onClick={() => setAddMoreOpen(true)}>
            <Icon icon={Plus} />
            {t('bottleDetail.addAgain', 'Add again')}
          </button>
          <span className="bd-restore-hint">{t('bottleDetail.addAgainHint', 'Bought it again? Add new bottles of this wine and vintage to the cellar.')}</span>
        </div>
      )}

      {/* Bottle details or edit form */}
      {editing ? (
        <EditForm
          bottle={bottle}
          lotSiblingIds={lotSiblingIds}
          onSaved={handleBottleUpdated}
          onCancel={() => { if (editErrand.current === 'open') endEditErrand(); else setEditing(false); }}
          onImageUploaded={(url) => setPendingImage(url)}
          onMovedToOther={markWineOther}
        />
      ) : newPages ? (
        // The short page (flag winePages): this bottle on the left, what the
        // member keeps about it and its history on the right. What it shares
        // with its vintage is on the vintage page.
        <div className="wp-grid">
          <div className="wp-col">
            {draftNotice && <div className="alert alert-success" role="status">{draftNotice}</div>}
            {wine?.draft === true && (
              <DraftWineBanner wine={wine} wineDraft={bottle.wineDraft || null} onChanged={takeDraftChange} />
            )}
            <BottleFacts
              bottle={bottle}
              currentRelease={currentRelease}
              rates={rates}
              userCurrency={user?.preferences?.currency || 'USD'}
              phase={(phase.own || phase.sommelier)?.status || null}
              vintageHref={vintageHref}
              linkState={cellarList ? { cellarList } : undefined}
            />
          </div>
          <div className="wp-col">
            {personalCard}
            <div className="card wp-card wp-journey"><BottleJourney bottle={bottle} /></div>
          </div>
        </div>
      ) : (
        <ViewDetails
          bottle={bottle}
          vintageProfile={vintageProfile}
          priceHistory={priceHistory}
          currentRelease={currentRelease}
          rates={rates}
          userCurrency={user?.preferences?.currency || 'USD'}
          canEdit={canEdit}
          hasImage={!!(defaultImage || pendingImage || bottle.wineDefinition?.image)}
          onEdit={() => setEditing(true)}
          suggestFixSignal={suggestFixSignal}
          recordFold={blockProps('vintage.record', t('wineRecord.title', 'Wine record'))}
          onRemove={() => setConsumeOpen(true)}
          onReportWine={(reason) => { setReportWineOpen(true); setReportDefaultReason(typeof reason === 'string' ? reason : null); }}
          wineDraft={bottle.wineDraft || null}
          onDraftChanged={takeDraftChange}
          onWineChanged={fetchBottle}
          onChangeWine={openChangeWine}
          // Kept as it is when the same list for the same wine comes again.
          onProposalsLoaded={(rows) => setMyProposals((had) => (had.rows === rows && had.wineId === (wine?._id || null) ? had : { wineId: wine?._id || null, rows }))}
          onBottleChange={(patch) => setBottle(prev => ({ ...prev, ...patch }))}
          draftNotice={draftNotice}
        />
      )}

      {!newPages && <>
      {personalCard}

      {/* ── The viewer's other bottles of this wine, and what happened to the
          ones already drunk. Hides itself when
          there is nothing to say. Personal, so it sits with the personal
          cards, above the registry's profile and the community reviews. ── */}
      <CollapsibleBlock {...blockProps('vintage.history', t('lotHistory.title', 'This wine in your cellar'))}>
        <LotHistory
          apiFetch={apiFetch}
          bottleId={bottleId}
          vintage={bottle?.vintage}
          isOwner={userRole === 'owner'}
          vintageHref={vintageHref}
        />
      </CollapsibleBlock>

      {/* ── Tasting profile (generated or curator-verified, vintage-neutral;
          "not yet assessed" when there is none) — shared with the vintage
          page ── */}
      <CollapsibleBlock {...blockProps('vintage.tasting', t('bottleDetail.tastingProfile', 'Tasting profile'))}>
        <TastingProfileCard
          wine={wine}
          onReport={() => { setReportDefaultReason('wrong_tasting_profile'); setReportWineOpen(true); }}
        />
      </CollapsibleBlock>

      {/* ── Reviews (the wine's and this vintage's; shared with the vintage page) ── */}
      <CollapsibleBlock {...blockProps('vintage.reviews', t('reviews.communityReviews', 'Reviews'))}>
        <WineReviewsCard wine={wine} vintage={bottle?.vintage} communityRating={wine?.communityRating} refreshKey={reviewsVersion} />
      </CollapsibleBlock>
      </>}

      </>}

      {/* ── Mobile action bar (sticky bottom) ── */}
      {!loading && (canEdit || showInCellar.ready) && !editing && (
        <div className="bd-mobile-actions">
          {!canEdit && <ShowInCellarButton state={showInCellar} variant="mobile" />}
          {canEdit && <button className="bd-mobile-action-btn bd-mobile-action-edit" onClick={() => setEditing(true)}>
            <Icon icon={SquarePen} size="lg" />
            {t('bottleDetail.editDetailsShort')}
          </button>}
          {/* Same visibility rule as the desktop header button — the mobile
              bar was missed when open-bottle tracking shipped (canEdit already
              excludes consumed bottles). A bottle on order gets neither: its
              "Mark as arrived" lives in the on-order banner. */}
          {canEdit && !onOrderNow && (
            <>
              {!bottle?.openedAt && (
                <button className="bd-mobile-action-btn bd-mobile-action-open" onClick={() => setOpenPickerOpen(true)}>
                  <Icon icon={Wine} size="lg" />
                  {t('openBottle.openBtnShort', 'Open')}
                </button>
              )}
              <button className="bd-mobile-action-btn bd-mobile-action-consume" onClick={() => setConsumeOpen(true)}>
                <Icon icon={LogOut} size="lg" />
                {t('bottleDetail.removeBottleShort')}
              </button>
            </>
          )}
          {/* Less-frequent actions (Add more, Move, Added by mistake) behind a
              narrow ⋮ with no label (its aria-label names it), so the bar
              stays on one line on narrow screens in every language */}
          {(canMove || canEdit) && (
            <div className="bd-overflow-wrap bd-overflow-wrap--mobile">
              <button className="bd-mobile-action-btn bd-mobile-action-more" onClick={() => setBdMoreOpen(o => !o)} aria-label={t('cellarDetail.moreActions')} aria-haspopup="menu" aria-expanded={bdMoreOpen}>
                <Icon icon={EllipsisVertical} size="lg" />
              </button>
              {bdMoreOpen && (
                <>
                  <div className="bd-overflow-backdrop" onClick={() => setBdMoreOpen(false)} aria-hidden="true" />
                  <div className="bd-overflow-menu bd-overflow-menu--up" role="menu">
                    {overflowItems}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {mistakeOpen && (
        <div className="modal-overlay" onClick={() => !mistakeBusy && setMistakeOpen(false)}>
          <DialogBox
            className="modal-box"
            onClick={e => e.stopPropagation()}
            onClose={() => !mistakeBusy && setMistakeOpen(false)}
            label={t('bottleDetail.mistakeTitle', 'Remove as a mistake?')}
          >
            <h2>{t('bottleDetail.mistakeTitle', 'Remove as a mistake?')}</h2>
            <p>{t('bottleDetail.mistakeBodyRecoverable', 'The bottle is removed as if it had never been added, so it won’t count in your stats or history. It goes to Recently deleted, where you can bring it back for {{days}} days.', { days: TRASH_DAYS })}</p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setMistakeOpen(false)}
                disabled={mistakeBusy}
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={handleMistakeConfirm}
                disabled={mistakeBusy}
              >
                {mistakeBusy
                  ? t('bottleDetail.mistakeRemoving', 'Removing…')
                  : t('bottleDetail.mistakeConfirm', 'Yes, remove it')}
              </button>
            </div>
          </DialogBox>
        </div>
      )}

      {/* ── Cellar journey: discreet history footer (added → moved → consumed) ── */}
      {!editing && !newPages && <BottleJourney bottle={bottle} />}

      <Suspense fallback={null}>
        {/* The shared top's photo: the gallery with "Set as default", the
            credit and "Pending review", as HeroImage shows them. A new
            default is read again when the window closes. */}
        {photosOpen && bottle && (
          <Modal title={t('wineHeader.photos', 'Photos')} onClose={() => { setPhotosOpen(false); if (defaultChanged.current) { defaultChanged.current = false; fetchBottle(); } }} showClose trapFocus>
            <HeroImage
              bottle={bottle}
              wine={wine}
              defaultImage={defaultImage}
              pendingImage={pendingImage}
              vintageImage={vintageImage?.url || null}
              vintageImageCredit={vintageImage?.credit || null}
              otherVintageImage={otherVintageImage}
              isPending={isPending}
              displayName={displayName}
              canEdit={canEdit}
              onSetDefault={async (imageId) => {
                const res = await setBottleDefaultImage(apiFetch, bottle._id, imageId);
                if (!res.ok) {
                  const data = await res.json().catch(() => ({}));
                  throw new Error(data.error || 'Failed to set default image');
                }
                defaultChanged.current = true;
              }}
            />
          </Modal>
        )}
        {photoAddOpen && bottle && wine && (
          <Modal title={t('bottleDetail.contributePhotoAction', 'Add a photo')} onClose={() => setPhotoAddOpen(false)} showClose trapFocus>
            <ImageUpload
              bottleId={bottle._id}
              wineDefinitionId={wine._id}
              onUploadComplete={(img) => { if (img?.originalUrl) setPendingImage(img.originalUrl.startsWith('http') ? img.originalUrl : `${API_URL}${img.originalUrl}`); }}
              onProcessingComplete={(url) => setPendingImage(url)}
            />
            <p className="image-public-notice">{contributionReviewed
              ? t('bottleDetail.imageNotice', 'Images are reviewed by an admin before being added to the shared wine registry, where they will be visible to all Cellarion users.')
              : t('bottleDetail.imageNoticeUnreviewed', 'Photos are added to the wine registry as soon as you upload them, where everyone on this server can see them.')}</p>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" onClick={() => setPhotoAddOpen(false)}>{t('common.done', 'Done')}</button>
            </div>
          </Modal>
        )}
        {consumeOpen && (
          <ConsumeModal
            wineName={displayName}
            defaultRatingScale={user?.preferences?.ratingScale || '5'}
            reservationText={isReserved(bottle) ? reservationSummary(bottle, t) : undefined}
            onConfirm={handleConsumeConfirm}
            onCancel={() => setConsumeOpen(false)}
          />
        )}

        {moveOpen && bottle && (
          <MoveBottleModal
            bottleId={bottle._id}
            currentCellarId={cellarId}
            wineLabel={displayName}
            onClose={() => setMoveOpen(false)}
            onMoved={handleMoved}
          />
        )}

        {changeWineOpen && bottle && (
          <ChangeWineModal
            bottleId={bottle._id}
            currentLabel={[displayProducer, displayName].filter(Boolean).join(' — ')}
            lotCount={lotSiblingIds.length}
            initialWine={changeWineTo}
            onClose={closeChangeWine}
            onChanged={({ alsoMoved }) => {
              closeChangeWine();
              setAddMoreMsg(alsoMoved > 0
                ? t('changeWine.doneMany', { count: alsoMoved + 1 })
                : t('changeWine.done'));
              // The page re-reads the bottle: wine, drink window, lot and
              // reviews all belong to the new wine now.
              fetchBottle();
            }}
          />
        )}

        {addMoreOpen && bottle && (
          <AddMoreBottlesModal
            bottle={bottle}
            // "Add again" of a drunk bottle is a new purchase: its details start blank.
            copyDetailsDefault={!isConsumed}
            onClose={() => setAddMoreOpen(false)}
            onAdded={handleAddedMore}
          />
        )}

        {pickOpen && bottle && (
          <AddToPickListModal bottleIds={[bottle._id]} onClose={() => setPickOpen(false)} onDone={() => setPickOpen(false)} />
        )}

        {barcodeOpen && bottle && (
          <BarcodeScanModal
            bottle={bottle}
            onClose={() => setBarcodeOpen(false)}
            onSaved={(code) => {
              setBarcodeOpen(false);
              setBottle((prev) => ({ ...prev, barcode: code || null }));
              setAddMoreMsg(code ? t('barcodeScan.saved', 'Barcode saved: {{code}}', { code }) : t('barcodeScan.removed', 'Barcode removed.'));
            }}
          />
        )}

        {reportWineOpen && bottle?.wineDefinition && (
          <ReportWineModal
            wine={bottle.wineDefinition}
            defaultReason={reportDefaultReason}
            // Offered only where the record's own suggest actions are (not the
            // demo, not a private draft — same gate as WineRecordSection) AND
            // while the record is on screen: the edit form replaces it, and the
            // tasting-profile report button stays clickable there, so the
            // hand-off would have been a dead click.
            onSuggestFix={!editing && !user?.isDemo && bottle.wineDefinition.draft !== true
              // The form opens in the wine record: unfold it if it is folded.
              ? () => { setReportWineOpen(false); setReportDefaultReason(null); expandBlocks('vintage.record'); setSuggestFixSignal(n => n + 1); }
              : undefined}
            onClose={() => { setReportWineOpen(false); setReportDefaultReason(null); }}
          />
        )}

        {recommendOpen && wine && (
          <RecommendWineModal
            wineId={wine._id}
            wineName={displayName}
            onClose={() => setRecommendOpen(false)}
          />
        )}

        {journalPromptOpen && (
          <JournalPrompt
            bottle={bottle}
            onDone={() => {
              setJournalPromptOpen(false);
              leaveToList(leaveNoticeRef.current);
            }}
          />
        )}

        {openPickerOpen && (
          <div className="modal-overlay" onClick={() => !openingBusy && setOpenPickerOpen(false)}>
            <DialogBox
              className="modal-box"
              onClick={e => e.stopPropagation()}
              onClose={() => !openingBusy && setOpenPickerOpen(false)}
              label={t('openBottle.pickerTitle', 'Open this bottle')}
            >
              <h2>{t('openBottle.pickerTitle', 'Open this bottle')}</h2>
              <p>{t('openBottle.pickerText', 'How will you preserve it? This sets the drink-by window — the bottle stays in your cellar until you finish it.')}</p>
              <div className="bd-open-methods">
                {PRESERVATION_METHODS.map(m => (
                  <label key={m.id} className={`bd-open-method ${openingMethod === m.id ? 'active' : ''}`}>
                    <input
                      type="radio"
                      name="preservation"
                      value={m.id}
                      checked={openingMethod === m.id}
                      onChange={() => setOpeningMethod(m.id)}
                    />
                    <span>
                      <strong>{t(`openBottle.method.${m.id}`, m.id)}</strong>
                      <small>{t('openBottle.freshness', 'about {{days}} days', { days: m.freshnessDays })}</small>
                    </span>
                  </label>
                ))}
              </div>
              {rackInfo && (
                <TakeOutOfRackChoice checked={takeOut} onChange={setTakeOutTouched} disabled={openingBusy} />
              )}
              <div className="modal-actions">
                <button className="btn btn-secondary" onClick={() => setOpenPickerOpen(false)} disabled={openingBusy}>
                  {t('common.cancel')}
                </button>
                <button className="btn btn-primary" disabled={openingBusy} onClick={handleOpenBottle}>
                  {openingBusy ? t('common.saving', 'Saving...') : t('openBottle.confirmBtn', 'Open bottle')}
                </button>
              </div>
            </DialogBox>
          </div>
        )}
      </Suspense>
    </div>
  );
}

// The page of one bottle, keyed by its address. A link from one bottle to
// another (a notification, the search in the header, Back) starts a fresh
// page: no photo, banner, open form or price history of the bottle before.
function BottlePage() {
  const { id, bottleId } = useParams();
  return <BottleDetail key={`${id}/${bottleId}`} />;
}

export default BottlePage;
