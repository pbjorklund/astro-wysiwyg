import type { Link } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';

/** Keep authored Markdown byte-for-byte when only inline link destinations changed. */
export function preserveMarkdownLinkDestinations(original: string, rendered: string): string | undefined {
  if (!original.includes('](') || !rendered.includes('](')) return undefined;
  const before = compareLinks(original);
  const after = compareLinks(rendered);
  if (before.content !== after.content) return undefined;
  const changes: { start: number; end: number; destination: string }[] = [];
  for (const [index, link] of before.links.entries()) {
    const updated = after.links[index];
    if (link.url === updated.url) continue;
    const current = destinationRange(original, link);
    const next = destinationRange(rendered, updated);
    if (!current || !next) return undefined;
    changes.push({ ...current, destination: rendered.slice(next.start, next.end) });
  }
  if (!changes.length) return undefined;
  return changes.sort((a, b) => b.start - a.start).reduce((source, change) => (
    source.slice(0, change.start) + change.destination + source.slice(change.end)
  ), original);
}

function compareLinks(markdown: string): { content: string; links: Link[] } {
  const links: Link[] = [];
  const content = JSON.stringify(fromMarkdown(markdown), function (key, value) {
    if (key === 'position') return undefined;
    if (key === 'url' && this.type === 'link') {
      links.push(this);
      return '';
    }
    if (key === 'value' && this.type === 'text') return value.replace(/[ \t\r\n]+/g, ' ');
    return value;
  });
  return { content, links };
}

function destinationRange(source: string, link: Link): { start: number; end: number } | undefined {
  // Inline links from fromMarkdown always have offsets. A label's last child ends before `](`.
  const position = link.position!;
  const last = link.children.at(-1);
  const labelEnd = last ? last.position!.end.offset! : position.start.offset! + 1;
  const match = /^\]\([ \t\r\n]*(<(?:(?:\\[^\r\n])|[^>\\\r\n])*>|(?:(?:\\[^\r\n])|[^()<\\\s]|\([^()\\\s]*\))*)(?=[ \t\r\n)])/.exec(
    source.slice(labelEnd, position.end.offset),
  );
  if (!match) return undefined;
  const end = labelEnd + match[0].length;
  return { start: end - match[1].length, end };
}
