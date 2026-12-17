import { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { lazy } from '../utils/lazyWithReload';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getDiscussions, createDiscussion, getForumLanguages } from '../api/discussions';
import DiscussionCard from '../components/DiscussionCard';
import CategoryBadge, { CATEGORY_SLUGS } from '../components/CategoryBadge';
import CommunityCTA from '../components/CommunityCTA';
// Lazy: the rich-text composer pulls in tiptap/prosemirror (~120 kB gzip) —
// read-only visitors (and crawlers) should not download an editor.
const DiscussionComposer = lazy(() => import('../components/DiscussionComposer'));
import Modal from '../components/Modal';
import WineSearchPicker from '../components/WineSearchPicker';
import SEOHead from '../components/SEOHead';
import './Discussions.css';

const CATEGORIES = CATEGORY_SLUGS;
const SORT_KEYS = ['active', 'trending', 'newest', 'most-replies'];

function Discussions() {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const location = useLocation();
  const [discussions, setDiscussions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);

  const [category, setCategory] = useState('');
  // Language section. English is the forum's default view AND the default
  // for a new thread — a member picks another language
  // deliberately, and a moderator moves anything mis-filed.
  const [language, setLanguage] = useState('en');
  const [languages, setLanguages] = useState([]);
  const [sort, setSort] = useState('active');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Create modal state
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ title: '', body: '', category: 'general', language: 'en' });
  const [bodyTextLength, setBodyTextLength] = useState(0);
  const [linkedWine, setLinkedWine] = useState(null);
  const [linkedBlogPost, setLinkedBlogPost] = useState(null);
  const [formError, setFormError] = useState(null);
  const BODY_VISIBLE_MAX = 5000;

  const sortLabels = {
    'active': t('discussions.sortMostActive'),
    'trending': t('discussions.sortTrending'),
    'newest': t('discussions.sortNewest'),
    'most-replies': t('discussions.sortMostReplies')
  };

  // Latest-wins guard: every filter change starts a new load, and a slower
  // answer for the previous filter (or a "Load more" started under it) must
  // not land in the list for the filter now on screen.
  const fetchSeq = useRef(0);

  const fetchDiscussions = useCallback(async (p, replace = false, seq = fetchSeq.current) => {
    try {
      if (replace) setLoading(true);
      else setLoadingMore(true);

      const params = new URLSearchParams({ page: p, limit: 20, sort });
      if (category) params.set('category', category);
      params.set('language', language);
      if (searchQuery) params.set('q', searchQuery);

      const res = await getDiscussions(apiFetch, params.toString());
      const data = await res.json();
      if (seq !== fetchSeq.current) return;

      if (res.ok) {
        setDiscussions(prev => replace ? data.discussions : [...prev, ...data.discussions]);
        setPage(p);
        setHasMore(p < data.pages);
        setError(null);
      } else {
        setError(data.error || t('discussions.failedLoad'));
      }
    } catch {
      if (seq === fetchSeq.current) setError(t('discussions.failedLoad'));
    } finally {
      if (seq === fetchSeq.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [apiFetch, category, sort, searchQuery, language, t]);

  useEffect(() => {
    const seq = ++fetchSeq.current;
    setDiscussions([]);
    fetchDiscussions(1, true, seq);
  }, [category, sort, searchQuery, language]); // eslint-disable-line react-hooks/exhaustive-deps

  // The open sections. Only fetched once; a failure leaves `languages` empty,
  // which hides the switcher and leaves the English forum working exactly as
  // it did before — the section list is an enhancement, not a dependency.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await getForumLanguages(apiFetch);
        const data = await res.json();
        if (!cancelled && res.ok && Array.isArray(data.languages)) setLanguages(data.languages);
      } catch { /* switcher stays hidden */ }
    })();
    return () => { cancelled = true; };
  }, [apiFetch]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setSearchQuery(searchInput.trim());
  };

  const clearSearch = () => {
    setSearchInput('');
    setSearchQuery('');
  };

  // Pre-fill the create modal when the user arrives from a wine page's
  // "Start a discussion about this wine" CTA. We use route state (not a query
  // param) so the wine object stays attached without a refetch and the URL
  // stays clean. Only fires for logged-in users — anon doesn't get the CTA.
  useEffect(() => {
    if (user && location.state?.newDiscussionWine) {
      setLinkedWine(location.state.newDiscussionWine);
      setShowCreate(true);
      // Clear the state so a Back-then-Forward doesn't re-open the modal
      // (only the handed-over part: the router's key/idx stay).
      window.history.replaceState({ ...window.history.state, usr: null }, '');
    }
  }, [user, location.state]);

  // Same pattern for "Discuss this post" on a blog article. Route state again
  // rather than a query param, so the post's title can seed the thread title
  // without a refetch and the URL stays clean.
  useEffect(() => {
    if (user && location.state?.newDiscussionBlogPost) {
      const bp = location.state.newDiscussionBlogPost;
      setLinkedBlogPost(bp);
      setForm((f) => ({ ...f, title: bp.title ? `Re: ${bp.title}`.slice(0, 200) : f.title }));
      setShowCreate(true);
      window.history.replaceState({ ...window.history.state, usr: null }, '');
    }
  }, [user, location.state]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setFormError(null);

    // Body validation matches the backend's visibleTextLength check: empty
    // HTML or HTML with only whitespace counts as empty.
    if (!form.title.trim() || bodyTextLength < 10) {
      setFormError(t('discussions.titleBodyRequired'));
      return;
    }

    setCreating(true);
    try {
      const payload = { ...form };
      if (linkedWine) payload.wineDefinition = linkedWine._id;
      if (linkedBlogPost) payload.blogPost = linkedBlogPost._id;
      const res = await createDiscussion(apiFetch, payload);
      const data = await res.json();

      if (res.ok) {
        setShowCreate(false);
        setForm({ title: '', body: '', category: 'general', language: 'en' });
        setBodyTextLength(0);
        setLinkedWine(null);
        setLinkedBlogPost(null);
        // Prepend new discussion to list
        setDiscussions(prev => [data.discussion, ...prev]);
      } else {
        setFormError(data.error || t('discussions.failedCreate'));
      }
    } catch {
      setFormError(t('discussions.failedCreate'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="discussions-page">
      <SEOHead
        title={t('discussions.seoTitle', 'Wine Discussions — Cellarion Community')}
        description={t('discussions.seoDescription', 'Public wine discussion forum: tasting notes, food pairing, cellar tips, and recommendations from Cellarion users.')}
        path="/community/discussions"
        jsonLd={{
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: 'Wine Discussions — Cellarion Community',
          description: 'Public wine discussion forum: tasting notes, food pairing, cellar tips, and recommendations from Cellarion users.',
          ...(discussions.length > 0 ? {
            mainEntity: {
              '@type': 'ItemList',
              numberOfItems: discussions.length,
              itemListElement: discussions.slice(0, 20).map((d, i) => ({
                '@type': 'ListItem',
                position: i + 1,
                url: `https://cellarion.app/community/discussions/${d.slug || d._id}`,
                name: d.title
              }))
            }
          } : {})
        }}
      />
      {/* The page heading lives in the CommunityDiscussions wrapper (the
          sole place this component is rendered) — a second h1 here would
          duplicate it. */}
      <form className="discussions__search" onSubmit={handleSearchSubmit} role="search">
        <input
          type="search"
          className="input discussions__search-input"
          value={searchInput}
          onChange={e => setSearchInput(e.target.value)}
          placeholder={t('discussions.searchPlaceholder')}
          aria-label={t('discussions.searchPlaceholder')}
        />
        {searchQuery && (
          <button type="button" className="btn btn-secondary btn-small" onClick={clearSearch}>
            {t('common.cancel')}
          </button>
        )}
        <button type="submit" className="btn btn-primary btn-small">
          {t('discussions.search')}
        </button>
      </form>

      <div className="discussions__controls">
        <div className="discussions__filters">
          <div className="discussions__categories">
            <button
              className={`chip discussions__cat-btn ${!category ? 'active' : ''}`}
              onClick={() => setCategory('')}
            >
              {t('discussions.all')}
            </button>
            {CATEGORIES.map(cat => (
              <CategoryBadge
                key={cat}
                category={cat}
                onClick={() => setCategory(cat === category ? '' : cat)}
              />
            ))}
          </div>
          {/* Language section. Hidden until a second section exists — a forum
              in one language should not carry a control that does nothing. */}
          {languages.length > 1 && (
            <select
              className="input discussions__language"
              value={language}
              onChange={e => setLanguage(e.target.value)}
              aria-label={t('discussions.languageSection')}
            >
              {languages.map(l => (
                <option key={l.code} value={l.code}>
                  {l.nativeName && l.nativeName !== l.name ? `${l.name} · ${l.nativeName}` : l.name}
                </option>
              ))}
            </select>
          )}
          <select
            className="input discussions__sort"
            value={sort}
            onChange={e => setSort(e.target.value)}
          >
            {SORT_KEYS.map(key => (
              <option key={key} value={key}>{sortLabels[key]}</option>
            ))}
          </select>
        </div>
        {user ? (
          <button className="btn btn-primary" onClick={() => setShowCreate(true)}>
            {t('discussions.newDiscussion')}
          </button>
        ) : null}
      </div>

      {!user && <CommunityCTA variant="inline" />}

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <p className="discussions__loading">{t('common.loading')}</p>
      ) : discussions.length === 0 ? (
        <div className="discussions__empty card">
          <h3>{t('discussions.noDiscussions')}</h3>
          <p>{user ? t('discussions.noDiscussionsHint') : t('discussions.signInToStart')}</p>
        </div>
      ) : (
        <div className="discussions__list">
          {discussions.map(d => (
            <DiscussionCard key={d._id} discussion={d} />
          ))}
        </div>
      )}

      {hasMore && (
        <div className="discussions__load-more">
          <button
            className="btn btn-secondary"
            onClick={() => fetchDiscussions(page + 1)}
            disabled={loadingMore}
          >
            {loadingMore ? t('common.loading') : t('discussions.loadMore')}
          </button>
        </div>
      )}

      {showCreate && (
        <Modal title={t('discussions.newDiscussion')} onClose={() => setShowCreate(false)}>
          <form onSubmit={handleCreate} className="discussions__create-form">
            {formError && <div className="alert alert-error">{formError}</div>}

            <div className="form-group">
              <label className="form-label">{t('discussions.category')}</label>
              <select
                className="input"
                value={form.category}
                onChange={e => setForm(f => ({ ...f, category: e.target.value }))}
              >
                {CATEGORIES.map(cat => (
                  <option key={cat} value={cat}>{t(`discussions.categories.${cat}`)}</option>
                ))}
              </select>
            </div>

            {/* Language section — English unless the author changes it. The
                hint states the expectation plainly rather than leaving people
                to guess why their French thread got moved. */}
            {languages.length > 1 && (
              <div className="form-group">
                <label className="form-label">{t('discussions.languageSection')}</label>
                <select
                  className="input"
                  value={form.language}
                  onChange={e => setForm(f => ({ ...f, language: e.target.value }))}
                >
                  {languages.map(l => (
                    <option key={l.code} value={l.code}>
                      {l.nativeName && l.nativeName !== l.name ? `${l.name} · ${l.nativeName}` : l.name}
                    </option>
                  ))}
                </select>
                <small className="discussions__language-hint">{t('discussions.languageHint')}</small>
              </div>
            )}

            <div className="form-group">
              <label className="form-label">{t('discussions.title')}</label>
              <input
                type="text"
                className="input"
                value={form.title}
                onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                placeholder={t('discussions.titlePlaceholder')}
                maxLength={200}
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label">{t('discussions.body')}</label>
              <Suspense fallback={<div className="loading">{t('common.loading')}</div>}>
                <DiscussionComposer
                  value={form.body}
                  onChange={(html) => setForm(f => ({ ...f, body: html }))}
                  onTextLengthChange={setBodyTextLength}
                  placeholder={t('discussions.bodyPlaceholder')}
                  maxVisibleLength={BODY_VISIBLE_MAX}
                  minHeight={160}
                />
              </Suspense>
            </div>

            <div className="form-group">
              <label className="form-label">{t('discussions.linkWine')}</label>
              <WineSearchPicker selected={linkedWine} onSelect={setLinkedWine} />
            </div>

            <div className="discussions__create-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setShowCreate(false)}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? t('common.creating') : t('discussions.createDiscussion')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

export default Discussions;
