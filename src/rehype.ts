import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MARKDOWN_EDITABLE_BLOCK_TAGS } from './editable-tags.ts';
import { createMarker, encodeMarker } from './marker.ts';
import { addVideoMarkerAttributes, inspectSourceVideoFigure } from './video-markup.ts';
import { addIframeMarkerAttributes, inspectSourceIframe } from './iframe-markup.ts';
import { findExternalIframeSources } from './iframe-source.ts';
import { findRawElements, RAW_HTML_MARKER } from './raw-html.ts';
import { inlineComment, isInlineComponentName, RETAIN_INLINE, retainedValue } from './markdown-inline-retention.ts';

const BLOCK_TAGS = new Set(MARKDOWN_EDITABLE_BLOCK_TAGS);
const TURNDOWN_INLINE_TAGS = new Set([
  'a', 'b', 'br', 'code', 'em', 'i', 'img', 'li', 'p', 'strong',
]);

interface HastPosition {
  start?: { offset?: number };
  end?: { offset?: number };
}

interface HastNode {
  type: string;
  tagName?: string;
  name?: string;
  value?: string;
  attributes?: Array<{ type: string; name: string; value: string }>;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: HastPosition;
}

interface MdastNode {
  type: string;
  referenceType?: string;
  data?: { hName?: string; hProperties?: Record<string, unknown> };
  name?: string;
  value?: string;
  attributes?: Array<{ type: string; name: string; value: unknown }>;
  children?: MdastNode[];
  position?: HastPosition;
}

interface StaticContentMarker {
  marker: string;
  tag: 'blockquote' | 'hr' | 'pre';
}

interface VFileLike {
  path?: string;
  value: unknown;
  data?: { astroWysiwygStaticMarkers?: StaticContentMarker[] };
}

export interface RehypeEditableOptions {
  root: string;
}

export function remarkEditableMedia(options: RehypeEditableOptions) {
  return function transform(tree: MdastNode, file: VFileLike): void {
    if (!file.path) return;
    const relative = path.relative(options.root, file.path);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
    const source = String(file.value);
    const sourcePath = file.path;
    const relativeFile = relative.split(path.sep).join('/');
    let bodyOffset: number | undefined;
    const fileOffset = () => bodyOffset ??= markdownBodyOffset(sourcePath, source);
    visitMdast(tree, (node) => {
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (start === undefined || end === undefined) return;
      const original = source.slice(start, end);
      if (node.type === 'linkReference' && node.referenceType === 'full' && node.children?.every(child => child.type === 'text')) {
        const offset = fileOffset();
        const marker = encodeMarker(createMarker(relativeFile, offset + start, offset + end, original, 'markdown', 'reference-link'));
        node.data ??= {};
        node.data.hProperties = { ...node.data.hProperties, 'data-astro-wysiwyg': marker, 'data-astro-wysiwyg-reference-link': '' };
        return;
      }
      const staticTag = node.type === 'blockquote'
        ? 'blockquote'
        : node.type === 'code'
          ? 'pre'
          : node.type === 'thematicBreak'
            ? 'hr'
            : undefined;
      if (staticTag && isStaticMarkdownContentBlock(staticTag, original)) {
        const marker = encodeMarker(createMarker(
          relative.split(path.sep).join('/'), start, end, original, 'markdown', staticTag,
        ));
        node.data ??= {};
        node.data.hProperties = { ...(node.data.hProperties ?? {}), 'data-astro-wysiwyg': marker };
        file.data ??= {};
        file.data.astroWysiwygStaticMarkers ??= [];
        file.data.astroWysiwygStaticMarkers.push({ marker, tag: staticTag });
        return;
      }
      const media = inspectSourceVideoFigure(original)
        ? { tag: 'figure', attribute: 'data-astro-wysiwyg-video', add: addVideoMarkerAttributes }
        : inspectSourceIframe(original)
          ? { tag: 'iframe', attribute: 'data-astro-wysiwyg-iframe', add: addIframeMarkerAttributes }
          : undefined;
      if (!media) {
        markStaticHtml(node, original, relativeFile, start, fileOffset);
        return;
      }
      const marker = encodeMarker(createMarker(
        relative.split(path.sep).join('/'), start, end, original, 'markdown', media.tag,
      ));
      if (node.type === 'html') {
        const marked = media.add(original, marker);
        /* c8 ignore next -- Inspection and marker injection parse the same unchanged source. */
        if (marked) node.value = marked;
      } else if (node.type === 'mdxJsxFlowElement' && node.name?.toLowerCase() === media.tag) {
        node.attributes ??= [];
        node.attributes.push(
          { type: 'mdxJsxAttribute', name: 'data-astro-wysiwyg', value: marker },
          { type: 'mdxJsxAttribute', name: media.attribute, value: '' },
        );
        return true;
      }
    });
  };
}

