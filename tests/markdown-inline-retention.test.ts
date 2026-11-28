import assert from 'node:assert/strict';
import test from 'node:test';
import { retainMarkdownInline, retainedValue, RETAIN_INLINE } from '../src/markdown-inline-retention.ts';

const reference = '[Guide][help]';
const comment = '<!-- editor note -->';
const original = `See ${reference} before starting. ${comment}`;
const source = `Outside <!-- unrelated -->\n\n${original}\n\n[help]: /guide\n`;
const start = source.indexOf(original);
const anchor = `<a ${RETAIN_INLINE}="${retainedValue(reference)}" href="/guide">Guide</a>`;
const hidden = `<span ${RETAIN_INLINE}="${retainedValue(comment)}" hidden></span>`;
const retain = (html: string) => retainMarkdownInline(source, start, start + original.length, html, () => new Error('Retained content differs'));

test('restores the exact source, not the rendered anchor or hidden comment marker', () => {
  const edits = retain(`Please see ${anchor} before starting. ${hidden}`);
  assert.equal(edits.restore(edits.html), `Please see ${reference} before starting. ${comment}`);
  assert.throws(() => edits.restore('Tokens disappeared'), /Retained content differs/);
  const plain = retainMarkdownInline('No retained inline nodes', 0, 24, '<p>Text</p>', () => new Error('Unexpected'));
  assert.equal(plain.restore(plain.html), '<p>Text</p>');
});

test('preserves an inline MDX component including its nested children and props', () => {
  const raw = '<Tip label="Example">Read [Guide][help]</Tip>';
  const mdx = `See ${raw} here.`;
  const source = `${mdx}\n\n[help]: /guide\n`;
  const rendered = `Read <span ${RETAIN_INLINE}="${retainedValue(raw)}"><button>Open</button></span> here.`;
  const edits = retainMarkdownInline(source, 0, mdx.length, rendered, () => new Error('Mismatch'), true);
  assert.equal(edits.restore(edits.html), `Read ${raw} here.`);
});

test('refuses missing, altered, duplicated or reordered retention markers', () => {
  for (const html of [anchor, hidden + anchor, anchor + hidden + hidden,
    `<img ${RETAIN_INLINE}="${retainedValue(reference)}">${hidden}`,
  ]) assert.throws(() => retain(html), /Retained content differs/);
});
