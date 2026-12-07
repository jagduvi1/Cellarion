import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import Youtube from '@tiptap/extension-youtube';
import TextAlign from '@tiptap/extension-text-align';
import Placeholder from '@tiptap/extension-placeholder';
import { getAdminBlogPost, getAdminBlogOriginals, createBlogPost, updateBlogPost } from '../api/blog';
import { apiJson } from '../utils/apiJson';
import { friendlyError } from '../utils/friendlyError';
import { BLOG_LANGUAGES, languageName } from '../utils/blogLanguage';
import './AdminBlogEditor.css';

function AdminBlogEditor() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const { apiFetch } = useAuth();
  const isNew = !id || id === 'new';

  const [title, setTitle] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [coverImage, setCoverImage] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [status, setStatus] = useState('draft');
  const [metaTitle, setMetaTitle] = useState('');
  const [metaDescription, setMetaDescription] = useState('');
  const [language, setLanguage] = useState('en');
  // The id of the original this post translates; '' for an original.
  const [translationOf, setTranslationOf] = useState('');
  // The posts a translation can point at, fetched the first time the Language
  // section is opened (null until then), so opening a post stays one request.
  // Until then the list holds the current original, which the load populates.
  const [originals, setOriginals] = useState(null);
  const [currentOriginal, setCurrentOriginal] = useState(null);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(!isNew);
  const [showSource, setShowSource] = useState(false);
  const [sourceHtml, setSourceHtml] = useState('');
  // Content fetched for an existing post, waiting for the editor to exist.
  // null = nothing pending.
  const [pendingContent, setPendingContent] = useState(null);

  const editor = useEditor({
    extensions: [
      // StarterKit brings Link and Underline itself; they are configured here, once.
      StarterKit.configure({
        heading: { levels: [2, 3, 4] },
        link: { openOnClick: false, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } }
      }),
      Image.configure({ inline: false, allowBase64: false }),
      Youtube.configure({ width: 640, height: 360 }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder: t('blog.editor.contentPlaceholder') })
    ],
    content: '',
  });

  // Load the post ONCE per id. This deliberately does not depend on `editor`:
  // useEditor hands back a fresh reference on re-render, so an `editor` dep
  // would make this callback — and the effect below — re-run after every
  // state update it causes, refetching in a tight loop until a call lands on
  // a replaced editor instance and throws, leaving the page stuck on its
  // spinner behind a "Failed to load post" alert.
  const loadPost = useCallback(async () => {
    if (isNew) return;
    setLoading(true);
    try {
      const res = await getAdminBlogPost(apiFetch, id);
      const data = await res.json().catch(() => ({}));
      // An error response is a failed load, not a TypeError further down.
      if (!res.ok || !data.post) throw new Error(data.error || `HTTP ${res.status}`);
      const post = data.post;
      setTitle(post.title);
      setExcerpt(post.excerpt || '');
      setCoverImage(post.coverImage || '');
      setTagsInput((post.tags || []).join(', '));
      setStatus(post.status);
      setMetaTitle(post.metaTitle || '');
      setMetaDescription(post.metaDescription || '');
      setLanguage(post.language || 'en');
      const original = post.translationOf && typeof post.translationOf === 'object' ? post.translationOf : null;
      setCurrentOriginal(original);
      setTranslationOf(original ? original._id : (post.translationOf || ''));
      // Handed to the editor by the effect below, once it exists.
      setPendingContent(post.content || '');
    } catch {
      alert(t('blog.editor.loadFailed'));
      navigate('/admin/blog');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiFetch, id, isNew]);

  useEffect(() => { loadPost(); }, [loadPost]);

  // Pour the loaded HTML into the editor as soon as it is ready — the fetch
  // usually wins the race against useEditor, so this cannot live in loadPost.
  useEffect(() => {
    if (!editor || editor.isDestroyed || pendingContent === null) return;
    editor.commands.setContent(pendingContent);
    setPendingContent(null);
  }, [editor, pendingContent]);

  const loadOriginals = async () => {
    if (originals) return;
    try {
      const data = await apiJson(getAdminBlogOriginals(apiFetch));
      // A post cannot translate itself.
      setOriginals((data?.posts || []).filter((p) => p._id !== id));
    } catch {
      setOriginals([]);
    }
  };

  const originalOptions = originals || (currentOriginal ? [currentOriginal] : []);

  const handleSave = async (publishOverride) => {
    if (!title.trim()) {
      alert(t('blog.editor.titleRequired'));
      return;
    }
    const content = showSource ? sourceHtml : editor.getHTML();
    if (!content || content === '<p></p>') {
      alert(t('blog.editor.contentRequired'));
      return;
    }

    setSaving(true);
    const data = {
      title: title.trim(),
      content,
      excerpt: excerpt.trim(),
      coverImage: coverImage.trim(),
      tags: tagsInput.split(',').map(t => t.trim()).filter(Boolean),
      status: publishOverride || status,
      metaTitle: metaTitle.trim(),
      metaDescription: metaDescription.trim(),
      language,
      translationOf: translationOf || null
    };

    try {
      if (isNew) {
        const result = await apiJson(createBlogPost(apiFetch, data));
        navigate(`/admin/blog/${result.post._id}`);
      } else {
        await apiJson(updateBlogPost(apiFetch, id, data));
      }
      if (publishOverride === 'published') {
        alert(t('blog.editor.published'));
      }
    } catch (err) {
      // A refusal with a reason (a translation in the same language as its
      // original, a second one in a language) says which; anything else is
      // the plain "could not save".
      alert(err?.body?.code ? friendlyError(err, t) : t('blog.editor.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const toggleSource = () => {
    if (!editor) return;
    if (showSource) {
      // Switching from source back to WYSIWYG — apply the edited HTML
      editor.commands.setContent(sourceHtml);
      setShowSource(false);
    } else {
      // Switching to source — grab current HTML
      setSourceHtml(editor.getHTML());
      setShowSource(true);
    }
  };

  const addLink = () => {
    const url = window.prompt(t('blog.editor.enterUrl'));
    if (url) {
      editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
    }
  };

  const addImage = () => {
    const url = window.prompt(t('blog.editor.enterImageUrl'));
    if (url) {
      editor.chain().focus().setImage({ src: url }).run();
    }
  };

  const addVideo = () => {
    const url = window.prompt(t('blog.editor.enterVideoUrl'));
    if (url) {
      editor.chain().focus().setYoutubeVideo({ src: url }).run();
    }
  };

  if (loading) return <div className="blog-loading">{t('blog.loading')}</div>;

  return (
    <div className="blog-editor-page">
      <div className="blog-editor-header">
        <h1>{isNew ? t('blog.editor.newPost') : t('blog.editor.editPost')}</h1>
        <div className="blog-editor-actions">
          <button className="btn btn-secondary" onClick={() => navigate('/admin/blog')} disabled={saving}>
            {t('blog.admin.cancel')}
          </button>
          <button className="btn btn-secondary" onClick={() => handleSave('draft')} disabled={saving}>
            {t('blog.editor.saveDraft')}
          </button>
          <button className="btn btn-primary" onClick={() => handleSave('published')} disabled={saving}>
            {t('blog.editor.publish')}
          </button>
        </div>
      </div>

      <div className="blog-editor-layout">
        <div className="blog-editor-main">
          <input
            type="text"
            className="blog-editor-title-input"
            placeholder={t('blog.editor.titlePlaceholder')}
            value={title}
            onChange={e => setTitle(e.target.value)}
          />

          {editor && (
            <div className="blog-editor-toolbar">
              <button onClick={() => editor.chain().focus().toggleBold().run()} className={editor.isActive('bold') ? 'active' : ''} title={t('blog.editor.toolbar.bold', 'Bold')}>
                <strong>B</strong>
              </button>
              <button onClick={() => editor.chain().focus().toggleItalic().run()} className={editor.isActive('italic') ? 'active' : ''} title={t('blog.editor.toolbar.italic', 'Italic')}>
                <em>I</em>
              </button>
              <button onClick={() => editor.chain().focus().toggleUnderline().run()} className={editor.isActive('underline') ? 'active' : ''} title={t('blog.editor.toolbar.underline', 'Underline')}>
                <u>U</u>
              </button>
              <div className="toolbar-divider" />
              <button onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} className={editor.isActive('heading', { level: 2 }) ? 'active' : ''} title={t('blog.editor.toolbar.heading2', 'Heading 2')}>
                H2
              </button>
              <button onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} className={editor.isActive('heading', { level: 3 }) ? 'active' : ''} title={t('blog.editor.toolbar.heading3', 'Heading 3')}>
                H3
              </button>
              <div className="toolbar-divider" />
              <button onClick={() => editor.chain().focus().toggleBulletList().run()} className={editor.isActive('bulletList') ? 'active' : ''} title={t('blog.editor.toolbar.bulletList', 'Bullet list')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg>
              </button>
              <button onClick={() => editor.chain().focus().toggleOrderedList().run()} className={editor.isActive('orderedList') ? 'active' : ''} title={t('blog.editor.toolbar.orderedList', 'Numbered list')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="10" y1="6" x2="21" y2="6"/><line x1="10" y1="12" x2="21" y2="12"/><line x1="10" y1="18" x2="21" y2="18"/><text x="2" y="8" fontSize="8" fill="currentColor" stroke="none" fontFamily="sans-serif">1</text><text x="2" y="14" fontSize="8" fill="currentColor" stroke="none" fontFamily="sans-serif">2</text><text x="2" y="20" fontSize="8" fill="currentColor" stroke="none" fontFamily="sans-serif">3</text></svg>
              </button>
              <button onClick={() => editor.chain().focus().toggleBlockquote().run()} className={editor.isActive('blockquote') ? 'active' : ''} title={t('blog.editor.toolbar.quote', 'Quote')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V21z"/><path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V21z"/></svg>
              </button>
              <div className="toolbar-divider" />
              <button onClick={addLink} className={editor.isActive('link') ? 'active' : ''} title={t('blog.editor.toolbar.addLink', 'Add link')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
              </button>
              {editor.isActive('link') && (
                <button onClick={() => editor.chain().focus().unsetLink().run()} title={t('blog.editor.toolbar.removeLink', 'Remove link')}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="1" y1="1" x2="23" y2="23"/><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                </button>
              )}
              <button onClick={addImage} title={t('blog.editor.toolbar.addImage', 'Add image')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
              </button>
              <button onClick={addVideo} title={t('blog.editor.toolbar.addVideo', 'Add YouTube video')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polygon points="5 3 19 12 5 21 5 3"/></svg>
              </button>
              <div className="toolbar-divider" />
              <button onClick={() => editor.chain().focus().setTextAlign('left').run()} className={editor.isActive({ textAlign: 'left' }) ? 'active' : ''} title={t('blog.editor.toolbar.alignLeft', 'Align left')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="17" y1="10" x2="3" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="17" y1="14" x2="3" y2="14"/><line x1="21" y1="18" x2="3" y2="18"/></svg>
              </button>
              <button onClick={() => editor.chain().focus().setTextAlign('center').run()} className={editor.isActive({ textAlign: 'center' }) ? 'active' : ''} title={t('blog.editor.toolbar.alignCenter', 'Align center')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="10" x2="6" y2="10"/><line x1="21" y1="6" x2="3" y2="6"/><line x1="18" y1="14" x2="6" y2="14"/><line x1="21" y1="18" x2="3" y2="18"/></svg>
              </button>
              <div className="toolbar-divider" />
              <button onClick={() => editor.chain().focus().setHorizontalRule().run()} title={t('blog.editor.toolbar.horizontalRule', 'Horizontal rule')}>
                —
              </button>
              <button onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} title={t('blog.editor.toolbar.undo', 'Undo')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
              </button>
              <button onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} title={t('blog.editor.toolbar.redo', 'Redo')}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.13-9.36L23 10"/></svg>
              </button>
              <div className="toolbar-divider" />
              <button onClick={toggleSource} className={showSource ? 'active' : ''} title={t('blog.editor.sourceCode')}>
                &lt;/&gt;
              </button>
            </div>
          )}

          <div className="blog-editor-content">
            {showSource ? (
              <textarea
                className="blog-editor-source"
                value={sourceHtml}
                onChange={e => setSourceHtml(e.target.value)}
                spellCheck={false}
              />
            ) : (
              <EditorContent editor={editor} />
            )}
          </div>
        </div>

        <aside className="blog-editor-sidebar">
          <div className="blog-editor-field">
            <label>{t('blog.editor.excerpt')}</label>
            <textarea
              value={excerpt}
              onChange={e => setExcerpt(e.target.value)}
              placeholder={t('blog.editor.excerptPlaceholder')}
              maxLength={500}
              rows={3}
            />
          </div>

          <div className="blog-editor-field">
            <label>{t('blog.editor.coverImage')}</label>
            <input
              type="url"
              value={coverImage}
              onChange={e => setCoverImage(e.target.value)}
              placeholder="https://..."
            />
            {coverImage && (() => {
              try {
                const parsed = new URL(coverImage);
                if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                  return <img src={parsed.href} alt={t('blog.editor.coverPreviewAlt', 'Cover preview')} className="blog-editor-cover-preview" />;
                }
              } catch { /* invalid URL */ }
              return null;
            })()}
          </div>

          <div className="blog-editor-field">
            <label>{t('blog.editor.tags')}</label>
            <input
              type="text"
              value={tagsInput}
              onChange={e => setTagsInput(e.target.value)}
              placeholder={t('blog.editor.tagsPlaceholder')}
            />
          </div>

          <details
            className="blog-editor-seo"
            onToggle={(e) => { if (e.currentTarget.open) loadOriginals(); }}
          >
            <summary>{t('blog.editor.languageSummary', { language: languageName(language, i18n?.language) })}</summary>
            <div className="blog-editor-field">
              <label htmlFor="blog-editor-language">{t('blog.editor.language')}</label>
              <select id="blog-editor-language" value={language} onChange={e => setLanguage(e.target.value)}>
                {[...new Set([...BLOG_LANGUAGES, language])].map(code => (
                  <option key={code} value={code}>{languageName(code, i18n?.language)} ({code})</option>
                ))}
              </select>
            </div>
            <div className="blog-editor-field">
              <label htmlFor="blog-editor-translation-of">{t('blog.editor.translationOf')}</label>
              <select id="blog-editor-translation-of" value={translationOf} onChange={e => setTranslationOf(e.target.value)}>
                <option value="">{t('blog.editor.translationOfNone')}</option>
                {originalOptions.map(p => (
                  <option key={p._id} value={p._id}>{p.title} ({p.language || 'en'})</option>
                ))}
              </select>
              <span className="blog-editor-hint">{t('blog.editor.translationHint')}</span>
            </div>
          </details>

          <details className="blog-editor-seo">
            <summary>{t('blog.editor.seoSettings')}</summary>
            <div className="blog-editor-field">
              <label>{t('blog.editor.metaTitle')}</label>
              <input
                type="text"
                value={metaTitle}
                onChange={e => setMetaTitle(e.target.value)}
                placeholder={title || t('blog.editor.metaTitlePlaceholder')}
                maxLength={70}
              />
              <span className="blog-editor-charcount">{metaTitle.length}/70</span>
            </div>
            <div className="blog-editor-field">
              <label>{t('blog.editor.metaDescription')}</label>
              <textarea
                value={metaDescription}
                onChange={e => setMetaDescription(e.target.value)}
                placeholder={t('blog.editor.metaDescriptionPlaceholder')}
                maxLength={160}
                rows={2}
              />
              <span className="blog-editor-charcount">{metaDescription.length}/160</span>
            </div>
          </details>
        </aside>
      </div>
    </div>
  );
}

export default AdminBlogEditor;
