import { randomUUID } from 'node:crypto';
import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Nodes } from 'mdast';
import { mdxJsxFromMarkdown } from 'mdast-util-mdx-jsx';
import { mdxJsx } from 'micromark-extension-mdx-jsx';
import { defaultTreeAdapter as tree, parseFragment, type DefaultTreeAdapterTypes as Types } from 'parse5';

export const RETAIN_INLINE = 'data-astro-wysiwyg-retain-inline';
export const inlineComment = /^<!--(?:(?!-->)[\s\S])*-->$/;
export const retainedValue = (source: string) => Buffer.from(source).toString('base64url');
export const isInlineComponentName = (name?: string | null) => !!name && /^[A-Z]/.test(name);

/** Replace rendered-only nodes with tokens, restoring only recognized original source slices. */
export function retainMarkdownInline(source: string, start: number, end: number, html: string, mismatch: () => Error, mdx = false) {
  const original = source.slice(start, end);
  const components: { start: number; end: number }[] = [];
  if (mdx && /<[A-Z]/.test(original)) {
    visitMdx(fromMarkdown(original, { extensions: [mdxJsx()], mdastExtensions: [mdxJsxFromMarkdown()] }));
  }
  const spans = [...components];
  if (original.includes('][') || original.includes('<!--')) visitMarkdown(fromMarkdown(source));
  const retained = spans.sort((a, b) => a.start - b.start).map(span => source.slice(span.start, span.end));
  if (!retained.length) return { html, restore: (value: string) => value };
  const nonce = `ASTROWYSIWYGINLINE${randomUUID().replaceAll('-', '')}IDX`;
  const edits: { start: number; end: number }[] = [];
  visitHtml(parseFragment(html, { sourceCodeLocationInfo: true }));
  if (edits.length !== retained.length) throw mismatch();
  for (let index = edits.length - 1; index >= 0; index--) {
    const edit = edits[index];
    html = html.slice(0, edit.start) + `${nonce}${index}END` + html.slice(edit.end);
  }
  return {
    html,
    restore: (value: string) => retained.reduce((updated, raw, index) => {
      const token = `${nonce}${index}END`;
      if (!updated.includes(token)) throw mismatch();
      return updated.replace(token, () => raw);
    }, value),
  };

  function visitMdx(node: Nodes): void {
    if (node.type === 'mdxJsxTextElement' && isInlineComponentName(node.name)) {
      components.push({ start: start + node.position!.start.offset!, end: start + node.position!.end.offset! });
      return;
    }
    if ('children' in node) for (const child of node.children) visitMdx(child);
  }

  function visitMarkdown(node: Nodes): void {
    if (node.type === 'html' || node.type === 'linkReference') {
      const from = node.position!.start.offset!;
      const to = node.position!.end.offset!;
      if (from >= start && to <= end && (node.type === 'linkReference' || inlineComment.test(node.value))
        && !components.some(component => component.start <= from && component.end >= to)) {
        spans.push({ start: from, end: to });
      }
    }
    if ('children' in node) for (const child of node.children) visitMarkdown(child);
  }

  function visitHtml(node: Types.Node): void {
    if (tree.isElementNode(node)) {
      const attribute = node.attrs.find(attr => attr.name === RETAIN_INLINE);
      if (attribute) {
        const loc = node.sourceCodeLocation;
        const expected = retained[edits.length];
        if (!loc?.endTag || expected === undefined || attribute.value !== retainedValue(expected)) throw mismatch();
        edits.push({ start: loc.startOffset, end: loc.endOffset });
        return;
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visitHtml(child);
  }
}
