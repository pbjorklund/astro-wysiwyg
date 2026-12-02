import { readFile } from 'node:fs/promises';
import { expect, test } from './coverage.ts';
import { openPageEditor } from './page-editor.ts';

const astroFile = '.tmp/e2e-site/src/pages/index.astro';
const canonicalAstroFile = 'demo/src/pages/index.astro';
const markdownFile = '.tmp/e2e-site/src/pages/article.md';

test('edits, selects, formats, links, and saves rich text', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('astro-wysiwyg-preferences', JSON.stringify({
      enabled: true, autosave: false, highlights: true,
    }));
  });
  await page.goto('/');
  const paragraph = page.locator('p.lead');
  await paragraph.click();
  await expect(paragraph).toHaveAttribute('contenteditable', 'true');
  await paragraph.press('Control+a');
  await paragraph.pressSequentially('Cross browser edit');
  await paragraph.evaluate((element) => {
    const text = element.firstChild;
    if (!text) throw new Error('Missing paragraph text.');
    const range = document.createRange();
    range.setStart(text, 6);
    range.setEnd(text, 13);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });

  const toolbar = page.locator('#astro-wysiwyg-toolbar').getByRole('toolbar', { name: 'Edit text' });
  await toolbar.getByRole('button', { name: 'Link' }).click();
  await toolbar.getByRole('textbox', { name: 'Link URL' }).fill('/docs');
  await toolbar.getByRole('button', { name: 'Apply link' }).click();
  await expect(paragraph.getByRole('link', { name: 'browser' })).toHaveAttribute('href', '/docs');

  await paragraph.press('Control+a');
  await paragraph.press('Control+b');
  await expect(paragraph.locator('b, strong')).toContainText('Cross browser edit');
  await toolbar.getByRole('button', { name: 'Save' }).click();
  await expect.poll(async () => readFile(astroFile, 'utf8')).toContain(
    '<p class="lead"><b>Cross <a href="/docs">browser</a> edit</b></p>',
  );
  await expect.poll(async () => readFile(canonicalAstroFile, 'utf8')).not.toContain('Cross browser edit');
});

test('follows links inside read-only Astro text with editing enabled', async ({ page }) => {
  await page.goto('/');
  const link = page.getByRole('link', { name: 'Open the links example' });
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  await link.click();
  await expect(page).toHaveURL(/\/links\/?$/);
});

test('opens bound links with the browser modifier without leaving edit mode', async ({ page }) => {
  await page.goto('/bound-content');
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  const link = page.getByRole('link', { name: 'Read the article' });
  const popup = page.context().waitForEvent('page');
  await link.click({ modifiers: ['ControlOrMeta'] });
  const article = await popup;
  await expect(article).toHaveURL(/\/article\/?$/);
  await article.close();
  await expect(page).toHaveURL(/\/bound-content\/?$/);
  await link.click();
  await expect(page.getByRole('dialog', { name: 'Edit bound content' })).toBeVisible();
});

test('follows a link from an active text editor without losing the draft', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('astro-wysiwyg-preferences', JSON.stringify({ enabled: true, autosave: false }));
  });
  await page.goto('/source-link');
  const paragraph = page.getByText('Inline links such as', { exact: false });
  await paragraph.click();
  await expect(paragraph).toHaveAttribute('contenteditable', 'true');
  await paragraph.press('End');
  await paragraph.pressSequentially(' Unsaved draft');
  const link = paragraph.getByRole('link', { name: 'this example' });
  const popup = page.context().waitForEvent('page');
  await link.click({ modifiers: ['ControlOrMeta'] });
  const article = await popup;
  await expect(article).toHaveURL(/\/article\/?$/);
  expect(await article.evaluate(() => window.opener)).toBeNull();
  await article.close();
  await link.evaluate(element => element.setAttribute('download', 'guide.html'));
  const download = page.waitForEvent('download');
  await link.click({ modifiers: ['ControlOrMeta'] });
  expect((await download).suggestedFilename()).toBe('guide.html');
  await link.evaluate(element => element.setAttribute('href', 'data:text/plain,not-a-web-link'));
  expect(await link.evaluate(element => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
    let intercepted = false;
    element.addEventListener('click', () => {
      intercepted = event.defaultPrevented;
      event.preventDefault();
    }, { once: true });
    element.dispatchEvent(event);
    return intercepted;
  })).toBe(false);
  await expect(paragraph).toContainText('Unsaved draft');
  await expect(paragraph).toHaveAttribute('contenteditable', 'true');
});

test('leaves opt-out navigation controls working while editing is enabled', async ({ page }) => {
  await page.goto('/interactive');
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  const control = page.getByText('Open navigation disclosure', { exact: true });
  const disclosure = page.getByText('This control keeps its normal behavior while editing is enabled.', { exact: true });
  await control.click();
  await expect(disclosure).toBeVisible();
  await control.press('Enter');
  await expect(disclosure).not.toBeVisible();
  await expect(control).not.toHaveAttribute('contenteditable', 'true');
  await expect(control).not.toHaveAttribute('data-wysiwyg-added-tabindex', '');
});

