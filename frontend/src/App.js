import { Suspense, useEffect } from 'react';
import { lazy } from './utils/lazyWithReload';
import { BrowserRouter, Routes, Route, Navigate, useParams } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import OfflineSync from './components/OfflineSync';
import { NotificationProvider } from './contexts/NotificationContext';
import { ThemeProvider } from './contexts/ThemeContext';
import Layout from './components/Layout';
import ProtectedRoute from './components/ProtectedRoute';
import ReconsentModal from './components/ReconsentModal';
import AfterSignIn from './components/AfterSignIn';
import Analytics from './components/Analytics';
import { loadFeatureFlags } from './utils/featureFlags';
import { FRONT_PAGE_LANGUAGES, frontPagePath } from './config/frontPages';
import './styles/common.css';

// Lazy-load all pages so each route gets its own chunk.
// The initial bundle only includes Layout, ProtectedRoute, and routing logic.
const LandingPage     = lazy(() => import('./pages/LandingPage'));
const Login           = lazy(() => import('./pages/Login'));
const OAuthCallback   = lazy(() => import('./pages/OAuthCallback'));
const ConnectAiAuthorize = lazy(() => import('./pages/ConnectAiAuthorize'));
const ConnectAddOn    = lazy(() => import('./pages/ConnectAddOn'));
const AddOns          = lazy(() => import('./pages/AddOns'));
const AddOnPage       = lazy(() => import('./pages/AddOnPage'));
const AddOnsBuild     = lazy(() => import('./pages/AddOnsBuild'));
const AddOnBuilder    = lazy(() => import('./pages/AddOnBuilder'));
const VerifyEmail     = lazy(() => import('./pages/VerifyEmail'));
const ResetPassword   = lazy(() => import('./pages/ResetPassword'));
const PrivacyPolicy   = lazy(() => import('./pages/PrivacyPolicy'));
const RegistryTerms   = lazy(() => import('./pages/RegistryTerms'));
const Cellars         = lazy(() => import('./pages/Cellars'));
const CellarDetail    = lazy(() => import('./pages/CellarDetail'));
const AddBottle       = lazy(() => import('./pages/AddBottle'));
const ImportBottles   = lazy(() => import('./pages/ImportBottles'));
const ImportCellar    = lazy(() => import('./pages/ImportCellar'));
const ExportCellar    = lazy(() => import('./pages/ExportCellar'));
const CellarRacks     = lazy(() => import('./pages/CellarRacks'));
const CellarBook      = lazy(() => import('./pages/CellarBook'));
const BottleDetail    = lazy(() => import('./pages/BottleDetail'));
const CellarHistory   = lazy(() => import('./pages/CellarHistory'));
const CellarOnOrder   = lazy(() => import('./pages/CellarOnOrder'));
const CellarVintage = lazy(() => import('./pages/CellarVintage'));
const CellarAudit     = lazy(() => import('./pages/CellarAudit'));
const WineRequests    = lazy(() => import('./pages/WineRequests'));
const WineDrafts      = lazy(() => import('./pages/WineDrafts'));
const CellarChat      = lazy(() => import('./pages/CellarChat'));
const ReviewFeed      = lazy(() => import('./pages/ReviewFeed'));
const UserProfile     = lazy(() => import('./pages/UserProfile'));
const SommMaturity    = lazy(() => import('./pages/SommMaturity'));
const SommPrices      = lazy(() => import('./pages/SommPrices'));
const Settings        = lazy(() => import('./pages/Settings'));
const Supporter       = lazy(() => import('./pages/Supporter'));
const Statistics      = lazy(() => import('./pages/Statistics'));
const AnalyticsDashboard = lazy(() => import('./pages/AnalyticsDashboard'));
const Bottles         = lazy(() => import('./pages/Bottles'));
const StatsCard       = lazy(() => import('./pages/StatsCard'));
const YearInWine      = lazy(() => import('./pages/YearInWine'));
const AdminWines      = lazy(() => import('./pages/AdminWines'));
const AdminRequests   = lazy(() => import('./pages/AdminRequests'));
const AdminTaxonomy   = lazy(() => import('./pages/AdminTaxonomy'));
const AdminImages     = lazy(() => import('./pages/AdminImages'));
const AdminSupportTickets = lazy(() => import('./pages/AdminSupportTickets'));
const AdminWineReports    = lazy(() => import('./pages/AdminWineReports'));
const AdminRegistryData   = lazy(() => import('./pages/AdminRegistryData'));
const AdminAiBudgetRequests = lazy(() => import('./pages/AdminAiBudgetRequests'));
const AdminModerators     = lazy(() => import('./pages/AdminModerators'));
const AdminModerationReports = lazy(() => import('./pages/AdminModerationReports'));
const SupportPage     = lazy(() => import('./pages/SupportPage'));
const SuperAdmin      = lazy(() => import('./pages/SuperAdmin'));
const CommunityDiscussions = lazy(() => import('./pages/CommunityDiscussions'));
const DiscussionDetail     = lazy(() => import('./pages/DiscussionDetail'));
const CellarRoom           = lazy(() => import('./pages/CellarRoom'));
const Blog                 = lazy(() => import('./pages/Blog'));
const BlogPost             = lazy(() => import('./pages/BlogPost'));
const AdminBlog            = lazy(() => import('./pages/AdminBlog'));
const AdminStats           = lazy(() => import('./pages/AdminStats'));
const AdminMcp             = lazy(() => import('./pages/AdminMcp'));
const AdminBridge          = lazy(() => import('./pages/AdminBridge'));
const AdminAddOns          = lazy(() => import('./pages/AdminAddOns'));
const AdminBlogEditor      = lazy(() => import('./pages/AdminBlogEditor'));
const NfcRedirect          = lazy(() => import('./pages/NfcRedirect'));
const Wishlist             = lazy(() => import('./pages/Wishlist'));
const AddToWishlist        = lazy(() => import('./pages/AddToWishlist'));
const PickLists            = lazy(() => import('./pages/PickLists'));
const PickList             = lazy(() => import('./pages/PickList'));
const Tastings             = lazy(() => import('./pages/tastings/Tastings'));
const Tasting              = lazy(() => import('./pages/tastings/Tasting'));
const TastingGroup         = lazy(() => import('./pages/tastings/TastingGroup'));
const TastingGuest         = lazy(() => import('./pages/tastings/TastingGuest'));
const TastingJoin          = lazy(() => import('./pages/tastings/TastingJoin'));
const TastingWriteup       = lazy(() => import('./pages/tastings/TastingWriteup'));
const CuratorQuestion      = lazy(() => import('./pages/CuratorQuestion'));
const CuratorQuestions     = lazy(() => import('./pages/CuratorQuestions'));
const Unsubscribed         = lazy(() => import('./pages/Unsubscribed'));
const DeleteAccountLink    = lazy(() => import('./pages/DeleteAccountLink'));
const Recommendations      = lazy(() => import('./pages/Recommendations'));
const Journal              = lazy(() => import('./pages/Journal'));
const Restock              = lazy(() => import('./pages/Restock'));
const WineDetail           = lazy(() => import('./pages/WineDetail'));
const RegionDetail         = lazy(() => import('./pages/RegionDetail'));
const CountryDetail        = lazy(() => import('./pages/CountryDetail'));
const GrapeDetail          = lazy(() => import('./pages/GrapeDetail'));
const WineTypeDetail       = lazy(() => import('./pages/WineTypeDetail'));
const Help                 = lazy(() => import('./pages/Help'));
const ConnectAi            = lazy(() => import('./pages/ConnectAi'));
const ConnectClaude        = lazy(() => import('./pages/ConnectClaude'));
const Developers           = lazy(() => import('./pages/Developers'));
const WineLists            = lazy(() => import('./pages/WineLists'));
const WineListEditor       = lazy(() => import('./pages/WineListEditor'));
const PublicWineList       = lazy(() => import('./pages/PublicWineList'));

