import { readFile } from 'node:fs/promises';
import { expect, test } from './coverage.ts';
import { openPageEditor } from './page-editor.ts';

const file = '.tmp/e2e-site/src/data/bound-content.json';

test('edits generated copy, link destinations, and media in the original data', async ({ page }) => {
  await page.goto('/bound-content');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  const save = dialog.getByRole('button', { name: 'Save changes' });

  const heading = page.getByRole('heading', { level: 1 });
  await heading.press('Enter');
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Updated data-backed title');
  await save.click();
  await expect(heading).toHaveText('Updated data-backed title');

  await page.getByRole('link', { name: 'Read the article' }).click();
  await expect(page).toHaveURL(/\/bound-content\/?$/);
  await dialog.getByRole('textbox', { name: 'Destination' }).fill('/mdx');
  await dialog.getByRole('textbox', { name: 'Link label' }).fill('Open the MDX article');
  await save.click();
  await expect(page.getByRole('link', { name: 'Open the MDX article' })).toHaveAttribute('href', '/mdx');

  await page.getByRole('img', { name: 'A sample image' }).click();
  await dialog.getByRole('textbox', { name: 'Image' }).fill('/assets/replace-alternate.png');
  await dialog.getByRole('textbox', { name: 'Alt text' }).fill('Alternate sample');
  await save.click();
  await expect(page.getByRole('img', { name: 'Alternate sample' })).toHaveAttribute('src', '/assets/replace-alternate.png');
  expect(JSON.parse(await readFile(file, 'utf8')).sections[0]).toEqual({
    title: 'Updated data-backed title', label: 'Open the MDX article', destination: '/mdx',
    image: '/assets/replace-alternate.png', alt: 'Alternate sample',
  });
});

test('edits original article frontmatter from an image and a breadcrumb', async ({ page }) => {
  await page.goto('/bound-article');
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  const dialog = page.getByRole('dialog', { name: 'Edit frontmatter' });
  const image = page.getByRole('img', { name: 'An article illustration' });
  await image.click();
  await expect(dialog.getByRole('textbox')).toHaveCount(2);
  await dialog.getByRole('textbox', { name: 'image', exact: true }).fill('/assets/replace-alternate.png');
  await dialog.getByRole('textbox', { name: 'imageAlt' }).fill('Updated illustration');
  await dialog.getByRole('button', { name: 'Save frontmatter' }).click();
  await expect(page.getByRole('img', { name: 'Updated illustration' })).toHaveAttribute('src', '/assets/replace-alternate.png');

  const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('listitem');
  await breadcrumb.click();
  await expect(dialog.getByRole('textbox')).toHaveCount(1);
  await dialog.getByRole('textbox', { name: 'title' }).fill('Revised article title');
  await dialog.getByRole('button', { name: 'Save frontmatter' }).click();
  await expect(breadcrumb).toHaveText('Revised article title');
  const persisted = await readFile('.tmp/e2e-site/src/data/bound-article.md', 'utf8');
  expect(persisted).toContain('Revised article title');
  expect(persisted).toContain('/assets/replace-alternate.png');
  expect(persisted).toContain('The article body stays in the same Markdown file.');

  await page.goto('/bound-article-summary');
  await page.getByRole('link', { name: 'Revised article title' }).press('Enter');
  await expect(dialog.getByRole('textbox')).toHaveCount(1);
  await expect(dialog.getByRole('textbox', { name: 'title' })).toHaveValue('Revised article title');
});

