/**
 * The hint under a form field (`.help-text`) is styled by the shared
 * stylesheet, not by a page's own.
 *
 * Page stylesheets load with their lazy page and stay in the document after
 * it. A shared class styled only there shows as plain body text on every
 * other page (the bottle edit form, the rack forms) until that page has been
 * visited, and in the page's style after. Pinned as a rule about the
 * stylesheets, since a jsdom render applies no CSS.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, not URL.pathname: on Windows the latter yields "/C:/...".
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function cssFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return cssFiles(p);
    return e.name.endsWith('.css') ? [p] : [];
  });
}

// A rule whose selector list holds `.help-text` on its own, unscoped.
const unscoped = /(?:^|[},])\s*\.help-text\s*[,{]/m;

describe('.help-text', () => {
  it('is styled in the shared stylesheet, as muted meta text', () => {
    const css = read(join(SRC, 'styles', 'common.css'));
    const rule = css.match(/(?:^|\})\s*\.help-text\s*\{([^{}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule[1]).toMatch(/font:\s*var\(--text-meta\)/);
    expect(rule[1]).toMatch(/color:\s*var\(--color-text-muted\)/);
  });

  it('is not restyled unscoped by any page or component stylesheet', () => {
    const offenders = cssFiles(SRC)
      .filter((f) => !f.endsWith(join('styles', 'common.css')))
      .filter((f) => unscoped.test(read(f)));
    expect(offenders).toEqual([]);
  });
});
