import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { isScalar, isSeq, parseDocument } from 'yaml';
import { createMarker, decodeMarker, encodeMarker } from './marker.ts';
import { isInsideProjectRoot } from './project-path.ts';
import { mutateTextFile } from './source-file.ts';

export type FrontmatterFieldType = 'boolean' | 'date' | 'list' | 'number' | 'string';

export interface FrontmatterField {
  name: string;
  type: FrontmatterFieldType;
  value: string | boolean;
  original: string;
  multiline?: true;
}

export interface FrontmatterChange {
  value: string | boolean;
  original: string;
}

export class FrontmatterEditError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'FrontmatterEditError';
    this.status = status;
  }
}

interface ParsedField extends FrontmatterField {
  start: number;
  end: number;
}

export async function readFrontmatterFields(
  root: string,
  contextMarker: string,
  writableRoot = root,
): Promise<FrontmatterField[]> {
  const { source, selection } = await readContextSource(root, contextMarker, writableRoot);
  return selectFields(parseFrontmatter(source), selection)
    .map(({ name, type, value, original }) => ({ name, type, value, original }));
}

export async function resolveRenderedFrontmatterMarker(
  root: string,
  contextMarker: string,
  renderedText: string,
  fieldName?: string,
  tag = 'span',
  writableRoot = root,
): Promise<string> {
  const context = decodeMarker(contextMarker);
  const { source } = await readContextSource(root, contextMarker, writableRoot);
  if (!source.startsWith('---') || source.indexOf('\n---', 3) < 0) {
    throw new FrontmatterEditError('The current content file has no editable frontmatter.', 400);
  }
  const fields = parseFrontmatter(source);
  const candidates = fieldName
    ? fields.filter((field) => field.name === fieldName)
    : fields;
  if (fieldName && candidates.length === 0) {
    throw new FrontmatterEditError(`The ${fieldName} frontmatter field was not found.`, 400);
  }
  const matches = candidates.filter((field) => frontmatterFieldContains(field, renderedText));
  if (matches.length === 0) {
    const subject = fieldName ? `The rendered ${fieldName}` : 'This rendered text';
    throw new FrontmatterEditError(`${subject} does not match the current content file.`, 400);
  }
  if (matches.length > 1) {
    throw new FrontmatterEditError('More than one frontmatter field matches this rendered text.', 400);
  }
  const field = matches[0];
  return encodeMarker({
    ...createMarker(context.file, field.start, field.end, field.original, 'frontmatter', tag),
    field: field.name,
  });
}

export async function updateFrontmatterFields(
  root: string,
  contextMarker: string,
  changes: Record<string, FrontmatterChange>,
  writableRoot = root,
): Promise<void> {
  const { file, selection } = await resolveContextFile(root, contextMarker, writableRoot);
  await mutateTextFile(file, (source) => {
    const fields = selectFields(parseFrontmatter(source), selection);
    const fieldsByName = new Map(fields.map((field) => [field.name, field]));
    for (const [name, change] of Object.entries(changes)) {
      const field = fieldsByName.get(name);
      if (!field) throw new FrontmatterEditError(`The ${name} frontmatter field does not exist.`, 400);
      if (field.original !== change.original) {
        throw new FrontmatterEditError(
          `The ${name} frontmatter field changed on disk. Close and reopen the frontmatter editor before saving again.`,
          409,
        );
      }
    }

    let updated = source;
    const replacements = Object.entries(changes)
      .map(([name, change]) => ({ field: fieldsByName.get(name)!, value: change.value }))
      .sort((left, right) => right.field.start - left.field.start);
    for (const { field, value } of replacements) {
      const replacement = serializeValue(field, value);
      updated = updated.slice(0, field.start) + replacement + updated.slice(field.end);
    }
    return { source: updated, result: undefined };
  });
}

async function readContextSource(
  root: string,
  token: string,
  writableRoot: string,
): Promise<{ file: string; source: string; selection?: Set<string> }> {
  const target = await resolveContextFile(root, token, writableRoot);
  return { ...target, source: await readFile(target.file, 'utf8') };
}

function frontmatterTarget(token: string): { source: string; selection?: Set<string> } {
  if (!token.startsWith('frontmatter:')) return { source: decodeMarker(token).file };
  const params = new URLSearchParams(token.slice('frontmatter:'.length));
  const fields = params.getAll('field');
  if (fields.length === 0 || fields.some((name) => !/^[A-Za-z_][\w-]*$/.test(name))) {
    throw new FrontmatterEditError('This element does not name valid frontmatter fields.', 400);
  }
  const source = params.get('source');
  const marker = params.get('marker');
  if (!source && !marker) throw new FrontmatterEditError('This element has no Markdown source file.', 400);
  return { source: source || decodeMarker(marker!).file, selection: new Set(fields) };
}