test('edits cited prose and footnote destinations in the original Markdown', async ({ page }) => {
  const file = '.tmp/e2e-site/src/data/bound-article.md';
  await page.goto('/bound-article');
  const paragraph = page.locator('p').filter({ hasText: /(?:The|This) article cites a source/ });
  const editor = page.locator('#astro-wysiwyg-toolbar');
  await paragraph.click();
  await expect(paragraph).toHaveAttribute('contenteditable', 'true');
  await paragraph.press('Home');
  await paragraph.press('Shift+ArrowRight');
  await paragraph.press('Shift+ArrowRight');
  await paragraph.press('Shift+ArrowRight');
  await page.keyboard.insertText('This');
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect.poll(() => readFile(file, 'utf8')).toContain('This article cites a source[^example] and cites it again[^EXAMPLE].');

  const citation = page.getByRole('link', { name: 'original source' });
  const footnote = citation.locator('..');
  await footnote.click();
  await expect(footnote).toHaveAttribute('contenteditable', 'true');
  await citation.click();
  await editor.getByRole('button', { name: 'Link', exact: true }).click();
  await editor.getByRole('textbox', { name: 'Link URL' }).fill('https://example.com/revised');
  await editor.getByRole('button', { name: 'Apply link' }).click();
  await expect.poll(() => readFile(file, 'utf8')).toContain('[^example]: Read the [original source](https://example.com/revised).');
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(footnote).not.toHaveAttribute('contenteditable', 'true');
  await page.reload();
  await expect(page.locator('[data-footnote-ref]')).toHaveCount(2);
  await expect(page.locator('[data-footnote-backref]')).toHaveCount(2);
  await expect(citation).toHaveAttribute('href', 'https://example.com/revised');
  await page.locator('[data-footnote-ref]').first().click();
  await expect(page).toHaveURL(/#user-content-fn-example$/);
  await page.locator('[data-footnote-backref]').first().click();
  await expect(page).toHaveURL(/#user-content-fnref-example$/);
  await expect(paragraph).not.toHaveAttribute('contenteditable', 'true');
});

test('saves nearby prose without dropping an inline image or its link', async ({ page }) => {
  for (const fixture of [
    { route: '/images', file: 'images.md', caption: 'This linked caption stays in place.', source: '[![Original replaceable example](/assets/replace-original.png "Replaceable demo image")](/images)', image: 'Original replaceable example' },
    { route: '/image-astro', file: 'image-astro.astro', caption: 'This public-image caption stays in place.', source: '<img src="/assets/replace-original.png" alt="Astro public image example" width="120" height="120" loading="lazy" />', image: 'Astro public image example' },
  ]) {
    await page.goto(fixture.route);
    const path = `.tmp/e2e-site/src/pages/${fixture.file}`;
    const before = await readFile(path, 'utf8');
    const block = page.locator('p').filter({ hasText: fixture.caption });
    await block.press('Enter');
    await expect(block).toHaveAttribute('contenteditable', 'true');
    await block.press('End');
    await page.keyboard.insertText(' New sentence.');
    await page.locator('#astro-wysiwyg-toolbar').getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => readFile(path, 'utf8')).toBe(before.replace(fixture.caption, `${fixture.caption} New sentence.`));
    expect(await readFile(path, 'utf8')).toContain(fixture.source);
    await page.reload();
    await expect(page.getByRole('img', { name: fixture.image })).toBeVisible();
    await expect(block).toContainText('New sentence.');
  }
});

test('preserves multiline data when editing another field and restores multiline drafts', async ({ page }) => {
  await page.goto('/bound-content');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  const quote = dialog.getByRole('textbox', { name: 'Quote' });
  const save = dialog.getByRole('button', { name: 'Save changes' });
  const block = page.locator('blockquote[data-astro-wysiwyg-binding]');
  await block.press('Enter');
  await expect(quote).toHaveValue('First line.\nSecond line.');
  await dialog.getByRole('textbox', { name: 'Attribution' }).fill('Updated author');
  await save.click();
  await expect(dialog).not.toBeVisible();
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
    quote: 'First line.\r\nSecond line.', attribution: 'Updated author',
  });
  await expect(page.getByText('Updated author', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  await block.press('Enter');
  await quote.fill('Revised first line.\nRevised second line.');
  await page.reload();
  await expect(quote).toHaveValue('Revised first line.\nRevised second line.');
  await save.click();
  await expect(block).toHaveText('Revised first line. Revised second line.');
  expect(JSON.parse(await readFile(file, 'utf8')).quote).toBe('Revised first line.\nRevised second line.');
});

test('edits generated embed fields without allowing a different iframe origin', async ({ page }) => {
  await page.route('https://data-embed.example.test/**', route => route.fulfill({ body: '<p>Fixture player</p>', contentType: 'text/html' }));
  await page.goto('/bound-embed');
  const before = await readFile(file, 'utf8');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  const save = dialog.getByRole('button', { name: 'Save changes' });
  const source = dialog.getByRole('textbox', { name: 'Embed URL' });
  await page.getByRole('button', { name: 'Edit iframe: Data-backed player' }).click();
  await source.fill('https://other.example.test/video');
  await save.click();
  await expect(dialog.getByRole('alert')).toHaveText('This iframe provider is not approved.');
  expect(await readFile(file, 'utf8')).toBe(before);
  await source.fill('https://data-embed.example.test/second?autoplay=0');
  await dialog.getByRole('textbox', { name: 'Accessible title' }).fill('Revised demo player');
  await save.click();
  await expect(page.locator('iframe[data-astro-wysiwyg-binding]')).toHaveAttribute('title', 'Revised demo player');
  await expect(page.locator('iframe[data-astro-wysiwyg-binding]')).toHaveAttribute('src', 'https://data-embed.example.test/second?autoplay=0');
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
    ...JSON.parse(before), embed: { src: 'https://data-embed.example.test/second?autoplay=0', title: 'Revised demo player' },
  });
});

