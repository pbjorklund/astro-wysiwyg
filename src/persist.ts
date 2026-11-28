import { randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { parseFragment, serialize } from 'parse5';
import { preserveMarkdownLinkDestinations } from './markdown-link-destination.ts';
import { referenceFields } from './markdown-reference.ts';
import { retainMarkdownInline } from './markdown-inline-retention.ts';
import sanitizeHtml from 'sanitize-html';
import TurndownService from 'turndown';
import { EDITABLE_BLOCK_TAGS } from './editable-tags.ts';
import { createMarker, decodeMarker, encodeMarker, type SourceMarker } from './marker.ts';
import { isInsideProjectRoot } from './project-path.ts';
import { mutateTextFile, type BeforeTextFileWrite } from './source-file.ts';
import { inspectSourceIframe, serializeIframe } from './iframe-markup.ts';
import { validateIframeFields, validateIframeTitle, validateIframeUrl, type IframeFields } from './iframe-rules.ts';
import { findExternalIframeSources } from './iframe-source.ts';
import { findAstroLiteralLink, findRawElements } from './raw-html.ts';
import { validateContentReference } from './content-binding.ts';
import type { FrontmatterChange, FrontmatterField } from './frontmatter.ts';
import { replaceSourceVideoFigure, type VideoReplacementFields } from './video-markup.ts';
import {
  ContentBlockError,
  contentBlockTag,
  contentBlockTypeFromTag,
  normalizeContentBlockValue,
  replacementWarning,
  serializeContentBlock,
  type ContentBlockId,
} from './content-blocks.ts';

const EDITABLE_TAGS = new Set(EDITABLE_BLOCK_TAGS);
const EDITABLE_EXTENSIONS = new Set(['.astro', '.md', '.mdx']);
const SAFE_INLINE_TAGS = [
  'a', 'abbr', 'b', 'bdi', 'bdo', 'br', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i',
  'ins', 'kbd', 'li', 'mark', 'p', 'pre', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr',
];
const SAFE_INLINE_ATTRIBUTES: sanitizeHtml.IOptions['allowedAttributes'] = {
  '*': ['aria-*', 'class', 'data-*', 'dir', 'id', 'lang', 'role', 'title'],
  a: ['download', 'href', 'hreflang', 'name', 'referrerpolicy', 'rel', 'target'],
  data: ['value'],
  del: ['cite', 'datetime'],
  ins: ['cite', 'datetime'],
  q: ['cite'],
  time: ['datetime'],
};

export interface SourceEdit {
  marker: string;
  html: string;
  tag?: string;
  text?: string;
}

export interface SourceEditResult {
  marker: string;
  file: string;
}

export interface SourceStructureEdit {
  marker: string;
  operation: 'delete' | 'insert-after';
}

export interface SourceStructureEditResult {
  marker?: string;
  file: string;
}

export interface SourceContentBlockEdit {
  marker: string;
  operation: 'insert-content-after' | 'replace-content';
  type: ContentBlockId;
  value?: { text: string; items: string[] };
  confirmedLoss?: boolean;
  headingLevel?: number;
  html?: string;
  codeLanguage?: string;
}

export interface SourceImageInsert {
  marker: string;
  src: string;
  alt: string;
}

export interface SourceImageReplacement extends SourceImageInsert {
  assetKind: 'public' | 'source';
}

export interface SourceVideoInsert {
  marker: string;
  src: string;
  label: string;
  description: string;
  poster?: string;
  controls: boolean;
  preload: 'auto' | 'metadata' | 'none';
  muted: boolean;
  loop: boolean;
  autoplay: boolean;
}

export type SourceVideoReplacement = SourceVideoInsert;

export interface SourceIframeEdit extends IframeFields {
  marker: string;
}

interface SourceTarget<Format extends SourceMarker['format'] = SourceMarker['format']> {
  marker: SourceMarker & { format: Format };
  filePath: string;
}

export class SourceEditError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function applySourceEdit(
  root: string,
  edit: SourceEdit,
  onBeforeWrite?: BeforeTextFileWrite,
  writableRoot = root,
): Promise<SourceEditResult> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  const tag = normalizeTag(edit.tag ?? marker.tag);
  const images = sourceInlineImages(marker);

  return mutateTextFile(filePath, async (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    const opaque = marker.format === 'markdown'
      ? retainMarkdownInline(source, start, start + marker.original.length, edit.html, () => new SourceEditError('Keep the original reference links, inline comments, and components when editing this block.'), marker.file.endsWith('.mdx'))
      : undefined;
    const { html: safeHtml, restoreImages } = preserveInlineImages(opaque?.html ?? edit.html, images, marker.format);
    const serialized = restoreImages(marker.format === 'astro'
      ? serializeAstroElement(marker.original, escapeAstroTextExpressions(safeHtml), marker.tag, tag)
      : marker.format === 'frontmatter'
        ? serializeFrontmatter(edit.text ?? htmlToMarkdown(safeHtml), marker.original)
        : serializeMarkdownEdit(marker.file, safeHtml, tag, marker.original));
    const rendered = opaque ? opaque.restore(serialized) : serialized;
    const replacement = (marker.format === 'markdown'
      ? preserveMarkdownLinkDestinations(marker.original, rendered)
      : marker.format === 'astro' ? preserveAstroLinkDestinations(marker.original, rendered) : undefined) ?? rendered;
    const updated = source.slice(0, start) + replacement + source.slice(start + marker.original.length);

    return {
      source: updated,
      result: {
        marker: encodeMarker(createMarker(
          marker.file,
          marker.start,
          marker.start + replacement.length,
          replacement,
          marker.format,
          tag,
        )),
        file: filePath,
      },
    };
  }, onBeforeWrite);
}

async function resolveIframeSource(root: string, token: string, writableRoot: string) {
  const target = await resolveSourceTarget(root, token, writableRoot);
  const { marker } = target;
  const [frame] = findExternalIframeSources(marker.original);
  if (marker.format !== 'markdown' || marker.tag !== 'iframe' || !/\.mdx?$/i.test(marker.file)
    || !frame || frame.start !== 0 || frame.end !== marker.original.length) {
    throw new SourceEditError('The selected frame is not a static external Markdown iframe.', 400);
  }
  return { ...target, frame };
}

