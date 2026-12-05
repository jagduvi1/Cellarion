# Typography — six sizes, nine roles

Every text style in the app comes from the type scale in `frontend/src/index.css`. A stylesheet picks a **role** for what the text is (a caption, a label, a card title), never a size. The role carries size, weight, line height and family together as `font` shorthand, so the four cannot drift apart from page to page.

```css
.wine-producer {
  font: var(--text-meta);
  color: var(--color-text-muted);
}
```

## The scale

| Step | rem | px |
|---|---:|---:|
| `--font-size-100` | 0.75 | 12 |
| `--font-size-200` | 0.875 | 14 |
| `--font-size-300` | 1 | 16 |
| `--font-size-400` | 1.125 | 18 |
| `--font-size-500` | 1.375 | 22 |
| `--font-size-600` | 1.75 | 28 |

12px is the floor. Pages use the roles below, not the steps.

## The roles

| Role | Size | Line height | Weight | Family | Use it for |
|---|---:|---:|---:|---|---|
| `--text-caption` | 12 | 1.4 | 400 | Inter | Fine print, timestamps, chart axes |
| `--text-badge` | 12 | 1.2 | 600 | Inter | Badges, chips, counts |
| `--text-label` | 12 | 1.4 | 600 | Inter | Section labels; use the `.section-label` class, which adds uppercase and 0.06em |
| `--text-meta` | 14 | 1.4 | 400 | Inter | Secondary lines: producer, region, keys in a key/value list |
| `--text-ui` | 14 | 1.4 | 500 | Inter | Buttons, tabs, links, values in a key/value list |
| `--text-body` | 16 | 1.5 | 400 | Inter | Running text, form fields |
| `--text-title` | 18 | 1.3 | 600 | Inter | Card and list item titles |
| `--text-h2` | 22 | 1.25 | 600 | Playfair Display | Section headings |
| `--text-h1` | 28 (22 on a phone) | 1.25 | 600 | Playfair Display | Page titles, sub-pages included |

Three weights: 400, 500 and 600. Playfair keeps its default letter spacing.

`h1` and `h2` take `--text-h1` and `--text-h2` globally. `h3` has no role of its own: it stays in Playfair at weight 600, sized `--font-size-400`.

## Phones

Only `--text-h1` changes size on a phone, in the one `@media (max-width: 768px)` block in `index.css`. Every other role is the same size on every screen, so a page needs no font-size rules of its own in a media query.

Form fields stay at 16px on a phone: iOS zooms the page in when a field under 16px gets focus. A field sets `font-size: var(--font-size-300);` rather than a role, so it keeps its own line height and inherits the family.

## Pitfalls

| Pitfall | What to do |
|---|---|
| `font:` resets `font-variant-numeric` | Put `font-variant-numeric: tabular-nums;` after the `font:` line |
| `font:` also resets `font-style` | Put `font-style: italic;` after the `font:` line too |
| A size that does not fit the scale | Add `/* type-scale: exception: <reason> */` on the same line; the check skips it |
| Text sized in `em` inside an article | Keep it, with the exception comment: it scales with the article on purpose |
| Text inside an SVG drawing, such as rack slot numbers | Its size is in drawing units and scales with the drawing, so no role fits. Keep it, with the exception comment |

## The check

`frontend/src/styles/typography.guard.test.js` counts, per stylesheet, the declarations that set a raw `font-size`, `font-family` or `font` (anything but a `var()`), or a `font-weight` outside 400, 500 and 600. `frontend/src/styles/typography.pending.json` lists the files that still have them while pages move over. The list only shrinks: a file not on it may have none, and a file on it no more than listed. When you move a page to the roles, lower or remove its entry.

## Key Files

| Concept | File |
|---|---|
| Scale, roles, `.section-label`, the phone block | `frontend/src/index.css` |
| The check | `frontend/src/styles/typography.guard.test.js` |
| Files not moved yet | `frontend/src/styles/typography.pending.json` |
| Font files loaded | `frontend/src/index.js` |