test('updates existing Markdown and MDX iframe URLs without rewriting their markup', async ({ page }) => {
  await page.route('https://data-embed.example.test/**', route => route.fulfill({ body: '<p>Fixture player</p>', contentType: 'text/html' }));
  for (const [slug, extension, title] of [
    ['legacy-embed', 'md', 'Legacy Markdown player'], ['legacy-embed-mdx', 'mdx', 'Legacy MDX player'],
  ]) {
    const path = `.tmp/e2e-site/src/pages/${slug}.${extension}`;
    const before = await readFile(path, 'utf8');
    await page.goto(`/${slug}`);
    const frame = page.locator('figure iframe');
    const button = page.getByRole('button', { name: `Edit iframe: ${title}` });
    await button.click();
    const dialog = page.getByRole('dialog', { name: 'Edit iframe source' });
    const source = dialog.getByRole('textbox', { name: 'Embed URL' });
    const save = dialog.getByRole('button', { name: 'Save changes' });
    await expect(source).toHaveValue('https://data-embed.example.test/video?first=1&second=2');
    await source.fill('/embed-preview');
    await save.click();
    await expect(dialog.getByRole('alert')).toHaveText('This same-origin iframe URL is not approved.');
    expect(await readFile(path, 'utf8')).toBe(before);
    await source.fill('https://data-embed.example.test/video?first=3&second=4');
    await dialog.getByRole('textbox', { name: 'Accessible title' }).fill('Updated embedded player');
    await save.click();
    const after = before.replace('first=1&amp;second=2', 'first=3&amp;second=4').replace(title, 'Updated embedded player');
    await expect.poll(() => readFile(path, 'utf8')).toBe(after);
    await expect(frame).toHaveAttribute('title', 'Updated embedded player');
    await expect(frame).toHaveAttribute('src', 'https://data-embed.example.test/video?first=3&second=4');
    await expect(frame).toHaveAttribute('width', '100%');
    await expect(page.getByText('The caption stays with the original player.')).toBeVisible();
  }
});