export async function readIframeSource(root: string, token: string, writableRoot = root): Promise<FrontmatterField[]> {
  const { filePath, marker, frame } = await resolveIframeSource(root, token, writableRoot);
  locateOriginal(await readFile(filePath, 'utf8'), marker.original, marker.start, marker.end);
  return [
    { name: 'Embed URL', type: 'string', value: frame.src.value, original: frame.src.raw },
    { name: 'Accessible title', type: 'string', value: frame.title.value, original: frame.title.raw },
  ];
}

export async function updateIframeSource(
  root: string,
  token: string,
  changes: Record<string, FrontmatterChange>,
  origins: readonly string[],
  writableRoot = root,
): Promise<void> {
  const target = await resolveIframeSource(root, token, writableRoot);
  const { frame } = target;
  const external = origins.filter(origin => origin !== 'self');
  // Legacy frames have no verified sandbox. Neither end of the edit may be a same-origin URL.
  validateIframeUrl(frame.src.value, external);
  const replacements = Object.entries(changes).map(([name, change]) => {
    const attribute = name === 'Embed URL' ? frame.src : name === 'Accessible title' ? frame.title : undefined;
    if (!attribute || typeof change.value !== 'string') throw new SourceEditError('Unknown iframe field.', 400);
    if (attribute.raw !== change.original) throw new SourceEditError('The iframe source changed. Reopen the editor before saving.', 409);
    const value = name === 'Embed URL' ? validateIframeUrl(change.value, external) : validateIframeTitle(change.value);
    return { ...attribute, value };
  });
  await replaceHtmlFields(target, replacements);
}

async function resolveReferenceLink(root: string, token: string, writableRoot: string) {
  const target = await resolveSourceTarget(root, token, writableRoot);
  if (target.marker.format !== 'markdown' || target.marker.tag !== 'reference-link' || !/\.mdx?$/i.test(target.filePath)) {
    throw new SourceEditError('This source is not an editable Markdown reference link.', 400);
  }
  return target;
}

function readReferenceFields(source: string, marker: SourceMarker) {
  const start = locateOriginal(source, marker.original, marker.start, marker.end);
  const fields = referenceFields(source, start, start + marker.original.length);
  if (!fields) throw new SourceEditError('The Markdown reference no longer has a supported link definition.', 409);
  return fields;
}

export async function readReferenceLink(root: string, token: string, writableRoot = root): Promise<FrontmatterField[]> {
  const { filePath, marker } = await resolveReferenceLink(root, token, writableRoot);
  const { label, destination } = readReferenceFields(await readFile(filePath, 'utf8'), marker);
  return [
    { name: 'Link text', type: 'string', value: label.value, original: label.original },
    { name: 'Shared link destination', type: 'string', value: destination.value, original: destination.original },
  ];
}

