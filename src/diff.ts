import { LineRange } from './format';

/**
 * Keeps the file headers and the hunks of a unified diff that touch the given lines of the new file.
 * Returns '' when nothing matches. Without a range, every hunk is kept.
 */
export function hunksFor(diff: string, range?: LineRange): string {
  const lines = diff.replace(/\n$/, '').split('\n');
  const first = lines.findIndex((l) => l.startsWith('@@'));
  if (first === -1) {
    return '';
  }
  const headers = lines.slice(0, first).filter((l) => l.startsWith('--- ') || l.startsWith('+++ '));

  const hunks: string[][] = [];
  for (const line of lines.slice(first)) {
    if (line.startsWith('@@')) {
      hunks.push([line]);
    } else {
      hunks[hunks.length - 1].push(line);
    }
  }

  const kept = hunks.filter(([header]) => {
    if (!range) {
      return true;
    }
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(header);
    if (!match) {
      return false;
    }
    const start = Number(match[1]);
    const end = start + Math.max(Number(match[2] ?? 1), 1) - 1;
    return start <= range.end && end >= range.start;
  });

  return kept.length ? [...headers, ...kept.flat()].join('\n') : '';
}
