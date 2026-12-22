import type { LineRange } from './format';

/** The extension's id, `publisher.name`, which VS Code routes `<scheme>://liamoco.agent-path/…` links to. */
export const EXTENSION_ID = 'liamoco.agent-path';

/**
 * A link that opens the file in the editor with the lines selected, which `vscode://file/…` can't
 * do: it only moves the cursor to a line. `scheme` is the editor's own (`vscode`, `cursor`, …).
 * The path goes last: see parseEditorLink.
 */
export function editorLink(scheme: string, path: string, range?: LineRange): string {
  const lines = range ? `lines=${range.start === range.end ? range.start : `${range.start}-${range.end}`}&` : '';
  return `${scheme}://${EXTENSION_ID}/open?${lines}path=${encodeURIComponent(path).replace(/%2F/g, '/')}`;
}

/**
 * What an `/open` link asks for, or undefined when it names no path. Bad line numbers are ignored.
 *
 * VS Code hands the handler the query already decoded, so a path's own `&`, `=` or `+` can't be
 * told from the query's: `path` is last and takes everything after it, and nothing is decoded again.
 */
export function parseEditorLink(query: string): { path: string; range?: LineRange } | undefined {
  const at = /(?:^|&)path=/.exec(query);
  const path = at ? query.slice(at.index + at[0].length).trim() : '';
  if (!path) {
    return undefined;
  }
  const lines = /(?:^|&)lines?=(\d+)(?:-(\d+))?(?=&|$)/.exec(query.slice(0, at!.index));
  if (!lines) {
    return { path };
  }
  const a = Number(lines[1]);
  const b = lines[2] ? Number(lines[2]) : a;
  if (a < 1 || b < 1) {
    return { path };
  }
  return { path, range: { start: Math.min(a, b), end: Math.max(a, b) } };
}
