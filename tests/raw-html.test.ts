import assert from 'node:assert/strict';
import test from 'node:test';
import { annotateHtmlSource, findAstroLiteralLink, findRawElements } from '../src/raw-html.ts';
import { decodeMarker } from '../src/marker.ts';

test('locates Astro link fields without interpreting expressions, nested blocks or decorative content', () => {
  const source = `<a href='/original' aria-label="Original">Visit <strong><em>this guide</em></strong><span aria-hidden="true">→</span><svg><text>Decorative</text></svg></a>`;
  const link = findAstroLiteralLink(source);
  assert.deepEqual(link?.fields.map(({ name, value }) => [name, value]), [
    ['Link destination', '/original'], ['Accessible label', 'Original'], ['Link text 1', 'Visit'], ['Link text 2', 'this guide'],
  ]);
  for (const bad of [
    '<a href={dest}>Dynamic</a>', '<a href="/page">{label}</a>', '<a>Missing href</a>',
    '<div><a href="/page">Nested range</a></div>', '<a href=/bare>No quotes</a>',
    '<a aria-label="No href">Labelled span</a>', '<a href="/page">Valid</a> extra bytes',
  ]) assert.equal(findAstroLiteralLink(bad), undefined);
});

test('locates image, mixed caption, and descendant links without rewriting markup', () => {
  const src = `<figure><a href='/full' aria-label='Open full image'><img src="/small" alt="A &amp; B" style="width: 100%" /></a><figcaption>  A caption <a href='/guide'>Read more</a> Final sentence. </figcaption></figure>`;
  const found = findRawElements(src);
  assert.deepEqual(found.map(el => [el.tag, el.fields.map(({ name, value }) => [name, value])]), [
    ['a', [['Link destination', '/full'], ['Accessible label', 'Open full image']]],
    ['img', [['Image source', '/small'], ['Alternative text', 'A & B']]],
    ['figcaption', [['Caption 1', 'A caption'], ['Caption 2', 'Final sentence.']]],
    ['a', [['Link destination', '/guide'], ['Link text', 'Read more']]],
  ]);
  for (const element of found) for (const field of element.fields) {
    assert.equal(src.slice(field.start, field.end), field.original);
    assert.ok(field.start > element.start && field.end < element.end);
  }
});

test('reads native video URLs, poster, and caption tracks without changing controls', () => {
  const [video] = findRawElements(`<video controls src='/direct.mp4' poster="/poster.png" aria-label="Demo">
    <source src="/first.mp4" type="video/mp4" /><source src="/other.webm" type="video/webm" />
    <track src="/en.vtt" label="English" default /><track src="/sv.vtt" label="Svenska" />
  </video>`);
  assert.deepEqual(video.fields.map(field => [field.name, field.value]), [
    ['Video source', '/direct.mp4'], ['Poster image', '/poster.png'], ['Accessible label', 'Demo'],
    ['Video source 1', '/first.mp4'], ['Video source 2', '/other.webm'],
    ['Text track 1 source', '/en.vtt'], ['Text track 1 label', 'English'],
    ['Text track 2 source', '/sv.vtt'], ['Text track 2 label', 'Svenska'],
  ]);
  const [single] = findRawElements('<video controls><source src="/single.mp4"></video>');
  assert.equal(single.fields[0].name, 'Video source');
  assert.deepEqual(findRawElements('<video><source src={video}></video>'), []);
});

test('adds exact source markers to the text of an explicitly annotated HTML document', () => {
  const html = '<section><h2 id="topic">Guidelines</h2><p>Fill in {name} <strong>carefully</strong>.</p><a href="/file?label={word}">File</a></section>';
  const annotated = annotateHtmlSource(html, 'src/legal/example.html');
  assert.match(annotated, /<h2 data-astro-wysiwyg="[^"]+" data-astro-wysiwyg-raw-html id="topic">Guidelines<\/h2>/);
  const markers = [...annotated.matchAll(/data-astro-wysiwyg="([^"]+)"/g)].map(m => decodeMarker(m[1]));
  assert.deepEqual(markers.map(m => m.tag), ['h2', 'p', 'strong', 'a']);
  for (const marker of markers) {
    assert.equal(marker.format, 'html');
    assert.equal(marker.file, 'src/legal/example.html');
    assert.equal(marker.original, html.slice(marker.start, marker.end));
  }
  assert.deepEqual(findRawElements(html, true).map(({fields}) => fields[0].value), ['Guidelines', 'Fill in {name}', 'carefully', '/file?label={word}']);
  assert.equal(annotateHtmlSource('<div></div>', 'src/empty.html'), '<div></div>');
});

test('leaves ambiguous, inert, unquoted, or dynamic HTML alone', () => {
  for (const invalid of [
    'No markup', '<!-- <img src="/example.png"> -->', '<template><img src="/example.png"></template>',
    '<svg><a href="/icon">vector link</a></svg>', '<img src="/one" src="/two">',
    '<img src={img}>', '<img src="{img}">', '<img src=/example.png>', '<img width="100">',
    '<a href="/link">Unclosed', '<a></a>', '<figcaption> </figcaption>', '<figcaption>{dynamic}</figcaption>',
  ]) assert.deepEqual(findRawElements(invalid), [], invalid);
  const [image] = findRawElements('<img src="/example.png" alt="">');
  assert.equal(image.fields[1].value, '');
});
