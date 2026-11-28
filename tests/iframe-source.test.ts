import assert from 'node:assert/strict';
import test from 'node:test';
import { findExternalIframeSources } from '../src/iframe-source.ts';

const frame = `<iframe width="100%" title='A &quot;legacy&quot; player' src="https://embed.example.test/video?q=one&amp;b=two"></iframe>`;

test('finds the exact quoted source and title inside existing HTML', () => {
  const html = `<figure>${frame}<figcaption>Caption remains.</figcaption></figure>`;
  const [match] = findExternalIframeSources(html);
  assert.equal(html.slice(match.start, match.end), frame);
  assert.equal(match.src.value, 'https://embed.example.test/video?q=one&b=two');
  assert.equal(html.slice(match.src.start, match.src.end), 'https://embed.example.test/video?q=one&amp;b=two');
  assert.equal(match.title.value, 'A "legacy" player');
  assert.equal(match.title.raw, 'A &quot;legacy&quot; player');
});

test('does not locate relative, ambiguous, incomplete, or dynamic frames', () => {
  for (const source of [
    '<p>No frames</p>', `<!-- ${frame} -->`, frame.replace('</iframe>', ''),
    frame.replace('</iframe>', 'Falling back</iframe>'), frame.replace('<iframe ', '<iframe srcdoc="inline" '),
    frame.replace('<iframe ', '<iframe title="Duplicate" '), frame.replace(/title='[^']+'/u, 'title=Unquoted'),
    frame.replace(/title='[^']+'/u, ''), frame.replace(/title='[^']+'/u, 'title="{expression}"'),
    frame.replace('https://embed.example.test', ''), frame.replace('https:', 'http:'),
    frame.replace('https://', 'https://user@'), frame.replace('https://', 'https://:password@'),
    frame.replace(/src="[^"]+"/u, ''),
  ]) assert.deepEqual(findExternalIframeSources(source), [], source);
});