export async function updateReferenceLink(root: string, token: string, changes: Record<string, FrontmatterChange>, writableRoot = root): Promise<void> {
  const { filePath, marker } = await resolveReferenceLink(root, token, writableRoot);
  await mutateTextFile(filePath, source => {
    const { label, destination } = readReferenceFields(source, marker);
    const replacements = Object.entries(changes).map(([name, change]) => {
      const field = name === 'Link text' ? label : name === 'Shared link destination' ? destination : undefined;
      if (!field || typeof change.value !== 'string') throw new SourceEditError('Unknown reference link field.', 400);
      if (field.original !== change.original) throw new SourceEditError('The reference link changed on disk. Reopen it before saving.', 409);
      if (field === label) {
        if (!change.value.trim() || /[\r\n\u0000]/.test(change.value)) throw new SourceEditError('Enter a non-empty link label on one line.', 400);
        return { ...field, replacement: change.value.replace(/&/g, '&amp;').replace(/[\\[\]*_`<>{}~]/g, '\\$&') };
      }
      const url = validateContentReference(change.value, 'link').replace(/&/g, '&amp;').replace(/[<>]/g, char => encodeURIComponent(char));
      return { ...field, replacement: field.original.startsWith('<') || /[()]/.test(url) ? `<${url}>` : url };
    }).sort((a, b) => b.start - a.start);
    for (const field of replacements) source = source.slice(0, field.start) + field.replacement + source.slice(field.end);
    return { source, result: undefined };
  });
}

async function resolveRawHtml(root: string, token: string, writableRoot: string, htmlSources?: ReadonlySet<string>) {
  const target = await resolveSourceTarget(root, token, writableRoot, htmlSources);
  const { marker } = target;
  const document = marker.format === 'html';
  const markdown = marker.format === 'markdown' && /\.mdx?$/i.test(marker.file);
  const astro = marker.format === 'astro' && /\.astro$/i.test(marker.file);
  const element = astro
    ? findAstroLiteralLink(marker.original)
    : (document || markdown) && findRawElements(marker.original, document).find(item => item.start === 0 && item.end === marker.original.length);
  if (!element || element.tag !== marker.tag) {
    throw new SourceEditError('The selected element is not supported static HTML.', 400);
  }
  return { ...target, fields: element.fields };
}

export async function readRawHtml(root: string, token: string, writableRoot = root, htmlSources?: ReadonlySet<string>): Promise<FrontmatterField[]> {
  const { filePath, marker, fields } = await resolveRawHtml(root, token, writableRoot, htmlSources);
  locateOriginal(await readFile(filePath, 'utf8'), marker.original, marker.start, marker.end);
  return fields.map(({ name, value, original }) => ({ name, value, original, type: 'string' }));
}

export async function updateRawHtml(
  root: string,
  token: string,
  changes: Record<string, FrontmatterChange>,
  writableRoot = root,
  htmlSources?: ReadonlySet<string>,
): Promise<void> {
  const target = await resolveRawHtml(root, token, writableRoot, htmlSources);
  const { fields } = target;
  const replacements = Object.entries(changes).map(([name, change]) => {
    const field = fields.find(item => item.name === name);
    if (!field || typeof change.value !== 'string') throw new SourceEditError('Unknown HTML field.', 400);
    if (field.original !== change.original) throw new SourceEditError('The HTML source changed. Reopen the editor before saving.', 409);
    const value = change.value;
    if (/[\r\n\u0000]/.test(value) || (field.textNode && !value.trim())) {
      throw new SourceEditError('Enter non-empty text on a single line for this HTML field.', 400);
    }
    if (field.kind !== 'text') validateContentReference(value, field.kind);
    return { ...field, value };
  });
  await replaceHtmlFields(target, replacements);
}

async function replaceHtmlFields(
  { filePath, marker }: SourceTarget,
  fields: { start: number; end: number; value: string; textNode?: true }[],
): Promise<void> {
  const descending = [...fields].sort((a, b) => b.start - a.start);
  await mutateTextFile(filePath, source => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    let updated = source;
    for (const field of descending) {
      const value = escapeHtmlAttribute(field.value)
        .replaceAll("'", '&#39;').replaceAll('{', '&#123;').replaceAll('}', '&#125;');
      // MDX also interprets Markdown syntax within JSX text children.
      const literal = field.textNode ? value.replace(/[\\`*_~\[\]!]/g, char => `&#${char.charCodeAt(0)};`) : value;
      updated = updated.slice(0, start + field.start) + literal + updated.slice(start + field.end);
    }
    return { source: updated, result: undefined };
  });
}

export async function applySourceImageInsert(
  root: string,
  edit: SourceImageInsert,
  assetUrlPrefix: string,
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<Required<SourceStructureEditResult>> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  const src = validateImageReference(edit.src, assetUrlPrefix);
  const alt = validateAltText(edit.alt);

  return mutateTextFile<Required<SourceStructureEditResult>>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (marker.format === 'frontmatter') {
      throw new SourceEditError('Images cannot be inserted beside frontmatter fields.', 400);
    }
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const indentation = marker.format === 'astro' ? lineIndentation(source, start) : '';
    const separator = marker.format === 'astro' ? `${newline}${indentation}` : `${newline}${newline}`;
    const inserted = marker.format === 'astro'
      ? `<p><img src="${escapeHtmlAttribute(src)}" alt="${escapeHtmlAttribute(alt)}" /></p>`
      : `![${escapeMarkdownAlt(alt)}](${src})`;
    const insertion = start + marker.original.length;
    const updated = source.slice(0, insertion) + separator + inserted + source.slice(insertion);
    const markerStart = insertion + separator.length;
    return {
      source: updated,
      result: {
        file: filePath,
        marker: encodeMarker(createMarker(
          marker.file,
          markerStart,
          markerStart + inserted.length,
          inserted,
          marker.format,
          'p',
        )),
      },
    };
  }, onBeforeWrite);
}

export async function applySourceVideoInsert(
  root: string,
  edit: SourceVideoInsert,
  assetUrlPrefix: string,
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<Required<SourceStructureEditResult>> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  const src = validateVideoReference(edit.src, assetUrlPrefix);
  const label = validateVideoText(edit.label, 'Give the video an accessible label.', 300);
  const description = validateVideoText(edit.description, 'Give the video a visible description.', 1_000);
  const poster = edit.poster ? validatePosterReference(edit.poster) : undefined;
  if (edit.controls !== true) throw new SourceEditError('Native video controls are required.', 400);
  if (!['auto', 'metadata', 'none'].includes(edit.preload)) {
    throw new SourceEditError('Choose a supported video preload setting.', 400);
  }
  if (edit.autoplay && !edit.muted) {
    throw new SourceEditError('Autoplay requires muted playback.', 400);
  }

  return mutateTextFile<Required<SourceStructureEditResult>>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (marker.format === 'frontmatter') {
      throw new SourceEditError('Videos cannot be inserted beside frontmatter fields.', 400);
    }
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const indentation = marker.format === 'astro' ? lineIndentation(source, start) : '';
    const separator = marker.format === 'astro' ? `${newline}${indentation}` : `${newline}${newline}`;
    const booleanAttributes = [
      edit.muted ? 'muted' : '',
      edit.loop ? 'loop' : '',
      edit.autoplay ? 'autoplay' : '',
      'playsinline',
    ].filter(Boolean).join(' ');
    const posterAttribute = poster ? ` poster="${escapeHtmlAttribute(poster)}"` : '';
    const lines = [
      '<figure>',
      `  <video controls preload="${edit.preload}" aria-label="${escapeHtmlAttribute(label)}"${posterAttribute} ${booleanAttributes}>`,
      `    <source src="${escapeHtmlAttribute(src)}" type="video/mp4" />`,
      `    <a href="${escapeHtmlAttribute(src)}">Download ${escapeHtmlText(label)}</a>.`,
      '  </video>',
      `  <figcaption>${escapeHtmlText(description)}</figcaption>`,
      '</figure>',
    ];
    const inserted = lines.join(`${newline}${indentation}`);
    const insertion = start + marker.original.length;
    const updated = source.slice(0, insertion) + separator + inserted + source.slice(insertion);
    const markerStart = insertion + separator.length;
    return {
      source: updated,
      result: {
        file: filePath,
        marker: encodeMarker(createMarker(
          marker.file,
          markerStart,
          markerStart + inserted.length,
          inserted,
          marker.format,
          'figure',
        )),
      },
    };
  }, onBeforeWrite);
}

export async function applySourceVideoReplacement(
  root: string,
  edit: SourceVideoReplacement,
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<Required<SourceStructureEditResult>> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  const fields: VideoReplacementFields = {
    ...edit,
    src: validatePublicVideoReference(edit.src),
    label: validateVideoText(edit.label, 'Give the video an accessible label.', 300),
    description: validateVideoText(edit.description, 'Give the video a visible description.', 1_000),
    poster: edit.poster ? validatePosterReference(edit.poster) : undefined,
  };
  if (fields.controls !== true) throw new SourceEditError('Native video controls are required.', 400);
  if (!['auto', 'metadata', 'none'].includes(fields.preload)) {
    throw new SourceEditError('Choose a supported video preload setting.', 400);
  }
  if (fields.autoplay && !fields.muted) {
    throw new SourceEditError('Autoplay requires muted playback.', 400);
  }

  return mutateTextFile<Required<SourceStructureEditResult>>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (marker.format === 'frontmatter') {
      throw new SourceEditError('Frontmatter fields cannot contain replaceable video blocks.', 400);
    }
    const replacement = replaceSourceVideoFigure(marker.original, fields);
    if (!replacement) {
      throw new SourceEditError('The selected block must contain exactly one supported native video.', 400);
    }
    return {
      source: source.slice(0, start) + replacement + source.slice(start + marker.original.length),
      result: {
        file: filePath,
        marker: encodeMarker(createMarker(
          marker.file,
          start,
          start + replacement.length,
          replacement,
          marker.format,
          'figure',
        )),
      },
    };
  }, onBeforeWrite);
}

