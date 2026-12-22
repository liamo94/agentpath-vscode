import type { LineRange } from './format';

/**
 * pockagent (https://pockagent.com) is a macOS menu bar app for asking models. These helpers write
 * what it reads: `@path:14-16` mentions, `pockagent://` links, and its command-line tool's socket.
 * Nothing here imports vscode, so it can be tested on its own.
 */

/** pockagent cuts the text of a link off past this many characters. */
export const MAX_LINK_TEXT = 20_000;

/**
 * A reference as pockagent's composer reads it: `@src/app.ts:14-16`, or `@"docs/my notes.md:3"`
 * when the path has a space (the lines go inside the quotes). pockagent only spots an unquoted
 * mention with a `/` in it, or a file name with lines after it, so a bare `@README.md` is written
 * `@./README.md`.
 */
export function pockagentMention(path: string, range?: LineRange): string {
  const lines = range ? `:${range.start === range.end ? range.start : `${range.start}-${range.end}`}` : '';
  if (/\s/.test(path)) {
    return `@"${path}${lines}"`;
  }
  const spotted = path.includes('/') || path.includes('\\') || path.startsWith('~') || lines !== '';
  return `@${spotted ? path : `./${path}`}${lines}`;
}

export interface AskLink {
  text: string;
  /** A folder to link the new chat to. pockagent only accepts one you've linked before. */
  folder?: string;
  /** `provider/model`. */
  model?: string;
}

/** `pockagent://ask?q=…`: a new chat with the text in its composer. pockagent never sends it by itself. */
export function askLink({ text, folder, model }: AskLink): string {
  const params = new URLSearchParams({ q: text });
  if (model) {
    params.set('model', model);
  }
  if (folder) {
    params.set('folder', folder);
  }
  // URLSearchParams writes spaces as `+`; pockagent reads `+` as a space too, but `%20` is unambiguous.
  return `pockagent://ask?${params.toString().replace(/\+/g, '%20')}`;
}

/** `pockagent://chat/<id>`: opens that chat. */
export function chatLink(id: string): string {
  return `pockagent://chat/${encodeURIComponent(id)}`;
}

/**
 * The socket pockagent's command-line tool talks to, read from the `pockagent` script its
 * Settings → General → Command-line tool installs: `POCKAGENT_SOCKET='…' … exec …`.
 */
export function socketFromScript(script: string): string | undefined {
  const match = /POCKAGENT_SOCKET='((?:[^']|'\\'')*)'/.exec(script);
  return match ? match[1].replace(/'\\''/g, "'") : undefined;
}

/** One line the socket sends back, as JSON. */
export type ReplyLine =
  | { type: 'chat'; id: string }
  | { type: 'text'; text: string }
  | { type: 'waiting'; tool: string }
  | { type: 'done'; usage: { inputTokens: number; outputTokens: number; cost: number | null } | null }
  | { type: 'error'; message: string };

export interface AskRequest {
  command: 'ask';
  /** The question. */
  text: string;
  /** Attached as a text file, as `… | pockagent ask` attaches what's piped in. */
  piped?: string;
  /** `provider/model`, or pockagent's default. */
  model?: string;
  /** A chat to carry on, or a new one. */
  chat?: string;
}

/** Splits what the socket sends into complete JSON lines, keeping a partial line for the next chunk. */
export class LineReader {
  private buffer = '';

  push(chunk: string): ReplyLine[] {
    this.buffer += chunk;
    const lines: ReplyLine[] = [];
    let at: number;
    while ((at = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (line) {
        lines.push(JSON.parse(line) as ReplyLine);
      }
    }
    return lines;
  }
}