test('edits raw Markdown and MDX image, caption, and link fields without replacing markup', async ({ page }) => {
  await page.route('https://data-embed.example.test/**', route => route.fulfill({ body: '' }));
  for (const [slug, extension] of [['legacy-embed', 'md'], ['legacy-embed-mdx', 'mdx']]) {
    const path = `.tmp/e2e-site/src/pages/${slug}.${extension}`;
    let expected = await readFile(path, 'utf8');
    const figure = page.locator('.original-image-figure');
    const dialog = page.getByRole('dialog', { name: 'Edit HTML fields' });
    const save = dialog.getByRole('button', { name: 'Save changes' });
    const field = (name: string) => dialog.getByRole('textbox', { name, exact: true });
    const load = async () => {
      await page.goto(`/${slug}`);
      await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
    };
    await load();
    await figure.getByRole('img', { name: 'Original diagram' }).click();
    await expect(field('Image source')).toHaveValue('/assets/replace-original.png');
    await field('Image source').fill('//unapproved.invalid/picture.png');
    await save.click();
    await expect(dialog.getByRole('alert')).toHaveText('Use a relative path or an approved web URL for this field.');
    expect(await readFile(path, 'utf8')).toBe(expected);
    await field('Image source').fill('/assets/replace-alternate.png');
    await field('Alternative text').fill('Updated {diagram}');
    await save.click();
    expected = expected.replace('/assets/replace-original.png', '/assets/replace-alternate.png').replace('Original diagram', 'Updated &#123;diagram&#125;');
    await expect.poll(() => readFile(path, 'utf8')).toBe(expected);
    const image = figure.getByRole('img', { name: 'Updated {diagram}' });
    await expect(image).toHaveAttribute('width', '400');
    await expect(image).toHaveAttribute('src', '/assets/replace-alternate.png');
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const imageLink = figure.getByRole('link', { name: 'Open source image' });
    await imageLink.focus();
    await page.keyboard.press('Enter');
    await expect(field('Link destination')).toHaveValue('/images');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await figure.locator('figcaption').press('Enter');
    await expect(field('Caption 1')).toHaveValue('Original prose & context.');
    await expect(field('Caption 2')).toHaveValue('Keep this sentence.');
    await field('Caption 1').fill('Updated prose <keeps> *original* spacing.');
    await save.click();
    expected = expected.replace('Original prose &amp; context.', 'Updated prose &lt;keeps&gt; &#42;original&#42; spacing.');
    await expect.poll(() => readFile(path, 'utf8')).toBe(expected);
    await expect(figure.locator('figcaption')).toContainText('Updated prose <keeps> *original* spacing.');
    await figure.getByRole('link', { name: 'Original link' }).click();
    await expect(field('Link text')).toHaveValue('Original link');
    await field('Link destination').fill('/images');
    await field('Link text').fill('Updated link');
    await save.click();
    expected = expected.replace("href='/article' rel=\"noopener\">Original link", "href='/images' rel=\"noopener\">Updated link");
    await expect.poll(() => readFile(path, 'utf8')).toBe(expected);
    await expect(figure.locator('figcaption')).toHaveText('Updated prose <keeps> *original* spacing. Updated link Keep this sentence.');
    await expect(figure.getByRole('link', { name: 'Updated link' })).toHaveAttribute('href', '/images');
  }
});

