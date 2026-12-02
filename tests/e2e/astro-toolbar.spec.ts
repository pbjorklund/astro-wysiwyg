import { readFile } from 'node:fs/promises';
import { expect, test } from './coverage.ts';

test('updates preferences and placement through the Astro dev toolbar', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('astro-wysiwyg-preferences', '{invalid');
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  await page.getByRole('button', { name: 'Page editor' }).click();
  const autosave = page.getByRole('checkbox', { name: 'Autosave changes' });
  await expect(autosave).toBeChecked();
  await page.evaluate(() => {
    (window as Window & { preferenceEvents?: unknown[] }).preferenceEvents = [];
    document.addEventListener('astro-wysiwyg:preferences', (event) => {
      (window as Window & { preferenceEvents: unknown[] }).preferenceEvents.push((event as CustomEvent).detail);
    });
    Storage.prototype.setItem = () => { throw new Error('Storage unavailable'); };
  });
  await autosave.evaluate((element) => (element as HTMLInputElement).click());
  expect(await page.evaluate(() => (window as Window & { preferenceEvents: unknown[] }).preferenceEvents)).toEqual([
    { enabled: true, autosave: false, highlights: true },
  ]);

  await page.getByRole('button', { name: 'Settings' }).click();
  const placement = page.getByRole('combobox');
  await placement.selectOption('bottom-left');
  await page.getByRole('button', { name: 'Page editor' }).click();
  await expect(page.getByRole('heading', { name: 'Page editor' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit page metadata' })).toHaveCount(0);
  // A stale toolbar action must not open unrelated frontmatter after navigation.
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('astro-wysiwyg:open-page-metadata')));
  await expect(page.getByRole('dialog', { name: 'Edit frontmatter' })).toHaveCount(0);
});

test('keeps Page editor actions inside a scrollable panel on a short, narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 410 });
  await page.goto('/bound-content');
  await page.getByRole('button', { name: 'Page editor' }).click();
  const panel = page.locator('astro-dev-toolbar-window').filter({ has: page.getByRole('heading', { name: 'Page editor' }) });
  const metrics = () => panel.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return {
      top: bounds.top, left: bounds.left, right: bounds.right, bottom: bounds.bottom,
      viewWidth: innerWidth, viewHeight: innerHeight, scrollTop: element.scrollTop,
      overflowWidth: element.scrollWidth - element.clientWidth, pageScroll: window.scrollY,
    };
  });
  const initial = await metrics();
  expect(initial.top).toBeGreaterThanOrEqual(0);
  expect(initial.left).toBeGreaterThanOrEqual(0);
  expect(initial.right).toBeLessThanOrEqual(initial.viewWidth);
  expect(initial.bottom).toBeLessThan(initial.viewHeight);
  expect(initial.overflowWidth).toBe(0);
  const create = panel.getByRole('button', { name: 'Create entry' });
  await panel.getByRole('button', { name: 'Edit frontmatter' }).focus();
  await page.keyboard.press('Tab');
  await expect(create).toBeFocused();
  const scrolled = await metrics();
  const button = await create.boundingBox();
  expect(scrolled.scrollTop).toBeGreaterThan(initial.scrollTop);
  expect(scrolled.pageScroll).toBe(initial.pageScroll);
  expect(button!.y + button!.height).toBeLessThanOrEqual(scrolled.bottom);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Create collection entry' })).toBeVisible();
});

test('shows package-owned edit controls only when editing is enabled', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('astro-wysiwyg-preferences', JSON.stringify({ enabled: false, highlights: false }));
  });
  await page.goto('/bound-content');
  const controls = page.locator('[data-astro-wysiwyg-edit-control]');
  await expect(controls).toHaveCount(3);
  await expect(page.locator('[data-astro-wysiwyg-edit-control]:visible')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show details' })).toBeVisible();
  await page.getByRole('button', { name: 'Page editor' }).click();
  const toggle = page.getByRole('checkbox', { name: 'Enable editing' });
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Edit generated heading', exact: true })).toBeVisible();
  await toggle.click();
  await expect(page.locator('[data-astro-wysiwyg-edit-control]:visible')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show details' })).toBeVisible();
  await toggle.click();
  await page.getByRole('button', { name: 'Page editor' }).click();
  const trigger = page.getByRole('button', { name: 'Edit generated heading', exact: true });
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveJSProperty('tabIndex', 0);
  expect(await trigger.evaluate(element => getComputedStyle(element, '::before').content)).toContain('Astro editor · Dev only');
  await trigger.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveCSS('outline-style', 'solid');
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByText('Edit related content', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Edit quote and attribution', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Quote' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('edits bound page metadata from the Astro toolbar with no in-page control', async ({ page }) => {
  await page.goto('/bound-content');
  await expect(page.locator('[data-astro-wysiwyg-page-metadata]')).toHaveCount(1);
  await expect(page.locator('[data-astro-wysiwyg-page-metadata]')).toBeHidden();
  await page.getByRole('button', { name: 'Page editor' }).click();
  await page.getByRole('button', { name: 'Edit page metadata' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  const title = 'Edited from the Astro toolbar';
  const field = dialog.getByRole('textbox', { name: 'Title' });
  await expect(field).toBeFocused();
  await field.fill(title);
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const source = '.tmp/e2e-site/src/data/bound-content.json';
  await expect.poll(async () => JSON.parse(await readFile(source, 'utf8')).sections[0].title).toBe(title);
  await page.reload();
  await expect(page).toHaveTitle(`${title} | Astro WYSIWYG demo`);
});
