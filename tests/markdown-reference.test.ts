import assert from 'node:assert/strict';
import test from 'node:test';
import { referenceFields } from '../src/markdown-reference.ts';

function fields(link: string, tail: string) {
  const source = `See ${link}.\n\n${tail}\n`;
  return referenceFields(source, 4, 4 + link.length);
}

test('locates a full reference label and the first active definition', () => {
  const result = fields('[Guide &amp; notes][HELP]', '[help]: </first> "Title"\n[help]: /later');
  assert.equal(result?.label.value, 'Guide & notes');
  assert.equal(result?.label.original, 'Guide &amp; notes');
  assert.equal(result?.destination.value, '/first');
  assert.equal(result?.destination.original, '</first>');
});

test('leaves unresolved and unsupported reference syntax alone', () => {
  assert.equal(fields('[guide][]', '[guide]: /old'), undefined);
  assert.equal(fields('[Guide][help]', '[other]: /old'), undefined);
  assert.equal(fields('[**Guide**][help]', '[help]: /old'), undefined);
  assert.equal(fields('[Guide][help]', '[help]:\n  /old'), undefined);
});
