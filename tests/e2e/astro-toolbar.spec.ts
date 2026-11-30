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