test('edits an existing video source, poster and track without hijacking playback controls', async ({ page }) => {
  const file = '.tmp/e2e-site/src/pages/legacy-embed-mdx.mdx';
  const before = await readFile(file, 'utf8');
  await page.route('https://data-embed.example.test/**', route => route.fulfill({ body: '' }));
  await page.goto('/legacy-embed');
  await expect(page.getByRole('button', { name: 'Edit video fields', exact: true })).toBeVisible();
  await page.goto('/legacy-embed-mdx');
  const video = page.locator('video[aria-label="Example playback"]');
  const trigger = page.getByRole('button', { name: 'Edit video fields: Example playback' });
  const dialog = page.getByRole('dialog', { name: 'Edit HTML fields' });
  await expect(video).not.toHaveAttribute('tabindex');
  await video.click();
  await video.press('Enter');
  await expect(dialog).toBeHidden();
  await trigger.click();
  const field = (name: string) => dialog.getByRole('textbox', { name, exact: true });
  await expect(field('Video source')).toHaveValue('/assets/astro-wysiwyg-demo.mp4');
  await field('Video source').fill('/assets/astro-wysiwyg-demo-alternate.mp4');
  await field('Poster image').fill('/assets/astro-wysiwyg-video-poster-alternate.png');
  await field('Text track 1 label').fill('English captions');
  await expect(field('Text track 1 source')).toHaveValue('/assets/astro-wysiwyg-demo.vtt');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const after = before.replace('astro-wysiwyg-demo.mp4', 'astro-wysiwyg-demo-alternate.mp4')
    .replace('astro-wysiwyg-video-poster.png', 'astro-wysiwyg-video-poster-alternate.png')
    .replace('label="English" default', 'label="English captions" default');
  await expect.poll(() => readFile(file, 'utf8')).toBe(after);
  await expect(video.locator('source')).toHaveAttribute('src', '/assets/astro-wysiwyg-demo-alternate.mp4');
  await expect(video).toHaveAttribute('controls', '');
  await expect(video).toHaveAttribute('preload', 'metadata');
  await expect(video.locator('track')).toHaveAttribute('label', 'English captions');
  await openPageEditor(page);
  await page.getByRole('checkbox', { name: 'Enable editing' }).uncheck();
  await expect(trigger).toHaveCount(0);
  await expect(video).toHaveAttribute('controls', '');
});

test('places the caret in an existing bold Markdown link and saves its destination', async ({ page }) => {
  const file = '.tmp/e2e-site/src/pages/inline-link.md';
  const before = await readFile(file, 'utf8');
  await page.goto('/inline-link');
  const link = page.getByRole('link', { name: 'document history', exact: true });
  await link.evaluate(element => {
    element.closest('p')!.addEventListener('focus', () => queueMicrotask(() => getSelection()?.removeAllRanges()), { once: true });
  });
  await link.click();
  const editor = page.locator('#astro-wysiwyg-toolbar');
  await editor.getByRole('button', { name: 'Link', exact: true }).click();
  const url = editor.getByRole('textbox', { name: 'Link URL' });
  await expect(url).toHaveValue('/article');
  await url.fill('/images');
  await editor.getByRole('button', { name: 'Apply link' }).click();
  await expect.poll(() => readFile(file, 'utf8')).toBe(before.replace('(/article)', '(/images)'));
  await expect(link).toHaveAttribute('href', '/images');
  await expect(link.locator('strong')).toHaveText('document history');
});

