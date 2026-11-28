import { fromMarkdown } from 'mdast-util-from-markdown';
import type { RootContent, PhrasingContent, Definition, LinkReference } from 'mdast';

export function referenceFields(source: string, start: number, end: number) {
  const definitions: Definition[] = [];
  let reference: LinkReference | undefined;
  function visit(node: RootContent | PhrasingContent): void {
    if (node.type === 'definition') definitions.push(node);
    if (node.type === 'linkReference' && node.position?.start.offset === start && node.position?.end.offset === end) reference = node;
    if ('children' in node) for (const child of node.children) visit(child);
  }
  for (const node of fromMarkdown(source).children) visit(node);
  if (!reference || reference.referenceType !== 'full') return;
  // The parser produces a linkReference only when a matching definition exists.
  const definition = definitions.find(item => item.identifier === reference!.identifier)!;
  const at = definition.position!.start.offset!;
  const rawDefinition = source.slice(at, definition.position!.end.offset);
  const destination = /^(\[(?:\\.|[^\]\\\r\n])+\]:[ \t]*)(<[^<>\r\n]*>|[^\s<>]+)/.exec(rawDefinition);
  if (!destination) return;
  const link = source.slice(start, end);
  const label = /^\[([^\r\n]*)\]\[(?:\\.|[^\]\\\r\n])+\]$/.exec(link);
  if (!label || !reference.children.every(child => child.type === 'text')) return;
  return {
    label: { value: reference.children.map(child => child.value).join(''), original: label[1], start: start + 1, end: start + 1 + label[1].length },
    destination: { value: definition.url, original: destination[2], start: at + destination[1].length, end: at + destination[0].length },
  };
}