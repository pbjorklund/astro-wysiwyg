import type { Page } from '@playwright/test';

export async function openPageEditor(page: Page): Promise<void> {
  // Astro renders the app button before initializing its canvas during idle time.
  await page.locator('astro-dev-toolbar-app-canvas[data-app-id="astro-wysiwyg"]')
    .getByText('Page editor', { exact: true }).waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Page editor' }).click();
}