export async function applySourceIframeInsert(
  root: string,
  edit: SourceIframeEdit,
  allowedOrigins: readonly string[],
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<Required<SourceStructureEditResult>> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  const inserted = serializeIframe(validateIframeFields(edit, allowedOrigins));
  return mutateTextFile<Required<SourceStructureEditResult>>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (marker.format === 'frontmatter') {
      throw new SourceEditError('Iframes cannot be inserted beside frontmatter fields.', 400);
    }
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const indentation = marker.format === 'astro' ? lineIndentation(source, start) : '';
    const separator = marker.format === 'astro' ? `${newline}${indentation}` : `${newline}${newline}`;
    const insertion = start + marker.original.length;
    const markerStart = insertion + separator.length;
    return {
      source: source.slice(0, insertion) + separator + inserted + source.slice(insertion),
      result: {
        file: filePath,
        marker: encodeMarker(createMarker(
          marker.file, markerStart, markerStart + inserted.length, inserted, marker.format, 'iframe',
        )),
      },
    };
  }, onBeforeWrite);
}

export async function applySourceIframeReplacement(
  root: string,
  edit: SourceIframeEdit,
  allowedOrigins: readonly string[],
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<Required<SourceStructureEditResult>> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  const replacement = serializeIframe(validateIframeFields(edit, allowedOrigins));
  return mutateTextFile<Required<SourceStructureEditResult>>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (marker.format === 'frontmatter') {
      throw new SourceEditError('Frontmatter fields cannot contain editable iframe blocks.', 400);
    }
    if (!inspectSourceIframe(marker.original)) {
      throw new SourceEditError('The selected block must contain exactly one supported iframe.', 400);
    }
    return {
      source: source.slice(0, start) + replacement + source.slice(start + marker.original.length),
      result: {
        file: filePath,
        marker: encodeMarker(createMarker(
          marker.file, start, start + replacement.length, replacement, marker.format, 'iframe',
        )),
      },
    };
  }, onBeforeWrite);
}

export async function applySourceImageReplacement(
  root: string,
  edit: SourceImageReplacement,
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<Required<SourceStructureEditResult>> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  const alt = validateAltText(edit.alt);
  const src = validateReplacementReference(edit.src, edit.assetKind);

  return mutateTextFile<Required<SourceStructureEditResult>>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (marker.format === 'frontmatter') {
      throw new SourceEditError('Frontmatter fields cannot contain replaceable image blocks.', 400);
    }
    const replacement = marker.format === 'astro'
      ? replaceAstroImage(marker.original, src, alt, edit.assetKind)
      : replaceMarkdownImage(marker.original, src, alt);
    let updated = source.slice(0, start) + replacement.block + source.slice(start + marker.original.length);
    let markerStart = start;
    if (replacement.importName && edit.assetKind === 'source') {
      const imported = replaceDefaultImport(updated, replacement.importName, src);
      updated = imported.source;
      if (imported.pathStart < markerStart) markerStart += imported.delta;
    }
    return {
      source: updated,
      result: {
        file: filePath,
        marker: encodeMarker(createMarker(
          marker.file,
          markerStart,
          markerStart + replacement.block.length,
          replacement.block,
          marker.format,
          marker.tag,
        )),
      },
    };
  }, onBeforeWrite);
}

export async function applySourceContentBlockEdit(
  root: string,
  edit: SourceContentBlockEdit,
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<Required<SourceStructureEditResult>> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);
  if (marker.format === 'frontmatter') {
    throw new SourceEditError('Frontmatter fields cannot contain static content blocks.', 400);
  }
  let value: ReturnType<typeof normalizeContentBlockValue>;
  let inserted: string;
  try {
    value = normalizeContentBlockValue(edit.type, edit.value);
    inserted = edit.html === undefined
      ? serializeContentBlock(edit.type, marker.format, value, edit.headingLevel)
      : serializeRestoredContentBlock(edit.type, marker, edit.html, edit.headingLevel, edit.codeLanguage, value);
  } catch (error) {
    if (error instanceof ContentBlockError) throw new SourceEditError(error.message, error.status);
    throw error;
  }
  if (edit.html === undefined && path.extname(marker.file).toLowerCase() === '.mdx' && marker.format === 'markdown') {
    inserted = escapeMdxTextExpressions(inserted);
  }
  const targetTag = contentBlockTag(edit.type, edit.headingLevel);

  return mutateTextFile<Required<SourceStructureEditResult>>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (edit.operation === 'replace-content') {
      const sourceType = contentBlockTypeFromTag(marker.tag);
      if (!sourceType) throw new SourceEditError('The selected source block cannot be replaced safely.', 400);
      if (sourceType.id === edit.type && edit.html === undefined) {
        throw new SourceEditError('Choose a different content block type.', 400);
      }
      const warning = replacementWarning(
        sourceType.id,
        edit.type,
        value,
        sourceHasInlineFormatting(marker.original, marker.format, sourceType.id),
        sourceType.id !== 'divider' && sourceBlockHasContent(marker.original, marker.format),
      );
      if (warning && !edit.confirmedLoss) {
        throw new SourceEditError(`Confirm this content change before saving. ${warning}`, 409);
      }
      return {
        source: source.slice(0, start) + inserted + source.slice(start + marker.original.length),
        result: {
          file: filePath,
          marker: encodeMarker(createMarker(
            marker.file, start, start + inserted.length, inserted, marker.format, targetTag,
          )),
        },
      };
    }

    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const indentation = marker.format === 'astro' ? lineIndentation(source, start) : '';
    const separator = marker.format === 'astro' ? `${newline}${indentation}` : `${newline}${newline}`;
    const insertion = start + marker.original.length;
    const markerStart = insertion + separator.length;
    return {
      source: source.slice(0, insertion) + separator + inserted + source.slice(insertion),
      result: {
        file: filePath,
        marker: encodeMarker(createMarker(
          marker.file, markerStart, markerStart + inserted.length, inserted, marker.format, targetTag,
        )),
      },
    };
  }, onBeforeWrite);
}