function markdownBodyOffset(file: string, body: string): number {
  try {
    const source = readFileSync(file, 'utf8');
    return source.endsWith(body) ? source.length - body.length : 0;
  } catch {
    // Virtual Markdown inputs and unsaved files have no stable on-disk body offset.
    return 0;
  }
}

function markStaticHtml(node: MdastNode, source: string, file: string, start: number, fileOffset: () => number): void {
  const candidates = () => [
    ...findExternalIframeSources(source).map(frame => ({ ...frame, tag: 'iframe', attribute: 'data-astro-wysiwyg-iframe-source' })),
    ...findRawElements(source).map(element => ({ ...element, attribute: RAW_HTML_MARKER })),
  ];
  const marker = (element: { start: number; end: number; tag: string }) => encodeMarker(createMarker(
    file, fileOffset() + start + element.start, fileOffset() + start + element.end,
    source.slice(element.start, element.end), 'markdown', element.tag,
  ));
  if (node.type === 'html') {
    const elements = candidates();
    if (!elements.length) return;
    node.value = elements.sort((a, b) => b.start - a.start).reduce((updated, element) => {
      const afterName = element.start + element.tag.length + 1;
      return updated.slice(0, afterName) + ` data-astro-wysiwyg="${marker(element)}" ${element.attribute}` + updated.slice(afterName);
    }, source);
  } else if ((node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement')
    && node.name && /^(?:iframe|img|a|figcaption|video)$/.test(node.name)
    && !node.attributes?.some(({ type, value }) => type !== 'mdxJsxAttribute' || (value !== null && typeof value !== 'string'))) {
    const element = candidates().find(item => item.tag === node.name && item.start === 0 && item.end === source.length);
    if (!element) return;
    node.attributes ??= [];
    node.attributes.push(
      { type: 'mdxJsxAttribute', name: 'data-astro-wysiwyg', value: marker(element) },
      { type: 'mdxJsxAttribute', name: element.attribute, value: '' },
    );
  }
}

export function rehypeEditableBlocks(options: RehypeEditableOptions) {
  return function transform(tree: HastNode, file: VFileLike): void {
    if (!file.path) return;
    const relative = path.relative(options.root, file.path);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
    const source = String(file.value);
    const staticMarkers = [...(file.data?.astroWysiwygStaticMarkers ?? [])];

    visit(tree, (node, inFootnotes) => {
      const tag = (node.tagName ?? node.name)?.toLowerCase();
      // The generated list item spans the definition prefix, which is not editable prose.
      if (inFootnotes && tag === 'li') return false;
      const staticMarkerIndex = staticMarkers.findIndex((candidate) => candidate.tag === tag);
      if (staticMarkerIndex >= 0) {
        const [candidate] = staticMarkers.splice(staticMarkerIndex, 1);
        node.properties ??= {};
        node.properties['data-astro-wysiwyg'] = candidate.marker;
        return true;
      }
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (start === undefined || end === undefined) return false;
      const original = source.slice(start, end);
      const relativeFile = relative.split(path.sep).join('/');
      const media = inspectSourceVideoFigure(original)
        ? { tag: 'figure', attribute: 'data-astro-wysiwyg-video', add: addVideoMarkerAttributes }
        : inspectSourceIframe(original)
          ? { tag: 'iframe', attribute: 'data-astro-wysiwyg-iframe', add: addIframeMarkerAttributes }
          : undefined;
      if ((tag === media?.tag || node.type === 'raw') && media) {
        const marker = encodeMarker(createMarker(
          relativeFile, start, end, original, 'markdown', media.tag,
        ));
        if (node.type === 'mdxJsxFlowElement') {
          node.attributes ??= [];
          node.attributes.push(
            { type: 'mdxJsxAttribute', name: 'data-astro-wysiwyg', value: marker },
            { type: 'mdxJsxAttribute', name: media.attribute, value: '' },
          );
        } else if (tag === media.tag) {
          node.properties ??= {};
          node.properties['data-astro-wysiwyg'] = marker;
          node.properties[media.attribute] = '';
        } else {
          const marked = media.add(original, marker);
          /* c8 ignore next -- Inspection and marker injection parse the same unchanged source. */
          if (!marked) return false;
          node.value = marked;
        }
        return true;
      }
      if (!tag || !BLOCK_TAGS.has(tag)) return false;
      if (!(node.children ?? []).every((child) => isRoundTripSafeInlineNode(child, source))) return false;
      if (!original) return false;

      node.properties ??= {};
      node.properties['data-astro-wysiwyg'] = encodeMarker(createMarker(
        relativeFile,
        start,
        end,
        original,
        'markdown',
        tag,
      ));
      return true;
    });
  };
}

function isStaticMarkdownContentBlock(tag: string, source: string): boolean {
  const value = source.trim();
  if (tag === 'hr') return /^(?:\*\s*\*\s*\*|-\s*-\s*-|_\s*_\s*_)$/.test(value);
  if (tag === 'pre') return /^(?:`{3,}|~{3,})[^\n]*\n[\s\S]*\n(?:`{3,}|~{3,})$/.test(value);
  return value.split(/\r?\n/).every((line) => /^ {0,3}>/.test(line))
    && !/[{}]|<\/?[A-Z][A-Za-z0-9.]*/.test(value);
}

function visitMdast(node: MdastNode, callback: (node: MdastNode) => boolean | void): void {
  if (callback(node)) return;
  for (const child of node.children ?? []) visitMdast(child, callback);
}

function visit(node: HastNode, callback: (node: HastNode, inFootnotes: boolean) => boolean | void, inFootnotes = false): void {
  if (callback(node, inFootnotes)) return;
  const childrenInFootnotes = inFootnotes || isFootnoteFlag(node.properties?.dataFootnotes);
  for (const child of node.children ?? []) visit(child, callback, childrenInFootnotes);
}

function isFootnoteFlag(value: unknown): boolean {
  return value === true || value === '';
}

function isRoundTripSafeInlineNode(node: HastNode, source: string): boolean {
  if (node.type === 'text') return true;
  const comment = node.type === 'raw' || node.type === 'comment';
  const reference = node.tagName === 'a' && node.properties?.['data-astro-wysiwyg-reference-link'] !== undefined;
  const component = node.type === 'mdxJsxTextElement' && isInlineComponentName(node.name);
  if (comment || reference || component) {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (start === undefined || end === undefined) return false;
    const original = source.slice(start, end);
    if (comment) {
      if (!inlineComment.test(original)) return false;
      node.type = 'element';
      node.tagName = 'span';
      delete node.value;
      node.children = [];
      node.properties = { hidden: true, ariaHidden: 'true' };
    } else if (component) {
      const originalComponent = { ...node };
      node.type = 'element';
      node.tagName = 'span';
      delete node.name;
      delete node.attributes;
      node.children = [originalComponent];
      node.properties = { 'data-astro-wysiwyg-inline-component': '' };
    }
    node.properties = { ...node.properties, contentEditable: 'false', [RETAIN_INLINE]: retainedValue(original) };
    return true;
  }
  if (node.type !== 'element' || !node.tagName) return false;
  const tag = node.tagName.toLowerCase();
  if (tag === 'sup' && node.children?.some((child) => isFootnoteFlag(child.properties?.dataFootnoteRef))) {
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    if (start === undefined || end === undefined) return false;
    const original = source.slice(start, end);
    if (!/^\[\^[^\[\]\s]+\]$/u.test(original)) return false;
    node.properties = { ...node.properties, contentEditable: 'false', 'data-astro-wysiwyg-footnote': original, 'data-astro-wysiwyg-ignore': '' };
    return true;
  }
  if (tag === 'a' && node.properties && isFootnoteFlag(node.properties.dataFootnoteBackref)) {
    node.properties['data-astro-wysiwyg-ignore'] = '';
    return true;
  }
  if (!TURNDOWN_INLINE_TAGS.has(tag)) return false;
  if (tag === 'a' && !isRoundTripSafeLink(node, source)) return false;
  if (tag === 'img') return isRoundTripSafeImage(node, source);
  return (node.children ?? []).every((child) => isRoundTripSafeInlineNode(child, source));
}

function isRoundTripSafeImage(node: HastNode, source: string): boolean {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start === undefined || end === undefined) return false;
  const original = source.slice(start, end);
  return original.startsWith('![') && /^!\[[\s\S]*\]\([^\r\n]+\)$/.test(original);
}

function isRoundTripSafeLink(node: HastNode, source: string): boolean {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  if (start === undefined || end === undefined) return false;
  const original = source.slice(start, end);
  return !original.startsWith('[') || original.includes('](');
}
