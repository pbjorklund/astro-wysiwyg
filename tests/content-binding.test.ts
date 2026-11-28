import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { readContentBinding, selectContentBinding, updateContentBinding, type ContentBinding } from '../src/content-binding.ts';

const raw = '{\n  "items": [ { "title": "Before", "link": "/old", "image": "/logo.png" } ],\n  "unrelated": true\n}\n';
const binding: ContentBinding = {
  file: 'src/content.json',
  fields: [
    { label: 'Title', path: ['items', 0, 'title'], kind: 'text' },
    { label: 'Link', path: ['items', 0, 'link'], kind: 'link' },
    { label: 'Image', path: ['items', 0, 'image'], kind: 'media' },
  ],
};

async function fixture(t: TestContext, initial = raw) {
  const root = await mkdtemp(path.join(tmpdir(), 'wysiwyg-content-binding-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'src');
  const file = path.join(root, binding.file);
  await mkdir(source);
  await writeFile(file, initial);
  return { root, source, file };
}

test('round trips registered JSON fields without reformatting nearby data', async (t) => {
  const { root, source, file } = await fixture(t);
  assert.equal(selectContentBinding({ main: binding }, 'content:main'), binding);
  assert.throws(() => selectContentBinding({ main: binding }, 'content:constructor'), { status: 404 });
  const fields = await readContentBinding(root, source, binding);
  assert.deepEqual(fields.map(({ name, value, original }) => [name, value, original]), [
    ['Title', 'Before', '"Before"'], ['Link', '/old', '"/old"'], ['Image', '/logo.png', '"/logo.png"'],
  ]);
  await updateContentBinding(root, source, binding, {
    Title: { value: 'Quoted "title"', original: '"Before"' },
    Link: { value: 'mailto:contact@example.test', original: '"/old"' },
    Image: { value: 'https://example.test/image.png', original: '"/logo.png"' },
  });
  assert.equal(await readFile(file, 'utf8'), raw
    .replace('"Before"', JSON.stringify('Quoted "title"'))
    .replace('/old', 'mailto:contact@example.test')
    .replace('/logo.png', 'https://example.test/image.png'));
});

test('rejects stale writes, undeclared fields, and invalid URLs without writing', async (t) => {
  const { root, source, file } = await fixture(t);
  const update = (field: string, value: string | boolean, original: string) => (
    updateContentBinding(root, source, binding, { [field]: { value, original } })
  );
  await assert.rejects(update('Other', 'text', '"Before"'), { status: 400 });
  await assert.rejects(update('Title', 'text', '"Stale"'), { status: 409 });
  await assert.rejects(update('Title', true, '"Before"'), { status: 400 });
  for (const value of ['', 'bad path', '//example.test/link', 'https://[', 'https://name@example.test/', 'https://:password@example.test/']) {
    await assert.rejects(update('Link', value, '"/old"'), { status: 400 });
  }
  await assert.rejects(update('Image', 'mailto:contact@example.test', '"/logo.png"'), { status: 400 });
  await assert.rejects(update('Link', 'file:///example', '"/old"'), { status: 400 });
  assert.equal(await readFile(file, 'utf8'), raw);
});

test('validates the entire proposed JSON document before atomically writing bound fields', async (t) => {
  const { root, source, file } = await fixture(t);
  const validated = { ...binding, validate: (document: unknown) => {
    const data = document as { items: [{ title: string; link: string }] };
    if (data.items[0].title === 'After' && data.items[0].link !== '/after') return 'Update the destination together with the title.';
  } };
  const original = await readFile(file, 'utf8');
  const changes = { Title: { value: 'After', original: '"Before"' } };
  await assert.rejects(updateContentBinding(root, source, validated, changes), /Update the destination together/);
  assert.equal(await readFile(file, 'utf8'), original);
  await updateContentBinding(root, source, validated, { ...changes, Link: { value: '/after', original: '"/old"' } });
  assert.equal(await readFile(file, 'utf8'), original.replace('"Before"', '"After"').replace('"/old"', '"/after"'));
});

test('accepts only a composable root-relative directory in route-path bindings', async (t) => {
  const { root, source, file } = await fixture(t);
  const routes: ContentBinding = { file: binding.file, fields: [{ label: 'Route', path: ['items', 0, 'link'], kind: 'route-path' }] };
  const update = (value: string) => updateContentBinding(root, source, routes, { Route: { value, original: '"/old"' } });
  for (const value of ['https://example.test/route/', '//example.test/', 'relative/', '/missing-slash', '/with/?query=1', '/with/#hash', '/../route/', '/good/\n']) {
    await assert.rejects(update(value), /Use a root-relative route/);
  }
  assert.equal(await readFile(file, 'utf8'), raw);
  await update('/proposed-policy/');
  assert.equal(await readFile(file, 'utf8'), raw.replace('/old', '/proposed-policy/'));
});

test('allows only approved external iframe URLs and accessible titles in bound data', async (t) => {
  const { root, source, file } = await fixture(t);
  const embedded: ContentBinding = { file: binding.file, fields: [
    { label: 'Source', path: ['items', 0, 'link'], kind: 'iframe-url' },
    { label: 'Title', path: ['items', 0, 'title'], kind: 'iframe-title' },
  ] };
  const origins = ['self', 'https://embed.example.test'];
  const update = (url: string, allowed?: string[]) => updateContentBinding(root, source, embedded, {
    Source: { value: url, original: '"/old"' },
  }, allowed);
  await assert.rejects(update('https://embed.example.test/new'), /provider is not approved/);
  await assert.rejects(update('/local', origins), /same-origin iframe URL is not approved/);
  await assert.rejects(update('https://embed.example.test.invalid/new', origins), /provider is not approved/);
  await assert.rejects(updateContentBinding(root, source, embedded, { Title: { value: ' ', original: '"Before"' } }, origins), /accessible title/);
  assert.equal(await readFile(file, 'utf8'), raw);
  await updateContentBinding(root, source, embedded, {
    Source: { value: ' https://embed.example.test/new ', original: '"/old"' },
    Title: { value: ' New title ', original: '"Before"' },
  }, origins);
  assert.equal(await readFile(file, 'utf8'), raw.replace('/old', 'https://embed.example.test/new').replace('Before', 'New title'));
});

test('refuses ambiguous bindings and confines them to JSON in src', async (t) => {
  const { root, source, file } = await fixture(t);
  const alias = path.join(root, 'outside.json');
  await writeFile(alias, raw);
  await symlink(alias, path.join(source, 'alias.json'));
  for (const name of [alias, 'outside.json', 'src/not-json.md', 'src/alias.json']) {
    await assert.rejects(readContentBinding(root, source, { ...binding, file: name }), { status: 403 });
  }
  for (const segments of [['items', 1, 'title'], ['items', 'title'], ['unrelated'], ['missing']]) {
    await assert.rejects(readContentBinding(root, source, {
      ...binding, fields: [{ label: 'Test', path: segments, kind: 'text' }],
    }), { status: 400 });
  }
  const [title, link] = binding.fields;
  for (const fields of [[title, { ...title, label: 'Duplicate value' }], [title, { ...link, label: 'Title' }]]) {
    await assert.rejects(readContentBinding(root, source, { ...binding, fields }), { status: 400 });
  }
  for (const invalid of ['', '{ broken', raw.replace('"title":', '"title": "duplicate", "title":')]) {
    await writeFile(file, invalid);
    await assert.rejects(readContentBinding(root, source, binding), { status: 400 });
  }
});