test('edits a Markdown reference’s label and shared destination without inlining it', async ({ page }) => {
  const file = '.tmp/e2e-site/src/pages/inline-link.md';
  const before = await readFile(file, 'utf8');
  await page.goto('/inline-link');
  await page.getByRole('link', { name: 'the shared guide', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit reference link' });
  await expect(dialog.getByRole('textbox', { name: 'Shared link destination' })).toHaveValue('/article');
  await dialog.getByRole('textbox', { name: 'Link text' }).fill('the revised guide');
  await dialog.getByRole('textbox', { name: 'Shared link destination' }).fill('/images');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => readFile(file, 'utf8')).toBe(before.replace('[the shared guide]', '[the revised guide]').replace('[guide]: /article', '[guide]: /images'));
  await expect(page.getByRole('link', { name: 'the revised guide', exact: true })).toHaveAttribute('href', '/images');
  await expect(page.getByRole('link', { name: 'open the guide', exact: true })).toHaveAttribute('href', '/images');
});

test('edits prose around a reference link and preserves its reference and inline comment', async ({ page }) => {
  const file = '.tmp/e2e-site/src/pages/inline-link.md';
  const before = await readFile(file, 'utf8');
  await page.goto('/inline-link');
  const paragraph = page.locator('main p').filter({ hasText: 'before you begin' });
  await paragraph.click({ position: { x: 2, y: 5 } });
  await expect(paragraph).toHaveAttribute('contenteditable', 'true');
  await paragraph.press('Home');
  await page.keyboard.insertText('First: ');
  await page.locator('#astro-wysiwyg-toolbar').getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => readFile(file, 'utf8')).toBe(before.replace(/^See \[/m, 'First: See ['));
  await expect(paragraph).toContainText('First: See');
  await expect(paragraph.getByRole('link', { name: 'the shared guide' })).toHaveAttribute('href', '/article');
});

test('edits MDX prose without changing or intercepting the inline component', async ({ page }) => {
  const file = '.tmp/e2e-site/src/pages/inline-component.mdx';
  const before = await readFile(file, 'utf8');
  await page.goto('/inline-component');
  const paragraph = page.locator('main p').filter({ hasText: 'before following' });
  const link = paragraph.getByRole('link', { name: 'the term' });
  await link.click();
  await expect(page).toHaveURL(/#details$/);
  await paragraph.getByRole('tooltip').click();
  const definition = page.getByRole('dialog', { name: 'Edit bound content' });
  await expect(definition.getByRole('textbox', { name: 'Definition' })).toHaveValue('Definition');
  await definition.getByRole('button', { name: 'Cancel' }).click();
  await paragraph.press('Enter');
  await expect(paragraph).toHaveAttribute('contenteditable', 'true');
  await link.press('Escape');
  await expect(paragraph).toHaveAttribute('contenteditable', 'true');
  await paragraph.press('Home');
  await page.keyboard.insertText('First: ');
  await page.locator('#astro-wysiwyg-toolbar').getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => readFile(file, 'utf8')).toBe(before.replace('See <Inline', 'First: See <Inline'));
  await expect(paragraph).toContainText('First: See');
  await expect(link).toHaveAttribute('href', '#details');
});

test('edits a wrapped image without firing its native viewer action', async ({ page }) => {
  await page.goto('/bound-content');
  const image = page.getByRole('img', { name: 'A sample image' });
  await image.evaluate(element => {
    const wrapper = document.createElement('button');
    wrapper.type = 'button';
    wrapper.setAttribute('aria-label', 'View the original image');
    const viewer = document.createElement('dialog');
    viewer.setAttribute('aria-label', 'Image viewer');
    wrapper.addEventListener('click', () => viewer.showModal());
    element.replaceWith(wrapper);
    wrapper.append(element);
    document.body.append(viewer);
  });
  const viewer = page.getByRole('dialog', { name: 'Image viewer' });
  const editor = page.getByRole('dialog', { name: 'Edit bound content' });
  await image.click();
  await expect(editor.getByRole('textbox', { name: 'Image', exact: true })).toHaveValue('/assets/replace-original.png');
  await expect(viewer).toBeHidden();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'View the original image' }).press('Enter');
  await expect(viewer).toBeVisible();
  await page.keyboard.press('Escape');
  await openPageEditor(page);
  await page.getByRole('checkbox', { name: 'Enable editing' }).uncheck();
  await image.click();
  await expect(viewer).toBeVisible();
});

test('prepares bound copy rendered after load for keyboard editing', async ({ page }) => {
  await page.goto('/bound-content');
  await expect(page.locator('html')).toHaveAttribute('data-astro-wysiwyg-enabled', '');
  const reveal = page.getByRole('button', { name: 'Show details' });
  const heading = page.locator('#bound-details').getByRole('heading');
  await reveal.click();
  await expect(heading).toHaveAttribute('tabindex', '-1');
  await heading.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  await expect(dialog.getByRole('textbox', { name: 'Title' })).toHaveValue(await heading.innerText());
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await openPageEditor(page);
  await page.getByRole('checkbox', { name: 'Enable editing' }).uncheck();
  await reveal.click();
  await expect(heading).not.toHaveAttribute('tabindex');
});

