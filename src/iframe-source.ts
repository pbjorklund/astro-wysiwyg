import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes } from 'parse5';

export const IFRAME_SOURCE_CONTEXT = 'iframe-source:';

interface SourceAttribute {
  value: string;
  raw: string;
  start: number;
  end: number;
}

export interface IframeSource {
  start: number;
  end: number;
  src: SourceAttribute;
  title: SourceAttribute;
}

/** Locate static external frames without normalizing their original HTML. */
export function findExternalIframeSources(html: string): IframeSource[] {
  if (!/<iframe\b/i.test(html)) return [];
  let ambiguous = false;
  const tree = parseFragment(html, {
    sourceCodeLocationInfo: true,
    onParseError: ({ code }) => { if (code === 'duplicate-attribute') ambiguous = true; },
  });
  if (ambiguous) return [];
  const frames: IframeSource[] = [];
  visit(tree);
  return frames;

  function visit(node: DefaultTreeAdapterTypes.Node): void {
    if (defaultTreeAdapter.isElementNode(node) && node.tagName === 'iframe') {
      const location = node.sourceCodeLocation;
      if (!location?.endTag || node.attrs.some(({ name }) => name === 'srcdoc')
        || node.childNodes.some(child => !defaultTreeAdapter.isTextNode(child) || child.value.trim())) return;
      const src = attribute(node, 'src');
      const title = attribute(node, 'title');
      const url = src && URL.parse(src.value);
      if (!src || !title || !url || url.protocol !== 'https:' || url.username || url.password) return;
      frames.push({ start: location.startOffset, end: location.endOffset, src, title });
      return;
    }
    if ('childNodes' in node) for (const child of node.childNodes) visit(child);
  }

  function attribute(node: DefaultTreeAdapterTypes.Element, name: 'src' | 'title'): SourceAttribute | undefined {
    const value = node.attrs.find(attr => attr.name === name)?.value;
    const location = node.sourceCodeLocation?.attrs?.[name];
    if (value === undefined || !location) return undefined;
    const original = html.slice(location.startOffset, location.endOffset);
    const match = /^([a-z]+\s*=\s*)(["'])([\s\S]*)\2$/i.exec(original);
    if (!match || /[{}]/.test(match[3])) return undefined;
    return { value, raw: match[3], start: location.startOffset + match[1].length + 1, end: location.endOffset - 1 };
  }
}