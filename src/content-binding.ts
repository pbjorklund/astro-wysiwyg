import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parseTree, type Node, type ParseError } from 'jsonc-parser';
import { FrontmatterEditError, type FrontmatterChange, type FrontmatterField } from './frontmatter.ts';
import { validateIframeTitle, validateIframeUrl } from './iframe-rules.ts';
import { isInsideProjectRoot } from './project-path.ts';
import { mutateTextFile } from './source-file.ts';

export interface ContentBinding {
  file: string;
  /** Return a validation message to reject the proposed JSON document without writing it. */
  validate?: (document: unknown) => string | void;
  fields: readonly {
    label: string;
    path: readonly (string | number)[];
    kind: 'text' | 'link' | 'media' | 'route-path' | 'iframe-url' | 'iframe-title';
  }[];
}

export function selectContentBinding(
  bindings: Readonly<Record<string, ContentBinding>>,
  context: string,
): ContentBinding {
  const id = context.slice('content:'.length);
  if (!Object.hasOwn(bindings, id)) throw new FrontmatterEditError('This content binding is not registered.', 404);
  return bindings[id];
}

export async function readContentBinding(root: string, sourceRoot: string, binding: ContentBinding): Promise<FrontmatterField[]> {
  const file = await resolveBindingFile(root, sourceRoot, binding.file);
  return [...resolveFields(await readFile(file, 'utf8'), binding).values()]
    .map(({ field, kind }) => kind === 'text' ? { ...field, multiline: true } : field);
}

export async function updateContentBinding(
  root: string,
  sourceRoot: string,
  binding: ContentBinding,
  changes: Record<string, FrontmatterChange>,
  iframeOrigins: readonly string[] = [],
): Promise<void> {
  const file = await resolveBindingFile(root, sourceRoot, binding.file);
  await mutateTextFile(file, (source) => {
    const fields = resolveFields(source, binding);
    const replacements = Object.entries(changes).map(([label, change]) => {
      const target = fields.get(label);
      if (!target) throw new FrontmatterEditError('This field is not part of the content binding.', 400);
      if (change.original !== target.field.original) {
        throw new FrontmatterEditError(`The ${label} field changed on disk. Reopen the editor before saving again.`, 409);
      }
      if (typeof change.value !== 'string') throw new FrontmatterEditError('Bound content requires a text value.', 400);
      const value = validateValue(change.value, target.kind, iframeOrigins);
      return { node: target.node, replacement: JSON.stringify(value) };
    }).sort((left, right) => right.node.offset - left.node.offset);
    for (const { node, replacement } of replacements) {
      source = source.slice(0, node.offset) + replacement + source.slice(node.offset + node.length);
    }
    if (binding.validate) {
      const error = binding.validate(JSON.parse(source));
      if (error) throw new FrontmatterEditError(error, 400);
    }
    return { source, result: undefined };
  });
}

async function resolveBindingFile(root: string, sourceRoot: string, relative: string): Promise<string> {
  const [rootPath, sourcePath] = await Promise.all([realpath(root), realpath(sourceRoot)]);
  const candidate = path.resolve(rootPath, relative);
  const isAllowed = (file: string): boolean => path.extname(file) === '.json'
    && isInsideProjectRoot(rootPath, file) && isInsideProjectRoot(sourcePath, file);
  if (path.isAbsolute(relative) || !isAllowed(candidate)) {
    throw new FrontmatterEditError('Content bindings must point to a JSON file in the configured Astro source directory.', 403);
  }
  const file = await realpath(candidate);
  if (!isAllowed(file)) throw new FrontmatterEditError('The bound JSON file is outside the allowed source directory.', 403);
  return file;
}

function resolveFields(source: string, binding: ContentBinding) {
  const errors: ParseError[] = [];
  const tree = parseTree(source, errors, { disallowComments: true });
  if (!tree || errors.length) throw new FrontmatterEditError('The bound file is not valid JSON.', 400);
  const seenOffsets = new Set<number>();
  const fields = new Map<string, { field: FrontmatterField; kind: ContentBinding['fields'][number]['kind']; node: Node }>();
  for (const { label, path: segments, kind } of binding.fields) {
    const node = resolveNode(tree, segments);
    if (node?.type !== 'string') throw new FrontmatterEditError(`The ${label} binding must point to one existing JSON string.`, 400);
    if (fields.has(label) || seenOffsets.has(node.offset)) {
      throw new FrontmatterEditError('Each field in a content binding needs a distinct label and source value.', 400);
    }
    seenOffsets.add(node.offset);
    fields.set(label, {
      field: { name: label, type: 'string', value: node.value as string, original: source.slice(node.offset, node.offset + node.length) },
      kind,
      node,
    });
  }
  return fields;
}

function resolveNode(node: Node | undefined, segments: ContentBinding['fields'][number]['path']): Node | undefined {
  for (const segment of segments) {
    if (typeof segment === 'number' && node?.type === 'array') node = node.children![segment];
    else if (typeof segment === 'string' && node?.type === 'object') {
      const matches = node.children!.filter((property) => property.children![0].value === segment);
      node = matches.length === 1 ? matches[0].children![1] : undefined;
    } else return undefined;
  }
  return node;
}

function validateValue(value: string, kind: ContentBinding['fields'][number]['kind'], iframeOrigins: readonly string[]): string {
  if (kind === 'text') return value;
  if (kind === 'route-path') {
    if (value !== value.trim() || !/^\/(?:[A-Za-z0-9_~-]+\/)*$/.test(value)) {
      throw new FrontmatterEditError('Use a root-relative route ending with a slash, without a query or fragment.', 400);
    }
    return value;
  }
  if (kind === 'iframe-title') return validateIframeTitle(value);
  // Data-backed frames keep their own markup, so the editor cannot verify a same-origin sandbox.
  if (kind === 'iframe-url') return validateIframeUrl(value, iframeOrigins.filter(origin => origin !== 'self'));
  return validateContentReference(value, kind);
}

export function validateContentReference(value: string, kind: 'link' | 'media'): string {
  const url = URL.parse(value, 'https://astro-wysiwyg.invalid');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Reject characters the URL parser may silently strip.
  if (!value || /[\x00-\x20\x7f\\]/.test(value) || value.startsWith('//') || !url || url.username || url.password
    || (url.protocol !== 'https:' && !(kind === 'link' && ['http:', 'mailto:', 'tel:'].includes(url.protocol)))) {
    throw new FrontmatterEditError('Use a relative path or an approved web URL for this field.', 400);
  }
  return value;
}
