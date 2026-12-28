import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation, Trans } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import { useAuth } from '../contexts/AuthContext';
import { track } from '../utils/track';
import { isHostedOrigin } from '../utils/mcpConnect';
import './CellarChat.css';
import { formatVintage } from '../utils/vintage';
import { DOT } from '../utils/dot';
import { ListFilter } from 'lucide-react';
import Icon from '../components/Icon';

// ── Session storage keys ─────────────────────────────────────────────────────

const SESSION_MESSAGES_KEY = 'cellarChat.messages';
// What a question takes along of the conversation. The server reads the last
// turns and 2,000 characters of each (backend routes/chat), so the rest stays here.
const HISTORY_TURNS_SENT = 20;
const HISTORY_CHARS_SENT = 2000;
const SESSION_CONTEXT_KEY = 'cellarChat.wineContext';

// ── Starter prompts by category (i18n keys under cellarChat.*) ───────────────

const PROMPT_CATEGORIES = [
  {
    key: 'foodPairing',
    promptKeys: ['food1', 'food2', 'food3', 'food4'],
  },
  {
    key: 'occasion',
    promptKeys: ['occasion1', 'occasion2', 'occasion3', 'occasion4'],
  },
  {
    key: 'cellarCheck',
    promptKeys: ['cellar1', 'cellar2', 'cellar3', 'cellar4'],
  },
  {
    key: 'moodStyle',
    promptKeys: ['mood1', 'mood2', 'mood3', 'mood4'],
  },
];

// ── Sub-components ────────────────────────────────────────────────────────────

function WineCard({ wine }) {
  const { t } = useTranslation();
  const hasLink = wine.cellarId && wine.bottleId;
  const Wrapper = hasLink ? Link : 'div';
  const linkProps = hasLink
    ? { to: `/cellars/${wine.cellarId}/bottles/${wine.bottleId}`, state: { fromChat: true } }
    : {};

  return (
    <Wrapper className="cellar-chat__wine-card" aria-label={wine.grapes?.join(', ')} {...linkProps}>
      <div className="cellar-chat__wine-card-name">{wine.name}</div>
      <div className="cellar-chat__wine-card-meta">
        {[wine.producer, formatVintage(wine.vintage, t)].filter(Boolean).join(DOT)}
      </div>
      {wine.region && (
        <div className="cellar-chat__wine-card-meta">{wine.region}</div>
      )}
      {hasLink && <div className="cellar-chat__wine-card-arrow">›</div>}
    </Wrapper>
  );
}

function ExpandedQueryHint({ text }) {
  const { t } = useTranslation();
  return (
    <div className="cellar-chat__expanded-query">
      <span className="cellar-chat__expanded-query-label">{t('cellarChat.searchingFor')}</span>
      <span className="cellar-chat__expanded-query-text">{text}</span>
    </div>
  );
}

function Message({ msg }) {
  const isUser = msg.role === 'user';
  return (
    <div className={`cellar-chat__msg cellar-chat__msg--${isUser ? 'user' : 'assistant'}`}>
      <div className={`cellar-chat__bubble${msg.thinking ? ' cellar-chat__bubble--thinking' : ''}`}>
        {isUser || msg.thinking
          ? msg.text
          : <ReactMarkdown rehypePlugins={[rehypeSanitize]} disallowedElements={['img']} unwrapDisallowed>{msg.text}</ReactMarkdown>
        }
      </div>
      {msg.expandedQuery && <ExpandedQueryHint text={msg.expandedQuery} />}
      {msg.wines?.length > 0 && (
        <div className="cellar-chat__wines">
          {msg.wines.map((w) => (
            <WineCard key={w.bottleId || w.wineDefinitionId} wine={w} />
          ))}
        </div>
      )}
    </div>
  );
}