function selectFields(fields: ParsedField[], names: Set<string> | undefined): ParsedField[] {
  return names ? fields.filter((field) => names.has(field.name)) : fields;
}

async function resolveContextFile(root: string, token: string, writableRoot: string): Promise<{ file: string; selection?: Set<string> }> {
  const { source, selection } = frontmatterTarget(token);
  const [rootPath, writableRootPath] = await Promise.all([realpath(root), realpath(writableRoot)]);
  const candidate = path.resolve(rootPath, source);
  if (!isInsideProjectRoot(rootPath, candidate)) {
    throw new FrontmatterEditError('The requested file is outside the Astro project root.', 403);
  }
  if (!isInsideProjectRoot(writableRootPath, candidate)) {
    throw new FrontmatterEditError('Frontmatter edits are limited to the configured Astro source directory.', 403);
  }
  const file = await realpath(candidate);
  if (!isInsideProjectRoot(rootPath, file)) {
    throw new FrontmatterEditError('The requested file is outside the Astro project root.', 403);
  }
  if (!isInsideProjectRoot(writableRootPath, file)) {
    throw new FrontmatterEditError('Frontmatter edits are limited to the configured Astro source directory.', 403);
  }
  if (!['.md', '.mdx'].includes(path.extname(file).toLowerCase())) {
    throw new FrontmatterEditError('This source file has no editable frontmatter.', 400);
  }
  return { file, selection };
}

function parseFrontmatter(source: string): ParsedField[] {
  const end = source.indexOf('\n---', 3);
  if (!source.startsWith('---') || end < 0) throw new FrontmatterEditError('The content file has no frontmatter.', 400);
  const frontmatter = source.slice(0, end);
  const fields: ParsedField[] = [];
  const pattern = /^([A-Za-z_][\w-]*):[ \t]*(.+?)[ \t]*$/gm;
  for (const match of frontmatter.matchAll(pattern)) {
    const original = match[2].trim();
    if (!original || original === '|' || original === '>') continue;
    const start = match.index + match[0].indexOf(match[2]) + match[2].indexOf(original);
    const parsed = parseValue(original);
    if (!parsed) continue;
    fields.push({
      name: match[1],
      type: parsed.type,
      value: parsed.value,
      start,
      end: start + original.length,
      original,
    });
  }
  return fields;
}

function frontmatterFieldContains(field: ParsedField, renderedText: string): boolean {
  const value = renderedText.trim();
  if (field.type === 'list') {
    return String(field.value).split(', ').includes(value);
  }
  return String(field.value).trim() === value;
}

function parseValue(original: string): Pick<FrontmatterField, 'type' | 'value'> | undefined {
  if (original === 'true' || original === 'false') {
    return { type: 'boolean', value: original === 'true' };
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(original)) return { type: 'date', value: original };
  if (/^-?\d+(?:\.\d+)?$/.test(original)) return { type: 'number', value: original };
  if (original.startsWith('[') && original.endsWith(']')) {
    const document = parseDocument(original);
    if (document.errors.length || document.warnings.length || !isSeq(document.contents)) return undefined;
    const items: string[] = [];
    for (const item of document.contents.items) {
      if (!isScalar(item) || typeof item.value !== 'string' || !item.value
        || item.value.trim() !== item.value || item.value.includes(',')) return undefined;
      items.push(item.value);
    }
    return { type: 'list', value: items.join(', ') };
  }
  if (original.startsWith('"') && original.endsWith('"')) {
    try {
      return { type: 'string', value: JSON.parse(original) as string };
    } catch {
      return { type: 'string', value: original.slice(1, -1) };
    }
  }
  if (original.startsWith("'") && original.endsWith("'")) {
    return { type: 'string', value: original.slice(1, -1).replace(/''/g, "'") };
  }
  return { type: 'string', value: original };
}

function serializeValue(field: ParsedField, value: string | boolean): string {
  if (field.type === 'boolean') return value === true || value === 'true' ? 'true' : 'false';
  const text = String(value).trim();
  if (field.type === 'list') {
    return JSON.stringify(text.split(',').map((item) => item.trim()).filter(Boolean));
  }
  if (field.type === 'number') {
    if (!/^-?\d+(?:\.\d+)?$/.test(text)) {
      throw new FrontmatterEditError(`${field.name} must be a number.`, 400);
    }
    return text;
  }
  if (field.type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      throw new FrontmatterEditError(`${field.name} must use YYYY-MM-DD.`, 400);
    }
    return text;
  }
  if (field.original.startsWith("'") && field.original.endsWith("'")) {
    return `'${text.replace(/'/g, "''")}'`;
  }
  if (field.original.startsWith('"') && field.original.endsWith('"')) return JSON.stringify(text);
  return /^[\p{L}\p{N}][^:#\[\]{},&*!|>'"%@`]*$/u.test(text) ? text : JSON.stringify(text);
}