// The page of one wine and vintage. Keyed by the address: one vintage page
// links to another (its "Other vintages"), and the next one must start fresh
// — no notice, open window or folded list carried over from the last.
function VintagePage() {
  const { id, wineId, vintage } = useParams();
  return <CellarVintage key={`${id}/${wineId}/${vintage}`} />;
}

// A public wine page links to other wines ("More wines"); keyed by the
// address so the next one starts fresh — no earlier wine, error or scroll.
function WinePage() {
  const { idOrSlug } = useParams();
  return <WineDetail key={idOrSlug} />;
}

function AppRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <p>Loading...</p>
      </div>
    );
  }

  return (
    <>
    {/* Offline mode: keeps the device's copy of the cellars fresh (renders nothing) */}
    <OfflineSync />
    <Suspense fallback={null}>
      <Routes>
        {/* Public routes */}
        <Route path="/login" element={user ? <AfterSignIn /> : <Login />} />
        <Route path="/login/callback" element={<OAuthCallback />} />
        {/* The address the cellar invitation email gives someone who has no
            account yet (backend services/mailgun sendCellarInviteEmail). */}
        <Route path="/register" element={<Navigate to="/login?mode=register" replace />} />
        {/* OAuth 2.1 consent for MCP AI connectors. NOT ProtectedRoute — the page
            renders an inline login when logged out, so signing in and answering
            happen on one screen. */}
        <Route path="/connect-ai/authorize" element={<ConnectAiAuthorize />} />
        {/* Approving an add-on (GET /api/mcp/oauth/authorize sends the browser
            here for one). Protected: signing in brings the member back with the
            whole address. Without the menu: there is one question to answer. */}
        <Route path="/add-ons/connect" element={<ProtectedRoute><ConnectAddOn /></ProtectedRoute>} />
        {/* The list everybody can look through, one add-on in it, the ones a member
            builds, and the page of one of those. The addresses `connect` and `build` are no
            add-on's (backend config/builtInAddOn RESERVED_SLUGS). */}
        <Route path="/add-ons" element={<Layout><AddOns /></Layout>} />
        <Route path="/add-ons/build" element={<ProtectedRoute><Layout><AddOnsBuild /></Layout></ProtectedRoute>} />
        <Route path="/add-ons/build/:id" element={<ProtectedRoute><Layout><AddOnBuilder /></Layout></ProtectedRoute>} />
        <Route path="/add-ons/:slug" element={<Layout><AddOnPage /></Layout>} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/privacy" element={<PrivacyPolicy />} />
        <Route path="/terms" element={<RegistryTerms />} />
        <Route path="/unsubscribed" element={<Unsubscribed />} />
        <Route path="/delete-account" element={<DeleteAccountLink />} />

        {/* Protected routes wrapped in Layout */}
        <Route path="/" element={<LandingPage />} />
        {FRONT_PAGE_LANGUAGES.map((lang) => (
          <Route key={lang} path={frontPagePath(lang)} element={<LandingPage pageLanguage={lang} />} />
        ))}
        <Route
          path="/cellars"
          element={
            <ProtectedRoute>
              <Layout><Cellars /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id"
          element={
            <ProtectedRoute>
              <Layout><CellarDetail /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/add-bottle"
          element={
            <ProtectedRoute>
              <Layout><AddBottle /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/import"
          element={
            <ProtectedRoute>
              <Layout><ImportBottles /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/import-cellar"
          element={
            <ProtectedRoute>
              <Layout><ImportCellar /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/export-cellar"
          element={
            <ProtectedRoute>
              <Layout><ExportCellar /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/racks"
          element={
            <ProtectedRoute>
              <Layout><CellarRacks /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/book"
          element={
            <ProtectedRoute>
              <Layout><CellarBook /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/wine-lists"
          element={
            <ProtectedRoute>
              <Layout><WineLists /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/wine-lists/:listId/edit"
          element={
            <ProtectedRoute>
              <Layout><WineListEditor /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/room"
          element={
            <ProtectedRoute>
              <Layout><CellarRoom /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/bottles/:bottleId"
          element={
            <ProtectedRoute>
              <Layout><BottleDetail /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/history"
          element={
            <ProtectedRoute>
              <Layout><CellarHistory /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/on-order"
          element={
            <ProtectedRoute>
              <Layout><CellarOnOrder /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/vintages/:wineId/:vintage"
          element={
            <ProtectedRoute>
              <Layout><VintagePage /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellars/:id/audit"
          element={
            <ProtectedRoute>
              <Layout><CellarAudit /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/wine-requests"
          element={
            <ProtectedRoute>
              <Layout><WineRequests /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/wine-drafts"
          element={
            <ProtectedRoute>
              <Layout><WineDrafts /></Layout>
            </ProtectedRoute>
          }
        />
        {/* Pick lists. The list page sits outside Layout, like Cellar Book,
            so Print gives a clean sheet. */}
        <Route
          path="/pick-lists"
          element={
            <ProtectedRoute>
              <Layout><PickLists /></Layout>
            </ProtectedRoute>
          }
        />
        {/* Tastings. One tasting sits outside Layout: at the table it is the
            whole screen, and it must stay on screen when the phone goes
            offline. The join page, the guest's page and a published write-up
            need no account. The list and the page of a group are read like any
            other page. */}
        <Route
          path="/tastings"
          element={
            <ProtectedRoute>
              <Layout><Tastings /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/tastings/groups/:id"
          element={
            <ProtectedRoute>
              <Layout><TastingGroup /></Layout>
            </ProtectedRoute>
          }
        />
        <Route path="/tastings/join/:code" element={<TastingJoin />} />
        <Route path="/tastings/guest/:id" element={<TastingGuest />} />
        <Route path="/tastings/writeup/:token" element={<TastingWriteup />} />
        <Route
          path="/tastings/:id"
          element={
            <ProtectedRoute>
              <Tasting />
            </ProtectedRoute>
          }
        />
        {/* A curator question from a notification: goes on to a bottle of the
            wine the member can open now, or shows the question on its own. */}
        <Route
          path="/questions/:id"
          element={
            <ProtectedRoute>
              <Layout><CuratorQuestion /></Layout>
            </ProtectedRoute>
          }
        />
        {/* Every curator question addressed to the member, grouped by cellar. */}
        <Route
          path="/questions"
          element={
            <ProtectedRoute>
              <Layout><CuratorQuestions /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/pick-lists/:id"
          element={
            <ProtectedRoute>
              <PickList />
            </ProtectedRoute>
          }
        />
        <Route
          path="/wishlist"
          element={
            <ProtectedRoute>
              <Layout><Wishlist /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/wishlist/add"
          element={
            <ProtectedRoute>
              <Layout><AddToWishlist /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/recommendations"
          element={
            <ProtectedRoute>
              <Layout><Recommendations /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/journal"
          element={
            <ProtectedRoute>
              <Layout><Journal /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/restock"
          element={
            <ProtectedRoute>
              <Layout><Restock /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/cellar-chat"
          element={
            <ProtectedRoute>
              <Layout><CellarChat /></Layout>
            </ProtectedRoute>
          }
        />

        {/* Community routes — discussions are publicly readable; reply/post requires auth.
            ReviewFeed (the "Reviews" tab) stays auth-only since its primary value is
            following users — opening it up is a separate enhancement. */}
        <Route
          path="/community"
          element={
            user ? <Layout><ReviewFeed /></Layout> : <Navigate to="/community/discussions" replace />
          }
        />
        <Route path="/community/discussions" element={<Layout><CommunityDiscussions /></Layout>} />
        <Route path="/community/discussions/:idOrSlug" element={<Layout><DiscussionDetail /></Layout>} />
        <Route
          path="/users/:userId"
          element={
            <ProtectedRoute>
              <Layout><UserProfile /></Layout>
            </ProtectedRoute>
          }
        />

        {/* Sommelier routes */}
        <Route
          path="/somm/maturity"
          element={
            <ProtectedRoute requireSomm>
              <Layout><SommMaturity /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/somm/prices"
          element={
            <ProtectedRoute requireSomm>
              <Layout><SommPrices /></Layout>
            </ProtectedRoute>
          }
        />

        {/* Settings */}
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <Layout><Settings /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/supporter"
          element={
            <ProtectedRoute>
              <Layout><Supporter /></Layout>
            </ProtectedRoute>
          }
        />
        {/* Redirect old /plans URL */}
        <Route path="/plans" element={<Navigate to="/supporter" replace />} />
        <Route
          path="/statistics"
          element={
            <ProtectedRoute>
              <Layout><Statistics /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <Layout><AnalyticsDashboard /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/statistics/card"
          element={
            <ProtectedRoute>
              <Layout><StatsCard /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/year-in-wine"
          element={
            <ProtectedRoute>
              <Layout><YearInWine /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/year-in-wine/:year"
          element={
            <ProtectedRoute>
              <Layout><YearInWine /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/bottles"
          element={
            <ProtectedRoute>
              <Layout><Bottles /></Layout>
            </ProtectedRoute>
          }
        />

        {/* NFC tag redirect — resolves rack ID to cellar and navigates */}
        <Route
          path="/nfc/rack/:rackId"
          element={
            <ProtectedRoute>
              <Layout><NfcRedirect /></Layout>
            </ProtectedRoute>
          }
        />

        {/* Public content — no auth required */}
        <Route path="/menu/:token" element={<PublicWineList />} />
        <Route path="/wines/:idOrSlug" element={<WinePage />} />
        <Route path="/wines/type/:type" element={<WineTypeDetail />} />
        <Route path="/regions/:slug" element={<RegionDetail />} />
        <Route path="/countries/:slug" element={<CountryDetail />} />
        <Route path="/grapes/:slug" element={<GrapeDetail />} />
        <Route path="/blog" element={<Layout><Blog /></Layout>} />
        <Route path="/blog/:slug" element={<Layout><BlogPost /></Layout>} />
        <Route path="/help" element={<Layout><Help /></Layout>} />
        {/* Public set-up docs for the MCP connector. Distinct from
            /connect-ai/authorize above, which is the OAuth consent screen. */}
        <Route path="/connect-ai" element={<Layout><ConnectAi /></Layout>} />
        {/* The beginner's guide to connecting Claude — Cellar Chat points here. */}
        <Route path="/connect-ai/claude" element={<Layout><ConnectClaude /></Layout>} />
        {/* The API guide and reference — public, English only. */}
        <Route path="/developers" element={<Layout><Developers key="api" /></Layout>} />
        {/* Keyed apart so moving between the two remounts the page (Developers leaveDevelopers). */}
        <Route path="/developers/registry" element={<Layout><Developers key="registry" page="registry" /></Layout>} />

        {/* Admin routes */}
        <Route
          path="/admin/wines"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminWines /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/requests"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminRequests /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/taxonomy"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminTaxonomy /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/images"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminImages /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/support"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminSupportTickets /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/wine-reports"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminWineReports /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/registry-data"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminRegistryData /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/ai-budget-requests"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminAiBudgetRequests /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/moderators"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminModerators /></Layout>
            </ProtectedRoute>
          }
        />
        {/* Moderator OR admin — mirrors the backend's requireModeratorOrAdmin */}
        <Route
          path="/admin/moderation-reports"
          element={
            <ProtectedRoute requireModerator>
              <Layout><AdminModerationReports /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/blog"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminBlog /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/stats"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminStats /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/mcp"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminMcp /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/bridge"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminBridge /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/add-ons"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminAddOns /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/blog/new"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminBlogEditor /></Layout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/blog/:id"
          element={
            <ProtectedRoute requireAdmin>
              <Layout><AdminBlogEditor /></Layout>
            </ProtectedRoute>
          }
        />

        {/* Support page (user-facing) */}
        <Route
          path="/support"
          element={
            <ProtectedRoute>
              <Layout><SupportPage /></Layout>
            </ProtectedRoute>
          }
        />

        {/* Super Admin — rendered without Layout (own full-screen shell) */}
        <Route
          path="/superadmin"
          element={
            <ProtectedRoute requireSuperAdmin>
              <SuperAdmin />
            </ProtectedRoute>
          }
        />

        {/* 404 fallback */}
        <Route path="*" element={<Navigate to={user ? '/cellars' : '/login'} replace />} />
      </Routes>
    </Suspense>
    <ReconsentModal />
    </>
  );
}

function App() {
  // Ask for the feature flags as the app starts, so the cellar list already
  // knows which screens to show (utils/featureFlags; cached between visits).
  useEffect(() => { loadFeatureFlags(); }, []);
  return (
    <HelmetProvider>
      <ThemeProvider>
        <BrowserRouter>
          <AuthProvider>
            <NotificationProvider>
                <Analytics />
                <AppRoutes />
            </NotificationProvider>
          </AuthProvider>
        </BrowserRouter>
      </ThemeProvider>
    </HelmetProvider>
  );
}

export default App;