test('operates a form input without editing its bound label', async ({ page }) => {
  await page.goto('/bound-content');
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  const checkbox = page.getByRole('checkbox');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await expect(dialog).not.toBeVisible();

  await checkbox.locator('..').getByText('Generated page title', { exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue('Generated page title');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('textbox', { name: 'Bound placeholder' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue('Generated page title');
});

test('grows bound copy as it wraps without changing URL fields', async ({ page, baseURL }) => {
  // Keep Vite's automatic reload from racing the explicit post-save navigation.
  await page.routeWebSocket(url => url.host === new URL(baseURL!).host, () => {});
  await page.goto('/bound-content');
  await page.getByRole('link', { name: 'Read the article' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  const label = dialog.getByRole('textbox', { name: 'Link label' });
  const destination = dialog.getByRole('textbox', { name: 'Destination' });
  await expect(label).toHaveJSProperty('tagName', 'TEXTAREA');
  await expect(destination).toHaveJSProperty('tagName', 'INPUT');
  const labelHeight = () => label.evaluate(element => element.getBoundingClientRect().height);
  const initialHeight = await labelHeight();
  const copy = 'Longer generated copy wraps without inserting a line break. '.repeat(12).trim();
  await label.fill(copy);
  await expect.poll(labelHeight).toBeGreaterThan(initialHeight);
  await label.fill('Short label');
  await expect.poll(labelHeight).toBe(initialHeight);
  await label.fill(copy);
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => JSON.parse(await readFile('.tmp/e2e-site/src/data/bound-content.json', 'utf8')).sections[0].label).toBe(copy);
  await expect(dialog).toBeHidden();
  await page.goto('/bound-content');
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  await page.getByRole('link', { name: copy }).press('Enter');
  await expect(label).toHaveValue(copy);
  await expect.poll(labelHeight).toBeGreaterThan(initialHeight);
});

test('uses one roving stop for editable block focus', async ({ page }) => {
  await page.goto('/focus-order');
  const paragraphs = page.locator('main > p');
  await expect(page.locator('main > p[data-wysiwyg-added-tabindex][tabindex="0"]')).toHaveCount(1);
  await paragraphs.first().focus();
  await paragraphs.first().press('Alt+ArrowDown');
  await expect(paragraphs.nth(1)).toBeFocused();
  await expect(paragraphs.first()).toHaveAttribute('tabindex', '-1');
  await expect(paragraphs.nth(1)).toHaveAttribute('tabindex', '0');
});

test('opens, edits, and saves the frontmatter dialog', async ({ page }) => {
  await page.goto('/article');
  await openPageEditor(page);
  await page.getByRole('button', { name: 'Edit frontmatter' }).click();
  const dialog = page.locator('#astro-wysiwyg-toolbar').getByRole('dialog', { name: 'Edit frontmatter' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'title' }).fill('Cross-browser frontmatter');
  await dialog.getByRole('button', { name: 'Save frontmatter' }).click();
  await expect.poll(async () => readFile(markdownFile, 'utf8')).toContain('title: Cross-browser frontmatter');
  await expect(page).toHaveTitle(/Cross-browser frontmatter/);
});

for (const fixture of [
  {
    format: 'Markdown',
    route: '/article',
    file: markdownFile,
    original: 'Edit this Markdown paragraph and keep existing emphasis.',
  },
  {
    format: 'MDX',
    route: '/mdx',
    file: '.tmp/e2e-site/src/pages/mdx.mdx',
    original: 'Edit this MDX paragraph and save it to the source file.',
  },
]) {
  test(`autosaves ${fixture.format} prose and renders it after reload`, async ({ page }) => {
    await page.goto(fixture.route);
    const updated = `Updated ${fixture.format} prose.`;
    const paragraph = page.getByText(fixture.original, { exact: true });
    await paragraph.click();
    await expect(paragraph).toHaveAttribute('contenteditable', 'true');
    await paragraph.fill(updated);
    await expect.poll(async () => readFile(fixture.file, 'utf8')).toContain(`\n${updated}\n`);

    await page.reload();
    await expect(page.getByText(updated, { exact: true })).toBeVisible();
    if (fixture.format === 'MDX') {
      await expect(page.getByRole('complementary', { name: 'Component boundary' })).toBeVisible();
    }
  });
}

test('persists disabling and re-enabling editing through the Page editor', async ({ page }) => {
  await page.goto('/article');
  const pageEditor = page.getByRole('button', { name: 'Page editor' });
  const enableEditing = page.getByRole('checkbox', { name: 'Enable editing' });
  const heading = page.getByRole('heading', { name: 'Editable Markdown' });
  await openPageEditor(page);
  await expect(enableEditing).toBeChecked();
  await enableEditing.click();
  await expect(enableEditing).not.toBeChecked();

  await page.reload();
  await openPageEditor(page);
  await expect(enableEditing).not.toBeChecked();
  await pageEditor.click();
  await heading.click();
  await expect(heading).not.toHaveAttribute('contenteditable', 'true');

  await pageEditor.click();
  await enableEditing.click();
  await pageEditor.click();
  await heading.click();
  await expect(heading).toHaveAttribute('contenteditable', 'true');
});