// Points people who enjoy Cellar Chat at Cellarion connected to Claude (MCP),
// which can do far more with a cellar than this one-question-at-a-time chat.
// Two quiet places only: under the starter tips, and when the limit is reached.
// Only on cellarion.app (claude.ai cannot reach most self-hosted servers) and
// never in the demo (the consent screen refuses demo accounts).
function ClaudeHint({ atLimit }) {
  const { t } = useTranslation();
  return (
    <div className="cellar-chat__claude-hint">
      {atLimit
        ? t('cellarChat.claudeHint.limit', 'Want to keep asking? Claude can answer questions about your cellar too.')
        : t('cellarChat.claudeHint.body', 'Enjoying Cellar Chat? Claude can do even more with your cellar: count and compare every bottle, log what you drink and add new bottles for you.')}
      {' '}
      <Link
        to="/connect-ai/claude"
        onClick={() => track('claude-guide-opened', { via: atLimit ? 'chat-limit' : 'chat-start' })}
      >
        {t('cellarChat.claudeHint.link', 'Connect Cellarion to Claude (free, about five minutes)')} &rarr;
      </Link>
    </div>
  );
}

function StarterPrompts({ onSelect, disabled, showClaudeHint }) {
  const { t } = useTranslation();
  const [openCategory, setOpenCategory] = useState(null);

  return (
    <div className="cellar-chat__starters">
      <div className="cellar-chat__starters-title">{t('cellarChat.tryAsking')}</div>
      <div className="cellar-chat__starters-categories">
        {PROMPT_CATEGORIES.map((cat) => (
          <div key={cat.key} className="cellar-chat__starter-cat">
            <button
              className={`cellar-chat__starter-cat-btn${openCategory === cat.key ? ' open' : ''}`}
              onClick={() => setOpenCategory(openCategory === cat.key ? null : cat.key)}
            >
              {t(`cellarChat.categories.${cat.key}`)}
            </button>
            {openCategory === cat.key && (
              <div className="cellar-chat__starter-prompts">
                {cat.promptKeys.map((p) => (
                  <button
                    key={p}
                    className="chip cellar-chat__prompt-chip"
                    onClick={() => { onSelect(t(`cellarChat.prompts.${p}`)); setOpenCategory(null); }}
                    disabled={disabled}
                  >
                    {t(`cellarChat.prompts.${p}`)}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="cellar-chat__tip">
        <strong>{t('cellarChat.tipLabel')}</strong> {t('cellarChat.tipBody')}
        <br />
        <Trans i18nKey="cellarChat.tipExample" components={{ 1: <em />, 3: <em /> }} />
      </div>
      {showClaudeHint && <ClaudeHint />}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function CellarChat() {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const defaultCellarId = user?.preferences?.defaultCellarId || null;

  const [cellars, setCellars] = useState([]);
  const [selectedCellarIds, setSelectedCellarIds] = useState(
    () => defaultCellarId ? [defaultCellarId] : []
  );
  const [cellarPickerOpen, setCellarPickerOpen] = useState(false);

  // Fetch user's cellars for the selector
  useEffect(() => {
    apiFetch('/api/cellars')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data?.cellars) setCellars(data.cellars);
      })
      .catch(() => {});
  }, [apiFetch]);

  // Restore from sessionStorage on mount
  const [messages, setMessages] = useState(() => {
    try {
      const saved = sessionStorage.getItem(SESSION_MESSAGES_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch { return []; }
  });
  const [wineContext, setWineContext] = useState(() => {
    try {
      return sessionStorage.getItem(SESSION_CONTEXT_KEY) || null;
    } catch { return null; }
  });

  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [usage, setUsage] = useState(null);
  const bottomRef = useRef(null);
  const inputRef = useRef(null);
  // On a touch screen there is no Shift+Enter to explain, and the long hint
  // takes two or three lines on a phone. Read once: the kind of pointer does
  // not change while the page is open.
  const [touch] = useState(() => {
    try { return window.matchMedia('(pointer: coarse)').matches; } catch { return false; }
  });

  // Persist conversation to sessionStorage
  useEffect(() => {
    try {
      const toSave = messages.filter(m => !m.thinking);
      sessionStorage.setItem(SESSION_MESSAGES_KEY, JSON.stringify(toSave));
      sessionStorage.setItem(SESSION_CONTEXT_KEY, wineContext || '');
    } catch { /* quota exceeded or private mode */ }
  }, [messages, wineContext]);

  useEffect(() => {
    apiFetch('/api/chat/usage')
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (data) setUsage(data); })
      .catch(() => {});
  }, [apiFetch]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const atLimit = usage && usage.limit !== -1 && usage.used >= usage.limit;
  // Waits for the usage count, so a user already at the limit never gets the
  // starter version first (or has a click on it counted as chat-start).
  const claudeHintAllowed = isHostedOrigin(window.location.origin) && !user?.isDemo;
  // Not for someone who has already connected Claude: the usage answer says
  // whether a connection is live (aiConnected).
  const claudeHint = !claudeHintAllowed || !usage || usage.aiConnected ? null : atLimit ? 'limit' : 'start';

  // Build conversation history from messages state (text only, no wine cards / thinking)
  const buildHistory = useCallback(() =>
    messages
      .filter(m => !m.thinking)
      .slice(-HISTORY_TURNS_SENT)
      .map(m => ({ role: m.role, content: String(m.text || '').slice(0, HISTORY_CHARS_SENT) })),
    [messages]
  );

  const send = async (text) => {
    const trimmed = text.trim();
    if (!trimmed || loading || atLimit) return;

    const history = buildHistory();
    const hasHistory = history.length > 0;

    setError(null);
    setMessages(prev => [...prev, { role: 'user', text: trimmed }]);
    setInput('');
    setLoading(true);

    const thinkingText = hasHistory && wineContext
      ? t('cellarChat.thinking')
      : t('cellarChat.searchingCellar');
    setMessages(prev => [...prev, { role: 'assistant', text: thinkingText, thinking: true }]);

    try {
      const res = await apiFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          useQueryExpansion: true,
          history,
          previousWines: wineContext,
          cellarIds: selectedCellarIds.length > 0 ? selectedCellarIds : [],
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        setMessages(prev => prev.filter(m => !m.thinking));
        // Two kinds of 429: the daily/period quota carries used/limit in its
        // body; the per-minute burst limiter doesn't. Only lock the composer
        // for a real quota exhaustion — burst 429s just show the error above.
        if (res.status === 429 && data.limit != null && data.used != null) {
          setError(t(
            data.period === 'weekly' ? 'cellarChat.errorQuotaWeekly' : 'cellarChat.errorQuotaDaily',
            { count: data.limit }
          ));
          setUsage(prev => prev
            ? { ...prev, used: Math.max(data.used, data.limit), limit: data.limit, period: data.period || prev.period }
            : null);
        } else if (res.status === 429) {
          setError(t('cellarChat.errorBurst'));
        } else {
          setError(data.error || t('cellarChat.errorGeneric'));
        }
        return;
      }

      // Update usage
      if (data.used != null) {
        setUsage(prev => prev
          ? { ...prev, used: data.used, period: data.period || prev.period }
          : { used: data.used, limit: data.limit, plan: user?.plan || 'free', period: data.period || 'daily' }
        );
      }

      // Save wine context for follow-ups
      if (data.wineContext) setWineContext(data.wineContext);

      // Replace thinking bubble with final answer
      setMessages(prev => [
        ...prev.filter(m => !m.thinking),
        { role: 'assistant', text: data.answer || '', wines: data.wines || [], expandedQuery: data.expandedQuery || null },
      ]);
    } catch {
      setMessages(prev => prev.filter(m => !m.thinking));
      setError(t('cellarChat.errorNetwork'));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    send(input);
  };

  const handleKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  };

  const startNewChat = () => {
    setMessages([]);
    setWineContext(null);
    setError(null);
  };

  const placeholder = atLimit
    ? (usage?.period === 'weekly' ? t('cellarChat.placeholderLimitWeekly') : t('cellarChat.placeholderLimitDaily'))
    : touch
      ? t('cellarChat.placeholderTouch', 'Ask about your cellar…')
      : t('cellarChat.placeholder');

  // The box grows with what is in it, the placeholder included, up to the CSS
  // max-height, and shrinks again once a message is sent. With rows={1} alone
  // it stayed one line high, so a longer question or a placeholder that wraps
  // on a phone was cut off. Measured again when the width changes, since that
  // changes where the text wraps.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return undefined;
    const fit = () => {
      el.style.height = 'auto';
      const border = el.offsetHeight - el.clientHeight;
      el.style.height = `${el.scrollHeight + border}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [input, placeholder]);

  const usagePeriodLabel = usage?.period === 'weekly'
    ? t('cellarChat.usagePeriodWeek')
    : t('cellarChat.usagePeriodToday');
  const usageLabel = usage
    ? (usage.limit === -1 ? null : `${usage.used} / ${usage.limit} ${usagePeriodLabel}`)
    : null;

  return (
    <div className="cellar-chat">
      <div className="cellar-chat__header">
        <h1 className="cellar-chat__title">{t('cellarChat.title')}</h1>
        <div className="cellar-chat__header-controls">
          {messages.length > 0 && (
            <button
              className="cellar-chat__new-chat"
              onClick={startNewChat}
              disabled={loading}
              aria-label={t('cellarChat.newChatAria')}
            >
              {t('cellarChat.newChat')}
            </button>
          )}
          {usageLabel && (
            <span className={`cellar-chat__usage${atLimit ? ' at-limit' : ''}`}>
              {usageLabel}
            </span>
          )}
        </div>
      </div>

      {cellars.length > 1 && (
        <div className="cellar-chat__scope">
          <button
            type="button"
            className="cellar-chat__scope-btn"
            onClick={() => setCellarPickerOpen(o => !o)}
            aria-expanded={cellarPickerOpen}
          >
            <Icon icon={ListFilter} size="sm" />
            {selectedCellarIds.length === 0
              ? t('cellarChat.allCellars')
              : selectedCellarIds.length === 1
                ? (cellars.find(c => c._id === selectedCellarIds[0])?.name || t('cellarChat.selectedCellar'))
                : t('cellarChat.nCellars', { count: selectedCellarIds.length })}
          </button>
          {cellarPickerOpen && (
            <div className="cellar-chat__scope-dropdown">
              <label className="cellar-chat__scope-option">
                <input
                  type="checkbox"
                  checked={selectedCellarIds.length === 0}
                  onChange={() => setSelectedCellarIds([])}
                />
                <span>{t('cellarChat.allCellars')}</span>
              </label>
              {cellars.map(c => (
                <label key={c._id} className="cellar-chat__scope-option">
                  <input
                    type="checkbox"
                    checked={selectedCellarIds.includes(c._id)}
                    onChange={() => {
                      setSelectedCellarIds(prev => {
                        if (prev.includes(c._id)) {
                          const next = prev.filter(id => id !== c._id);
                          return next;
                        }
                        return [...prev, c._id];
                      });
                    }}
                  />
                  <span>{c.name}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="cellar-chat__messages">
        {messages.length === 0 ? (
          <StarterPrompts onSelect={send} disabled={loading} showClaudeHint={claudeHint === 'start'} />
        ) : (
          messages.map((msg, i) => <Message key={i} msg={msg} />)
        )}
        <div ref={bottomRef} />
      </div>

      {error && <div className="cellar-chat__error">{error}</div>}
      {claudeHint === 'limit' && <ClaudeHint atLimit />}

      <form className="cellar-chat__form" onSubmit={handleSubmit}>
        <textarea
          ref={inputRef}
          className="cellar-chat__input"
          placeholder={placeholder}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKey}
          disabled={loading || atLimit}
          rows={1}
        />
        <button
          type="submit"
          className="cellar-chat__send"
          disabled={loading || !input.trim() || atLimit}
          aria-label={t('cellarChat.send')}
        >
          ↑
        </button>
      </form>
    </div>
  );
}
