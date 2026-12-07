/**
 * Accessibility and usability fixes: the stiff-page radio group, the Search tab's `aria-controls`,
 * icon-button names that follow the language, toasts above the bottom bar, a password-protected
 * PDF, a failed first document that must not spin forever, and a book named after its file.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { stubNetwork, waitForBook, openPanel, SAMPLE_PDF_PATH } from './helpers.mjs';

const PASSWORD_PDF = readFileSync(new URL('./fixtures/sample-password.pdf', import.meta.url));
const PASSWORD_PDF_PATH = new URL('./fixtures/sample-password.pdf', import.meta.url).pathname;
const DEFAULT_PDF = /7uzx5yn03h\.ufs\.sh\/f\/aLxFAGHMpUDr7glzEnWNqVtFBPY42CWdxE7m9GwsRJXi6Anr/;

async function openReader(page, query = 'pdf=https://example.com/sample.pdf', size = { width: 1280, height: 800 }) {
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await stubNetwork(page);
  await page.goto(`/index.html?${query}`);
  await waitForBook(page);
}

test('the stiff-page options are a radio group and the arrows move between them', async ({ page }) => {
  test.slow();
  await openReader(page);
  await openPanel(page, 'Settings');

  const group = page.locator('#hardCoverSwitch');
  await expect(group).toHaveAttribute('role', 'radiogroup');
  await expect(group).toHaveAttribute('aria-label', 'Stiff pages');
  await expect(page.locator('#hardCoverNone')).toHaveAttribute('role', 'radio');
  await expect(page.locator('#hardCoverNone')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#hardCoverCover')).toHaveAttribute('aria-checked', 'false');

  // One tab stop; the arrow picks the next option, as the language switch does
  await page.locator('#hardCoverNone').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#hardCoverCover')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#hardCoverNone')).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#hardCoverCover')).toBeFocused();
  await expect(page.locator('#hardCoverNone')).toHaveAttribute('tabindex', '-1');
  await expect.poll(() => page.evaluate(() => window.appState.get('hardCover'))).toBe('cover');

  // A click still works
  await waitForBook(page);
  await page.locator('#hardCoverAll').click();
  await expect(page.locator('#hardCoverAll')).toHaveAttribute('aria-checked', 'true');
});

test('axe finds no ARIA problems with Settings and the search tab open; aria-controls is never dangling', async ({ page }) => {
  test.slow();
  await openReader(page);
  const scan = async () => {
    const results = await new AxeBuilder({ page })
      .withRules(['aria-valid-attr-value', 'aria-valid-attr', 'aria-required-attr', 'aria-required-children',
        'aria-required-parent', 'aria-roles'])
      .analyze();
    return results.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) }));
  };

  // Before any search, the tab does not point at a pane that is not there
  await expect(page.locator('#navTabSearch')).not.toHaveAttribute('aria-controls', /./);
  await openPanel(page, 'Settings');
  expect(await scan()).toEqual([]);
  await page.locator('#closeUnifiedPanelBtn').click();

  await page.evaluate(() => window.ZayaNavigator.open('search', { focusSearch: false }));
  await expect(page.locator('#navPaneSearch')).toHaveCount(1);
  await expect(page.locator('#navTabSearch')).toHaveAttribute('aria-controls', 'navPaneSearch');
  expect(await scan()).toEqual([]);
});

test('icon buttons are named in Arabic after the language is switched, and so is the default theme', async ({ page }) => {
  test.slow();
  await openReader(page);
  await expect(page.locator('#customNextBtn')).toHaveAttribute('aria-label', 'Next page');
  await openPanel(page, 'Settings');
  await page.locator('#languageAr').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');

  await expect(page.locator('#customNextBtn')).toHaveAttribute('aria-label', 'الصفحة التالية');
  await expect(page.locator('#customPrevBtn')).toHaveAttribute('aria-label', 'الصفحة السابقة');
  await expect(page.locator('#toggleUnifiedPanelBtn')).toHaveAttribute('aria-label', 'فتح مستند · الإعدادات');
  // Every icon button's accessible name matches its (translated) tooltip
  const stale = await page.evaluate(() => Array.from(document.querySelectorAll('[data-title-label]'))
    .filter((el) => el.getAttribute('aria-label') !== el.getAttribute('title')).map((el) => el.id || el.className));
  expect(stale).toEqual([]);
  await expect(page.locator('#openThemeSelectorBtn')).toContainText('السمة: الافتراضية');
  await expect(page.locator('#openThemeSelectorBtn')).not.toContainText('Default');
});

test('the panel button says what it opens', async ({ page }) => {
  await openReader(page);
  const btn = page.locator('#toggleUnifiedPanelBtn');
  await expect(btn).toHaveAttribute('title', 'Open a document · Settings');
  await expect(btn).toHaveAttribute('aria-label', 'Open a document · Settings');
});

for (const size of [{ width: 1280, height: 800 }, { width: 412, height: 915 }]) {
  test(`a toast ends above the bottom bar at ${size.width}px`, async ({ page }) => {
    test.slow();
    await openReader(page, undefined, size);
    await page.evaluate(() => window.Toastify({ text: 'Hello there', duration: -1, gravity: 'bottom', position: 'right' }).showToast());
    const toast = page.locator('.toastify').first();
    await expect(toast).toBeVisible();
    await page.waitForTimeout(400); // the slide-in
    const t = await toast.boundingBox();
    const bar = await page.locator('#customControlBar').boundingBox();
    expect(t.y + t.height).toBeLessThanOrEqual(bar.y);
  });
}

test('the touch targets reach 40px on a phone', async ({ page }) => {
  test.slow();
  await openReader(page, undefined, { width: 412, height: 915 });
  const input = await page.locator('.page-input-custom').first().boundingBox();
  expect(input.height).toBeGreaterThanOrEqual(40);
  await openPanel(page, 'Settings');
  const close = await page.locator('#closeUnifiedPanelBtn').boundingBox();
  expect(close.width).toBeGreaterThanOrEqual(40);
  expect(close.height).toBeGreaterThanOrEqual(40);
  const tilt = await page.locator('#tiltRange').boundingBox();
  expect(tilt.height).toBeGreaterThanOrEqual(40);
  const link = page.locator('.panel-version-link');
  await link.scrollIntoViewIfNeeded();
  expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(40);
  await expect(page.locator('.panel-version-word')).toHaveText('Changelog');
});

test.describe('a password-protected PDF', () => {
  test('from a link, the card says it is protected', async ({ page }) => {
    test.slow();
    await stubNetwork(page);
    await page.route('https://example.com/locked.pdf', (route) => route.fulfill({
      status: 200, contentType: 'application/pdf', body: PASSWORD_PDF, headers: { 'Access-Control-Allow-Origin': '*' }
    }));
    await page.goto('/index.html?pdf=https://example.com/locked.pdf');
    const card = page.locator('#docErrorState');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText('protected with a password');
    await expect(card).not.toContainText('did not respond');
    // It stays, rather than being swapped for the default document
    await page.waitForTimeout(8000);
    await expect(card).toContainText('protected with a password');
  });

  test('from disk, in Arabic', async ({ page }) => {
    test.slow();
    await openReader(page, 'pdf=https://example.com/sample.pdf&lang=ar');
    await page.setInputFiles('#pdfFile', PASSWORD_PDF_PATH);
    const card = page.locator('#docErrorState');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText('محمي بكلمة مرور');
  });

  test('an unreadable file speaks of the file, not of a link', async ({ page }) => {
    test.slow();
    await openReader(page);
    await page.evaluate(() => window.ZayaDocumentError('unreachable', 'blob:http://x/y'));
    await expect(page.locator('#docErrorState')).toContainText('The file is not a readable PDF');
    await expect(page.locator('#docErrorState')).not.toContainText('link');
    await page.evaluate(() => window.ZayaDocumentError('unreachable', 'https://example.com/a.pdf'));
    await expect(page.locator('#docErrorState')).toContainText('The link did not respond');
  });
});

test.describe('a first document that fails', () => {
  test('the default is tried once, then the error card replaces the spinner', async ({ page }) => {
    test.slow();
    let defaultRequests = 0;
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => {
      const url = route.request().url();
      if (DEFAULT_PDF.test(url)) {
        if (route.request().method() !== 'OPTIONS') defaultRequests += 1;
        return route.fulfill({ status: 404, body: 'gone', headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      if (/missing\.pdf/.test(url)) return route.fulfill({ status: 404, body: 'gone', headers: { 'Access-Control-Allow-Origin': '*' } });
      return route.fulfill({ status: 204, body: '' });
    });
    await page.goto('/index.html?pdf=https://example.com/missing.pdf');

    const card = page.locator('#docErrorState');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card.getByRole('button', { name: 'Open another document' })).toBeVisible();
    await expect(page.locator('#loadingOverlay')).toHaveCount(0);
    await expect(page.locator('#docLoadingState')).toBeHidden();
    // Give a second fallback every chance to happen
    await page.waitForTimeout(9000);
    await expect(card).toBeVisible();
    await expect(page.locator('#docLoadingState')).toBeHidden();
    const gets = defaultRequests;
    expect(gets).toBeLessThanOrEqual(2); // one GET, and at most one range follow-up
    await page.waitForTimeout(3000);
    expect(defaultRequests).toBe(gets);
  });

  test('offline, the card says so straight away and the default is not requested', async ({ page, context }) => {
    test.slow();
    await openReader(page);
    let defaultRequests = 0;
    // Offline, nothing remote answers; a stubbed route would answer even so
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (route) => {
      if (DEFAULT_PDF.test(route.request().url())) defaultRequests += 1;
      return route.abort('internetdisconnected');
    });
    await context.setOffline(true);
    await page.evaluate(() => window.ZayaDocuments.openRemoteUrl('https://example.com/other.pdf'));
    const card = page.locator('#docErrorState');
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card).toContainText('offline');
    await expect(page.locator('#loadingOverlay')).toHaveCount(0);
    expect(defaultRequests).toBe(0);
  });
});

test.describe('a book opened from a link is named after its file', () => {
  test('the header, the stored name and Recent documents use the last path segment', async ({ page }) => {
    test.slow();
    await openReader(page, 'pdf=' + encodeURIComponent('https://example.com/docs/My%20Report.pdf?x=1#p2'));
    await expect(page.locator('.app-doc-name')).toHaveText('My Report.pdf');
    expect(await page.evaluate(() => window.appState.get('currentPdfName'))).toBe('My Report.pdf');

    await openPanel(page, 'Document');
    await page.evaluate(() => window.ZayaDocuments.openRemoteUrl('https://7uzx5yn03h.ufs.sh/f/abcDEF123'));
    await expect(page.locator('.app-doc-name')).toHaveText('abcDEF123', { timeout: 20_000 });
    await expect(page.locator('#recentDocsList .recent-name').first()).toHaveText(/abcDEF123|My Report\.pdf/);
    const names = await page.locator('#recentDocsList .recent-name').allTextContents();
    expect(names.some((n) => /example\.com|ufs\.sh/.test(n))).toBe(false);
  });

  test('a link with no path falls back to the host', async ({ page }) => {
    await openReader(page);
    const name = await page.evaluate(() => window.ValidationUtils.nameFromUrl('https://example.com/'));
    expect(name).toBe('example.com');
  });
});

test('a file from disk keeps its own name', async ({ page }) => {
  await openReader(page);
  await page.setInputFiles('#pdfFile', SAMPLE_PDF_PATH);
  await expect(page.locator('.app-doc-name')).toHaveText('sample.pdf', { timeout: 20_000 });
});
