import { defaultTreeAdapter as tree, parseFragment, type DefaultTreeAdapterTypes as Types } from 'parse5';
import { createMarker, encodeMarker } from './marker.ts';

export const RAW_HTML_CONTEXT = 'raw-html:';
export const RAW_HTML_MARKER = 'data-astro-wysiwyg-raw-html';

export interface RawField {
  name: string;
  kind: 'text' | 'link' | 'media';
  value: string;
  original: string;
  textNode?: true;
  start: number;
  end: number;
}

const DOCUMENT_TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'strong', 'em', 'th', 'td', 'dt', 'dd']);
const LINK_TEXT_TAGS = new Set(['b', 'code', 'em', 'i', 'small', 'span', 'strong']);

export interface RawElement {
  tag: string;
  start: number;
  end: number;
  fields: RawField[];
}

/** Inspect only editable values with exact offsets; never serialize the parsed HTML tree. */
export function findRawElements(html: string, includeTextBlocks = false, includeFormattedLinks = false): RawElement[] {
  if (!includeTextBlocks && !/<(?:img|a|figcaption|video)\b/i.test(html)) return [];
  let ambiguous = false;
  const fragment = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError: ({ code }) => { if (code === 'duplicate-attribute') ambiguous = true; },
  });
  if (ambiguous) return [];
  const result: RawElement[] = [];
  visit(fragment);
  return result;

  function visit(node: Types.Node): void {
    if (tree.isElementNode(node) && node.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      const pos = node.sourceCodeLocation;
      const tag = node.tagName;
      const fields: RawField[] = [];
      if (pos && tag === 'img') {
        addAttribute(node, fields, 'src', 'Image source', 'media');
        addAttribute(node, fields, 'alt', 'Alternative text', 'text');
        if (fields.length) result.push({ tag, start: pos.startOffset, end: pos.endOffset, fields });
      } else if (pos?.endTag && tag === 'video') {
        addAttribute(node, fields, 'src', 'Video source', 'media');
        addAttribute(node, fields, 'poster', 'Poster image', 'media');
        addAttribute(node, fields, 'aria-label', 'Accessible label', 'text');
        const media = node.childNodes.filter(tree.isElementNode);
        const sources = media.filter(child => child.tagName === 'source');
        for (const [index, source] of sources.entries()) {
          addAttribute(source, fields, 'src', sources.length === 1 && !node.attrs.some(a => a.name === 'src')
            ? 'Video source' : `Video source ${index + 1}`, 'media');
        }
        for (const [index, track] of media.filter(child => child.tagName === 'track').entries()) {
          addAttribute(track, fields, 'src', `Text track ${index + 1} source`, 'media');
          addAttribute(track, fields, 'label', `Text track ${index + 1} label`, 'text');
        }
        if (fields.length) result.push({ tag, start: pos.startOffset, end: pos.endOffset, fields });
      } else if (pos?.endTag && (tag === 'a' || tag === 'figcaption' || (includeTextBlocks && DOCUMENT_TEXT_TAGS.has(tag)))) {
        if (tag === 'a') {
          addAttribute(node, fields, 'href', 'Link destination', 'link');
          addAttribute(node, fields, 'aria-label', 'Accessible label', 'text');
        }
        const label = tag === 'a' ? 'Link text' : tag === 'figcaption' ? 'Caption' : 'Text';
        const children = tag === 'a' && includeFormattedLinks ? linkTextNodes(node) : node.childNodes;
        const text = children.flatMap(child => {
          const location = child.sourceCodeLocation;
          if (!tree.isTextNode(child) || !location || !child.value.trim()) return [];
          const raw = html.slice(location.startOffset, location.endOffset);
          if (!includeTextBlocks && /[{}]/.test(raw)) return [];
          const leading = raw.length - raw.trimStart().length;
          const original = raw.trim();
          return [{ value: child.value.trim(), original, start: location.startOffset + leading, end: location.startOffset + leading + original.length }];
        });
        for (const [index, part] of text.entries()) {
          fields.push({ name: text.length === 1 ? label : `${label} ${index + 1}`, kind: 'text', textNode: true, ...part });
        }
        if (fields.length) result.push({ tag, start: pos.startOffset, end: pos.endOffset, fields });
      }
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child);
  }

  function addAttribute(node: Types.Element, fields: RawField[], attr: string, name: string, kind: RawField['kind']): void {
    const value = node.attrs.find(value => value.name === attr)?.value;
    const pos = node.sourceCodeLocation?.attrs?.[attr];
    if (value === undefined || !pos) return;
    const raw = html.slice(pos.startOffset, pos.endOffset);
    const match = /^[\w-]+\s*=\s*(["'])([\s\S]*)\1$/i.exec(raw);
    if (!match || (!includeTextBlocks && /[{}]/.test(match[2]))) return;
    const start = pos.endOffset - match[2].length - 1;
    fields.push({ name, kind, value, original: match[2], start, end: pos.endOffset - 1 });
  }
}

/** Astro expressions and component syntax must not be interpreted as literal HTML fields. */
export function findAstroLiteralLink(source: string): RawElement | undefined {
  if (!/^<a\s/i.test(source) || /[{}]/.test(source)) return undefined;
  return findRawElements(source, false, true).find(element => element.tag === 'a' && element.start === 0
    && element.end === source.length && element.fields.some(field => field.kind === 'link'));
}

function linkTextNodes(element: Types.Element): Types.ChildNode[] {
  return element.childNodes.flatMap(child => {
    if (!tree.isElementNode(child)) return [child];
    if (!LINK_TEXT_TAGS.has(child.tagName) || child.attrs.some(attr => attr.name === 'aria-hidden' && attr.value === 'true')) return [];
    return linkTextNodes(child);
  });
}

/** Add dev editor markers to an existing, trusted local HTML fragment. Not an HTML sanitizer. */
export function annotateHtmlSource(html: string, file: string): string {
  return findRawElements(html, true).sort((a, b) => b.start - a.start).reduce((output, element) => {
    const { start, end, tag } = element;
    const afterName = start + tag.length + 1;
    const marker = encodeMarker(createMarker(file, start, end, html.slice(start, end), 'html', tag));
    return output.slice(0, afterName) + ` data-astro-wysiwyg="${marker}" ${RAW_HTML_MARKER}` + output.slice(afterName);
  }, html);
}