test('edits a registered trusted HTML document and preserves original structure and navigation', async ({ page }) => {
  const file = '.tmp/e2e-site/src/data/trusted-policy.html';
  const original = await readFile(file, 'utf8');
  await page.goto('/trusted-html');
  const dialog = page.getByRole('dialog', { name: 'Edit HTML fields' });
  const save = dialog.getByRole('button', { name: 'Save changes' });
  await page.getByRole('heading', { name: 'Read the guidelines' }).click();
  await dialog.getByRole('textbox', { name: 'Text', exact: true }).fill('Updated <guidelines>');
  await save.click();
  let expected = original.replace('Read the guidelines', 'Updated &lt;guidelines&gt;');
  await expect.poll(() => readFile(file, 'utf8')).toBe(expected);
  await expect(page.getByRole('heading', { name: 'Updated <guidelines>' })).toHaveAttribute('id', 'notice-heading');
  const originalLink = page.getByRole('link', { name: 'original document' });
  await originalLink.click();
  await expect(dialog.getByRole('textbox', { name: 'Link destination' })).toHaveValue('/article');
  await dialog.getByRole('textbox', { name: 'Link destination' }).fill('/images');
  await save.click();
  expected = expected.replace('/article', '/images');
  await expect.poll(() => readFile(file, 'utf8')).toBe(expected);
  await expect(originalLink).toHaveAttribute('href', '/images');
  await expect(originalLink).toHaveAttribute('rel', 'noopener');
  await openPageEditor(page);
  await page.getByRole('checkbox', { name: 'Enable editing' }).uncheck();
  await originalLink.click();
  await expect(page).toHaveURL(/\/images\/?$/);
});

test('edits a literal Astro link in place without rewriting its formatting or blocking view-mode navigation', async ({ page }) => {
  const file = '.tmp/e2e-site/src/pages/source-link.astro';
  const before = await readFile(file, 'utf8');
  await page.goto('/source-link');
  const link = page.getByRole('link', { name: 'Read the original guide' });
  const inline = page.getByRole('link', { name: 'this example' });
  await expect(inline).not.toHaveAttribute('data-astro-wysiwyg-raw-html');
  await link.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit HTML fields' });
  const destination = dialog.getByRole('textbox', { name: 'Link destination' });
  await expect(destination).toHaveValue('/article');
  await destination.fill('/images');
  await dialog.getByRole('textbox', { name: 'Link text 2' }).fill('the updated guide');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => readFile(file, 'utf8')).toBe(before.replace("href='/article'", "href='/images'").replace('the original guide', 'the updated guide'));
  const changed = page.getByRole('link', { name: 'Read the updated guide' });
  await expect(changed.locator('strong')).toHaveText('the updated guide');
  await expect(changed).toHaveAttribute('href', '/images');
  await openPageEditor(page);
  await page.getByRole('checkbox', { name: 'Enable editing' }).uncheck();
  await changed.click();
  await expect(page).toHaveURL(/\/images\/?$/);
});

test('edits a literal Astro link beside generated prose without rewriting that prose', async ({ page }) => {
  const file = '.tmp/e2e-site/src/pages/source-link.astro';
  const before = await readFile(file, 'utf8');
  await page.goto('/source-link');
  const link = page.getByRole('link', { name: 'the mixed-block link' });
  await link.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit HTML fields' });
  const destination = dialog.getByRole('textbox', { name: 'Link destination' });
  await expect(destination).toHaveValue('/docs');
  await destination.fill('/article');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => readFile(file, 'utf8')).toBe(before.replace("href='/docs'", "href='/article'"));
  await page.reload();
  await expect(link).toHaveAttribute('href', '/article');
  await expect(link).toHaveAttribute('lang', 'en');
  await expect(link.locator('..')).toContainText('Generated copy stays intact.');
  await link.click();
  await expect(page).toHaveURL(/\/article\/?$/);
});

test('rejects an invalid link without replacing the original data', async ({ page }) => {
  await page.goto('/bound-content');
  const before = await readFile(file, 'utf8');
  await page.locator('li[data-astro-wysiwyg-binding]').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit bound content' });
  await dialog.getByRole('textbox', { name: 'Destination' }).fill('//example.test/article');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Use a relative path or an approved web URL for this field.');
  expect(await readFile(file, 'utf8')).toBe(before);
});
