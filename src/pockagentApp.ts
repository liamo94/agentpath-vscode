import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import { connect } from 'net';
import * as os from 'os';
import { AskRequest, LineReader, socketFromScript } from './pockagent';

export interface AskHandlers {
  onChat(id: string): void;
  onText(text: string): void;
  /** A tool is waiting for the user to allow it in pockagent. */
  onWaiting(tool: string): void;
}

export interface AskResult {
  cost: number | null;
}

/** Thrown when there's no socket to talk to, with what to do about it. */
export class NotRunningError extends Error {}

const OFF =
  'pockagent isn’t running, or its command-line tool is off. Turn it on in pockagent: Settings → General → Command-line tool.';

/** The socket named in the installed `pockagent` command, `~` expanded. */
export async function findSocket(command: string): Promise<string> {
  const script = await fs.readFile(command.replace(/^~(?=$|\/)/, os.homedir()), 'utf8').catch(() => undefined);
  const socket = script === undefined ? undefined : socketFromScript(script);
  if (!socket) {
    throw new NotRunningError(OFF);
  }
  return socket;
}

/**
 * Asks pockagent over its command-line tool's socket, as `pockagent ask` does: one JSON request
 * line, then JSON lines back with the chat, the reply as it's written, and the end. Aborting
 * closes our end, which stops the reply in the app.
 */
export function ask(socket: string, request: AskRequest, handlers: AskHandlers, signal?: AbortSignal): Promise<AskResult> {
  return new Promise((resolve, reject) => {
    const connection = connect(socket);
    const reader = new LineReader();
    let settled = false;
    const finish = (error: Error | undefined, result?: AskResult) => {
      if (settled) {
        return;
      }
      settled = true;
      signal?.removeEventListener('abort', abort);
      connection.destroy();
      if (error) {
        reject(error);
      } else {
        resolve(result!);
      }
    };
    const abort = () => finish(new Error('Stopped.'));
    signal?.addEventListener('abort', abort);
    if (signal?.aborted) {
      return abort();
    }

    connection.setEncoding('utf8');
    connection.on('connect', () => connection.write(`${JSON.stringify(request)}\n`));
    connection.on('error', (error: NodeJS.ErrnoException) =>
      finish(error.code === 'ENOENT' || error.code === 'ECONNREFUSED' ? new NotRunningError(OFF) : error),
    );
    connection.on('data', (chunk: string) => {
      let lines;
      try {
        lines = reader.push(chunk);
      } catch {
        return finish(new Error('pockagent sent something Agent Path doesn’t understand. Is it up to date?'));
      }
      for (const line of lines) {
        if (line.type === 'chat') {
          handlers.onChat(line.id);
        } else if (line.type === 'text') {
          handlers.onText(line.text);
        } else if (line.type === 'waiting') {
          handlers.onWaiting(line.tool);
        } else if (line.type === 'error') {
          return finish(new Error(line.message));
        } else if (line.type === 'done') {
          return finish(undefined, { cost: line.usage?.cost ?? null });
        }
      }
    });
    connection.on('close', () => finish(new Error('pockagent closed the connection before the reply finished.')));
  });
}

/**
 * Opens pockagent:// links with macOS's `open`, by its full path so nothing else on PATH stands in
 * for it. VS Code's openExternal re-encodes a Uri's query, and could turn a `+` in the text into a
 * space; `open` takes the link exactly as written. The integration tests swap `open` out.
 */
export const linkOpener = {
  open: (link: string): Promise<void> =>
    new Promise((resolve, reject) => execFile('/usr/bin/open', [link], (error) => (error ? reject(error) : resolve()))),
};

export function openPockagentLink(link: string): Promise<void> {
  return linkOpener.open(link);
}
