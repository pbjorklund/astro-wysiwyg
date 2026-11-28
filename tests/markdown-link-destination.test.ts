import assert from 'node:assert/strict';
import test from 'node:test';
import { preserveMarkdownLinkDestinations } from '../src/markdown-link-destination.ts';

test('preserves the original paragraph, line endings, titles, and repeated URLs', () => {
  const original = '![Diagram](/asset.png)\r\n*Original caption*.\r\nRead [**more**](/help) or [details](  </help>\t"Original title").';
  const proposed = '![Diagram](/asset.png) _Original caption_. Read [**more**](/help) or [details](/documentation "Original title").';
  assert.equal(preserveMarkdownLinkDestinations(original, proposed), original.replace('</help>', '/documentation'));
  assert.equal(preserveMarkdownLinkDestinations('[](/empty)', '[](</with a space>)'), '[](</with a space>)');
  assert.equal(preserveMarkdownLinkDestinations('[Old](/trip(a))', '[Old](/trip\\(b\\))'), '[Old](/trip\\(b\\))');
});

test('defers to serialization when content changed or a URL cannot safely be located', () => {
  for (const [before, after] of [
    ['No link', '[Link](/target)'],
    ['[Link](/target)', 'No link'],
    ['[Link](/target)', '[Changed text](/another)'],
    ['[Link](/target)', '[Link](/target)'],
    ['[Link](/nested(a(b)))', '[Link](/another)'],
    ['[Link](/another)', '[Link](/nested(a(b)))'],
  ]) assert.equal(preserveMarkdownLinkDestinations(before, after), undefined);
});