export async function applySourceStructureEdit(
  root: string,
  edit: SourceStructureEdit,
  writableRoot = root,
  onBeforeWrite?: BeforeTextFileWrite,
): Promise<SourceStructureEditResult> {
  const { marker, filePath } = await resolveSourceTarget(root, edit.marker, writableRoot);

  return mutateTextFile<SourceStructureEditResult>(filePath, (source) => {
    const start = locateOriginal(source, marker.original, marker.start, marker.end);
    if (marker.format === 'frontmatter') {
      throw new SourceEditError('Frontmatter fields cannot be added or deleted as content blocks.', 400);
    }

    if (edit.operation === 'insert-after') {
      const newline = source.includes('\r\n') ? '\r\n' : '\n';
      const indentation = marker.format === 'astro' ? lineIndentation(source, start) : '';
      const separator = marker.format === 'astro' ? `${newline}${indentation}` : `${newline}${newline}`;
      const inserted = marker.format === 'astro' ? '<p>New paragraph</p>' : 'New paragraph';
      const insertion = start + marker.original.length;
      const updated = source.slice(0, insertion) + separator + inserted + source.slice(insertion);
      const markerStart = marker.start + marker.original.length + separator.length;
      return {
        source: updated,
        result: {
          file: filePath,
          marker: encodeMarker(createMarker(
            marker.file,
            markerStart,
            markerStart + inserted.length,
            inserted,
            marker.format,
            'p',
          )),
        },
      };
    }

    const [deletionStart, deletionEnd] = marker.format === 'astro'
      ? astroDeletionRange(source, start, marker.original.length)
      : markdownDeletionRange(source, start, marker.original.length);
    return {
      source: source.slice(0, deletionStart) + source.slice(deletionEnd),
      result: { file: filePath },
    };
  }, onBeforeWrite);
}

function resolveSourceTarget(root: string, token: string, writableRoot: string): Promise<SourceTarget<Exclude<SourceMarker['format'], 'html'>>>;
function resolveSourceTarget(root: string, token: string, writableRoot: string, htmlSources: ReadonlySet<string> | undefined): Promise<SourceTarget>;
async function resolveSourceTarget(root: string, token: string, writableRoot: string, htmlSources?: ReadonlySet<string>): Promise<SourceTarget> {
  const marker = decodeMarker(token);
  const [rootPath, writableRootPath] = await Promise.all([realpath(root), realpath(writableRoot)]);
  const candidate = path.resolve(rootPath, marker.file);
  assertInsideRoot(rootPath, candidate);
  assertInsideWritableRoot(writableRootPath, candidate);
  const extension = path.extname(candidate).toLowerCase();
  if (marker.format === 'html') {
    if (extension !== '.html' || !htmlSources?.has(marker.file)) throw new SourceEditError('This HTML source is not registered.', 403);
  } else if (!EDITABLE_EXTENSIONS.has(extension)) {
    throw new SourceEditError('This source file type cannot be edited.', 400);
  }

  let filePath: string;
  try {
    filePath = await realpath(candidate);
  } catch {
    throw new SourceEditError('The source file no longer exists. Reload the page and try again.', 404);
  }
  assertInsideRoot(rootPath, filePath);
  assertInsideWritableRoot(writableRootPath, filePath);
  if (marker.format === 'html' && path.relative(rootPath, filePath).split(path.sep).join('/') !== marker.file) {
    throw new SourceEditError('This HTML source is not registered at its real path.', 403);
  }
  return { marker, filePath };
}

function validateVideoReference(value: string, assetUrlPrefix: string): string {
  if (!assetUrlPrefix.startsWith('/') || !assetUrlPrefix.endsWith('/')) {
    throw new SourceEditError('The configured video asset URL is invalid.', 500);
  }
  const reference = value.trim();
  if (!reference.startsWith(assetUrlPrefix)
    || !/^[A-Za-z0-9/_-][A-Za-z0-9._/-]*\.mp4$/i.test(reference)
    || reference.split('/').includes('..')
    || /[?#\\]/.test(reference)) {
    const message = reference.startsWith(assetUrlPrefix)
      ? 'Choose a valid video reference.'
      : 'The video must use the configured video asset directory.';
    throw new SourceEditError(message, 400);
  }
  return reference;
}

function validatePublicVideoReference(value: string): string {
  const reference = value.trim();
  if (!/^\/[A-Za-z0-9._/-]+\.mp4$/i.test(reference)
    || reference.split('/').includes('..')
    || /[?#\\]/.test(reference)) {
    throw new SourceEditError('Choose a valid public MP4 video reference.', 400);
  }
  return reference;
}

function validatePosterReference(value: string): string {
  const reference = value.trim();
  if (!/^\/[A-Za-z0-9._/-]+\.(?:gif|jpe?g|png|webp)$/i.test(reference)
    || reference.split('/').includes('..')
    || /[?#\\]/.test(reference)) {
    throw new SourceEditError('Choose a valid public poster image reference.', 400);
  }
  return reference;
}

function validateVideoText(value: string, message: string, maxLength: number): string {
  const text = value.trim();
  if (!text || text.length > maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    throw new SourceEditError(message, 400);
  }
  return text;
}

function escapeHtmlText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function validateReplacementReference(value: string, kind: SourceImageReplacement['assetKind']): string {
  const reference = value.trim();
  const commonInvalid = !/\.(?:gif|jpe?g|png|webp)$/i.test(reference)
    || /[\u0000-\u001f\u007f?#\\]/.test(reference)
    || reference.split('/').includes('..') && kind === 'public';
  if (commonInvalid
    || (kind === 'public' && !reference.startsWith('/'))
    || (kind === 'source' && (reference.startsWith('/') || !/^\.{0,2}\/?[A-Za-z0-9._/-]+$/.test(reference)))) {
    throw new SourceEditError('Choose a valid public or source image reference.', 400);
  }
  return reference;
}

interface ImageBlockReplacement {
  block: string;
  importName?: string;
}

function replaceMarkdownImage(original: string, src: string, alt: string): ImageBlockReplacement {
  const pattern = /!\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>\r\n]+>|[^\s)\r\n]+)((?:\s+(?:"(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\((?:\\.|[^)])*\)))?)\s*\)/g;
  const matches = [...original.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new SourceEditError('The selected block must contain exactly one supported image.', 400);
  }
  const match = matches[0];
  const image = `![${escapeMarkdownAlt(alt)}](${src}${match[3]})`;
  return {
    block: original.slice(0, match.index) + image + original.slice(match.index! + match[0].length),
  };
}

function replaceAstroImage(
  original: string,
  src: string,
  alt: string,
  assetKind: SourceImageReplacement['assetKind'],
): ImageBlockReplacement {
  const images = findAstroImageTags(original);
  if (images.length !== 1) {
    throw new SourceEditError('The selected block must contain exactly one supported image.', 400);
  }
  const image = images[0];
  const srcAttributes = [...image.value.matchAll(/\bsrc\s*=\s*("(?:\\.|[^"])*"|'(?:\\.|[^'])*'|\{[^{}]+\})/gi)];
  const altAttributes = [...image.value.matchAll(/\balt\s*=\s*("(?:\\.|[^"])*"|'(?:\\.|[^'])*')/gi)];
  if (srcAttributes.length !== 1 || altAttributes.length > 1) {
    throw new SourceEditError('The selected image attributes are ambiguous.', 400);
  }
  const currentSrc = srcAttributes[0][1];
  const imported = /^\{([A-Za-z_$][\w$]*)\.src\}$/.exec(currentSrc)?.[1];
  if (assetKind === 'source' && !imported) {
    throw new SourceEditError('A source asset can replace only an existing imported Astro image.', 400);
  }
  let tag = image.value.replace(srcAttributes[0][0], `src=${imported && assetKind === 'source' ? currentSrc : `"${escapeHtmlAttribute(src)}"`}`);
  const escapedAlt = `alt="${escapeHtmlAttribute(alt)}"`;
  if (altAttributes.length === 1) tag = tag.replace(altAttributes[0][0], escapedAlt);
  else tag = tag.replace(/\s*\/?\>$/, (ending) => ` ${escapedAlt}${ending}`);
  return {
    block: original.slice(0, image.start) + tag + original.slice(image.end),
    importName: imported,
  };
}

function findAstroImageTags(source: string): Array<{ start: number; end: number; value: string }> {
  const images: Array<{ start: number; end: number; value: string }> = [];
  const pattern = /<img\b/gi;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    let quote = '';
    let braces = 0;
    let end = -1;
    for (let index = match.index + match[0].length; index < source.length; index += 1) {
      const character = source[index];
      if (quote) {
        if (character === quote && source[index - 1] !== '\\') quote = '';
      } else if (character === '"' || character === "'") quote = character;
      else if (character === '{') braces += 1;
      else if (character === '}') braces = Math.max(0, braces - 1);
      else if (character === '>' && braces === 0) {
        end = index + 1;
        break;
      }
    }
    if (end < 0) throw new SourceEditError('The selected image markup is incomplete.', 400);
    images.push({ start: match.index, end, value: source.slice(match.index, end) });
    pattern.lastIndex = end;
  }
  return images;
}

function replaceDefaultImport(
  source: string,
  importName: string,
  reference: string,
): { source: string; pathStart: number; delta: number } {
  const escapedName = importName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(^|\\n)(\\s*import\\s+${escapedName}\\s+from\\s+)(["'])([^"']+)(\\3\\s*;?)`, 'g');
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new SourceEditError('The imported image source is ambiguous.', 400);
  }
  const match = matches[0];
  const sourceWithoutImport = source.slice(0, match.index) + source.slice(match.index! + match[0].length);
  const executableSource = sourceWithoutImport.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    '',
  );
  if ([...executableSource.matchAll(new RegExp(`\\b${escapedName}\\b`, 'g'))].length !== 1) {
    throw new SourceEditError('The imported image source is used by more than one construct.', 400);
  }
  const pathStart = match.index! + match[1].length + match[2].length + match[3].length;
  const oldPath = match[4];
  return {
    source: source.slice(0, pathStart) + reference + source.slice(pathStart + oldPath.length),
    pathStart,
    delta: reference.length - oldPath.length,
  };
}

function validateImageReference(value: string, assetUrlPrefix: string): string {
  const extensions = /\.(?:gif|jpe?g|png|webp)$/i;
  if (!assetUrlPrefix.startsWith('/') || !assetUrlPrefix.endsWith('/')) {
    throw new SourceEditError('The configured image asset URL is invalid.', 500);
  }
  const fileName = value.startsWith(assetUrlPrefix) ? value.slice(assetUrlPrefix.length) : '';
  if (!fileName
    || fileName.includes('/')
    || fileName.includes('\\')
    || fileName.includes('..')
    || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fileName)
    || !extensions.test(fileName)) {
    throw new SourceEditError('The image must use the configured project asset location.', 400);
  }
  return `${assetUrlPrefix}${fileName}`;
}

function validateAltText(value: string): string {
  const alt = value.trim();
  if (!alt || alt.length > 300 || /[\u0000-\u001f\u007f]/.test(alt)) {
    throw new SourceEditError('Enter concise alt text without line breaks.', 400);
  }
  return alt;
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeMarkdownAlt(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function lineIndentation(source: string, start: number): string {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  const prefix = source.slice(lineStart, start);
  return prefix.trim() ? '' : prefix;
}

function markdownDeletionRange(source: string, start: number, length: number): [number, number] {
  const end = start + length;
  const followingSeparator = /^(?:\r?\n){2}/.exec(source.slice(end))?.[0];
  if (followingSeparator) return [start, end + followingSeparator.length];
  const precedingSeparator = /(?:\r?\n){2}$/.exec(source.slice(0, start))?.[0];
  if (precedingSeparator) return [start - precedingSeparator.length, end];
  return [start, end];
}

function astroDeletionRange(source: string, start: number, length: number): [number, number] {
  const end = start + length;
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  const nextNewline = source.indexOf('\n', end);
  const lineEnd = nextNewline < 0 ? source.length : nextNewline;
  if (!source.slice(lineStart, start).trim() && !source.slice(end, lineEnd).trim()) {
    return [lineStart, nextNewline < 0 ? lineEnd : lineEnd + 1];
  }
  return [start, end];
}

function assertInsideRoot(root: string, candidate: string): void {
  if (!isInsideProjectRoot(root, candidate)) {
    throw new SourceEditError('The requested file is outside the Astro project root.', 403);
  }
}

function assertInsideWritableRoot(root: string, candidate: string): void {
  if (!isInsideProjectRoot(root, candidate)) {
    throw new SourceEditError('Source edits are limited to the configured Astro source directory.', 403);
  }
}

function locateOriginal(source: string, original: string, start: number, end: number): number {
  if (source.slice(start, end) === original) return start;

  const first = source.indexOf(original);
  if (first >= 0 && source.indexOf(original, first + Math.max(original.length, 1)) === -1) return first;

  throw new SourceEditError(
    'The source changed after this page loaded. Reload the page before editing this block.',
    409,
  );
}

function serializeRestoredContentBlock(
  id: ContentBlockId,
  marker: ReturnType<typeof decodeMarker>,
  html: string,
  headingLevel: number | undefined,
  codeLanguage: string | undefined,
  value: ReturnType<typeof normalizeContentBlockValue>,
): string {
  const safeHtml = sanitizeEditedHtml(html);
  const tag = contentBlockTag(id, headingLevel);
  if (id === 'divider') return marker.format === 'astro' ? '<hr />' : '---';
  if (codeLanguage !== undefined && !/^[A-Za-z0-9_+-]{0,50}$/.test(codeLanguage)) {
    throw new SourceEditError('The code block language is invalid.', 400);
  }
  if (id === 'code-block' && marker.format === 'markdown') {
    const block = serializeContentBlock(id, 'markdown', value);
    return codeLanguage ? block.replace('\n', `${codeLanguage}\n`) : block;
  }
  if (marker.format === 'astro') {
    return `<${tag}>${escapeAstroTextExpressions(safeHtml)}</${tag}>`;
  }
  return serializeMarkdownEdit(marker.file, safeHtml, tag, marker.original);
}

function sourceBlockHasContent(original: string, format: 'astro' | 'frontmatter' | 'markdown'): boolean {
  if (format === 'astro') {
    return original.replace(/<[^>]+>/g, '').trim().length > 0;
  }
  return original.replace(/^\s*(?:#{1,6}|>|[-+*]|\d+[.)])\s*/gm, '').trim().length > 0;
}

function sourceHasInlineFormatting(
  original: string,
  format: 'astro' | 'frontmatter' | 'markdown',
  type: ContentBlockId,
): boolean {
  if (type === 'code-block' || type === 'divider') return false;
  if (format === 'astro') {
    let content = original
      .replace(/^<[^>]+>|<\/[^>]+>$/g, '')
      .replace(/<\/?(?:li|p|br)\b[^>]*>/gi, '');
    if (type === 'blockquote') content = content.replace(/^\s+|\s+$/g, '');
    return /<[^>]+>/.test(content);
  }
  const content = original
    .replace(/^\s*(?:#{1,6}|>|[-+*]|\d+[.)])\s+/gm, '')
    .trim();
  return /(?:\*\*|__|~~|`|!\[|\[[^\]]+\]\(|<\/?[A-Za-z])/.test(content);
}

function normalizeTag(tag: string): string {
  const normalized = tag.toLowerCase();
  if (!EDITABLE_TAGS.has(normalized)) {
    throw new SourceEditError('That block format is not supported.', 400);
  }
  return normalized;
}

function serializeFrontmatter(value: string, original: string): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (original.startsWith("'") && original.endsWith("'")) {
    return `'${text.replace(/'/g, "''")}'`;
  }
  if (original.startsWith('"') && original.endsWith('"')) return JSON.stringify(text);
  return /^[\p{L}\p{N}][^:#\[\]{},&*!|>'"%@`]*$/u.test(text) ? text : JSON.stringify(text);
}

function sourceInlineImages(marker: SourceMarker): string[] {
  if (marker.format === 'astro') return findAstroImageTags(marker.original).map(image => image.value);
  if (marker.format !== 'markdown' || !marker.original.includes('![')) return [];
  const images: string[] = [];
  function visit(node: import('mdast').Nodes): void {
    if (node.type === 'image') {
      /* c8 ignore next -- Images returned by the Markdown parser always have source offsets. */
      const { start, end } = node.position!;
      images.push(marker.original.slice(start.offset, end.offset));
    } else if ('children' in node) {
      for (const child of node.children) visit(child);
    }
  }
  visit(fromMarkdown(marker.original));
  return images;
}

function preserveInlineImages(html: string, images: readonly string[], format: SourceMarker['format']) {
  if (!images.length) return { html: sanitizeEditedHtml(html), restoreImages: (value: string) => value };
  const prefix = `ASTROWYSIWYGIMAGE${randomUUID().replaceAll('-', '')}IDX`;
  const token = (index: number) => `${prefix}${index}END`;
  let count = 0;
  const sanitized = sanitizeEditedHtml(html, {
    img: () => ({ tagName: 'span', attribs: {}, text: token(count++) }),
  });
  const mismatch = () => new SourceEditError('Use the image editor to change images without losing their source markup.');
  if (count !== images.length) throw mismatch();
  return {
    html: sanitized,
    restoreImages: (value: string) => images.reduce((updated, original, index) => {
      const marker = format === 'astro' ? `<span>${token(index)}</span>` : token(index);
      if (!updated.includes(marker)) throw mismatch();
      return updated.replace(marker, () => original);
    }, value),
  };
}

function sanitizeEditedHtml(html: string, transformTags?: sanitizeHtml.IOptions['transformTags']): string {
  return sanitizeHtml(html, {
    allowedAttributes: SAFE_INLINE_ATTRIBUTES,
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedTags: SAFE_INLINE_TAGS,
    transformTags: {
      ...transformTags,
      '*': (tagName, attribs) => ({
        tagName,
        attribs: Object.fromEntries(Object.entries(attribs).filter(([name]) => !/^data-astro-cid-[\da-z]+$/.test(name))),
      }),
    },
  });
}

/** Keep the source's quoting, spacing and attributes when only link destinations changed. */
function preserveAstroLinkDestinations(original: string, rendered: string): string | undefined {
  const destinations = (html: string) => findRawElements(html).flatMap(element => element.fields.filter(field => field.kind === 'link'));
  const before = destinations(original);
  if (!before.length) return undefined;
  const after = destinations(rendered);
  if (after.length !== before.length) return undefined;
  let updated = original;
  for (let index = before.length - 1; index >= 0; index -= 1) {
    const { start, end, value } = before[index]!;
    const { value: destination } = after[index]!;
    if (value === destination) continue;
    const escaped = escapeHtmlAttribute(destination).replaceAll("'", '&#39;').replaceAll('{', '&#123;').replaceAll('}', '&#125;');
    updated = updated.slice(0, start) + escaped + updated.slice(end);
  }
  return updated !== original && serialize(parseFragment(updated)) === serialize(parseFragment(rendered)) ? updated : undefined;
}

function htmlToMarkdown(html: string, original?: string): string {
  const converter = new TurndownService({
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '_',
    headingStyle: 'atx',
    strongDelimiter: '**',
  });
  if (original !== undefined) {
    converter.addRule('markdownFootnoteReference', {
      filter: (node) => node.nodeName === 'SUP' && node.hasAttribute('data-astro-wysiwyg-footnote'),
      replacement: (_content, node) => {
        const reference = (node as HTMLElement).getAttribute('data-astro-wysiwyg-footnote');
        if (!reference || !/^\[\^[^\[\]\s]+\]$/u.test(reference) || !original.includes(reference)) {
          throw new SourceEditError('This footnote reference does not match the original Markdown.');
        }
        return reference;
      },
    });
    converter.addRule('generatedFootnoteBacklink', {
      filter: (node) => node.nodeName === 'A' && node.hasAttribute('data-footnote-backref'),
      replacement: () => '',
    });
  }
  return converter.turndown(html);
}

function serializeMarkdownEdit(file: string, html: string, tag: string, original: string): string {
  const markdown = serializeMarkdown(html, tag, original);
  return path.extname(file).toLowerCase() === '.mdx' ? escapeMdxTextExpressions(markdown) : markdown;
}

function serializeMarkdown(html: string, tag: string, original: string): string {
  if (tag === 'ul' || tag === 'ol') {
    return htmlToMarkdown(`<${tag}>${html}</${tag}>`, original)
      .trim()
      .replace(/^(\s*(?:-|\d+\.))\s{2,}/gm, '$1 ');
  }
  if (tag === 'blockquote' || tag === 'pre') return htmlToMarkdown(`<${tag}>${html}</${tag}>`, original).trim();
  if (tag === 'hr') return '---';
  const content = htmlToMarkdown(html, original).trim();
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) return `${'#'.repeat(Number(heading[1]))} ${content}`;
  if (tag === 'li') {
    const marker = /^(\s*(?:[-+*]|\d+[.)])\s+)/.exec(original)?.[1] ?? '- ';
    const continuation = ' '.repeat(marker.length);
    return marker + content.replace(/\n/g, `\n${continuation}`);
  }
  return content;
}

function escapeAstroTextExpressions(html: string): string {
  let result = '';
  let inTag = false;
  let quote = '';
  for (let index = 0; index < html.length; index += 1) {
    const character = html[index];
    if (inTag) {
      result += character;
      if (quote) {
        if (character === quote) quote = '';
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '>') {
        inTag = false;
      }
    } else if (character === '<') {
      inTag = true;
      result += character;
    } else if (character === '{') {
      result += '&#123;';
    } else if (character === '}') {
      result += '&#125;';
    } else {
      result += character;
    }
  }
  return result;
}

function escapeMdxTextExpressions(markdown: string): string {
  let fence: { character: string; length: number } | undefined;
  return markdown.split(/(\r?\n)/).map((line) => {
    if (/^\r?\n$/.test(line)) return line;
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.[0] === fence.character && marker.length >= fence.length) fence = undefined;
      return line;
    }
    if (marker) {
      fence = { character: marker[0], length: marker.length };
      return line;
    }
    return escapeMdxInlineTextExpressions(line);
  }).join('');
}

function escapeMdxInlineTextExpressions(line: string): string {
  let result = '';
  for (let index = 0; index < line.length;) {
    if (line[index] === '`') {
      let length = 1;
      while (line[index + length] === '`') length += 1;
      const marker = '`'.repeat(length);
      const end = line.indexOf(marker, index + length);
      if (end >= 0) {
        result += line.slice(index, end + length);
        index = end + length;
        continue;
      }
    }
    result += line[index] === '{' ? '&#123;' : line[index] === '}' ? '&#125;' : line[index];
    index += 1;
  }
  return result;
}

function serializeAstroElement(original: string, html: string, oldTag: string, newTag: string): string {
  const openEnd = findOpeningTagEnd(original);
  const closeStart = original.lastIndexOf('</');
  if (openEnd < 0 || closeStart <= openEnd) {
    throw new SourceEditError('The Astro source block is no longer editable.', 409);
  }

  let opening = original.slice(0, openEnd + 1);
  let closing = original.slice(closeStart);
  if (newTag !== oldTag) {
    opening = opening.replace(new RegExp(`^<${escapeRegExp(oldTag)}(?=[\\s>])`, 'i'), `<${newTag}`);
    closing = closing.replace(new RegExp(`^</${escapeRegExp(oldTag)}\\s*>$`, 'i'), `</${newTag}>`);
  }
  return `${opening}${html}${closing}`;
}

function findOpeningTagEnd(value: string): number {
  let quote = '';
  let braces = 0;
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index];
    if (quote) {
      if (character === quote && value[index - 1] !== '\\') quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '{') {
      braces += 1;
    } else if (character === '}') {
      braces = Math.max(0, braces - 1);
    } else if (character === '>' && braces === 0) {
      return index;
    }
  }
  return -1;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
