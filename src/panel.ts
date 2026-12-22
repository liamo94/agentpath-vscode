import * as vscode from 'vscode';
import { chatLink } from './pockagent';
import { ask, findSocket, openPockagentLink } from './pockagentApp';

/** What a question is asked about: shown above it, and attached to it as a text file. */
export interface AskContext {
  /** A short name for it, such as `@src/auth/session.ts:14-16`. */
  label: string;
  /** The references, code and problems, attached as a text file. */
  text: string;
}

export interface AskSettings {
  /** The installed `pockagent` command, whose script names the socket. */
  command: string;
  /** `provider/model`, or empty for pockagent's default. */
  model: string;
}

interface Turn {
  question: string;
  label?: string;
  reply: string;
  status: 'asking' | 'waiting' | 'done' | 'stopped' | 'failed';
  note?: string;
}

/** How often a streaming reply is drawn again, in milliseconds. */
const RENDER_EVERY = 120;

/**
 * Ask pockagent without leaving the editor: the reply streams into a panel beside the code, and
 * follow-ups carry on the same chat, which is in pockagent's history like any other.
 */
export class AskPanel {
  private static current: AskPanel | undefined;

  private turns: Turn[] = [];
  private chat: string | undefined;
  private running: AbortController | undefined;
  private renderTimer: NodeJS.Timeout | undefined;
  /** A render is posting, and another was asked for meanwhile. */
  private rendering = false;
  private dirty = false;
  private disposed = false;

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private settings: AskSettings,
  ) {
    panel.webview.html = this.html();
    panel.onDidDispose(() => {
      this.disposed = true;
      clearTimeout(this.renderTimer);
      this.running?.abort();
      AskPanel.current = undefined;
    });
    panel.webview.onDidReceiveMessage((message: { type: string; text?: string }) => {
      // One reply at a time: a follow-up sent mid-reply would stop it, and before pockagent names
      // the chat it would start a new one without the code.
      if (message.type === 'followUp' && message.text?.trim() && !this.running) {
        void this.ask(message.text.trim());
      } else if (message.type === 'stop') {
        this.running?.abort();
      } else if (message.type === 'open') {
        openPockagentLink(this.chat ? chatLink(this.chat) : 'pockagent://ask').catch(() =>
          vscode.window.showWarningMessage('Agent Path: couldn’t open pockagent. Is it installed?'),
        );
      } else if (message.type === 'copy') {
        const last = [...this.turns].reverse().find((t) => t.reply);
        if (last) {
          void vscode.env.clipboard.writeText(last.reply);
          vscode.window.setStatusBarMessage('$(clippy) Copied pockagent’s reply', 3000);
        }
      } else if (message.type === 'ready') {
        void this.render();
      }
    });
  }

  /** Starts a new chat in the panel, opening it beside the editor if it isn't open. */
  static start(question: string, context: AskContext, settings: AskSettings): void {
    if (AskPanel.current) {
      AskPanel.current.running?.abort();
      AskPanel.current.panel.reveal(vscode.ViewColumn.Beside, true);
    } else {
      const panel = vscode.window.createWebviewPanel(
        'agentPath.pockagent',
        'pockagent',
        { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
      );
      AskPanel.current = new AskPanel(panel, settings);
    }
    const current = AskPanel.current;
    current.settings = settings;
    current.turns = [];
    current.chat = undefined;
    void current.ask(question, context);
  }

  private async ask(question: string, context?: AskContext): Promise<void> {
    this.running?.abort();
    const running = new AbortController();
    this.running = running;
    const turn: Turn = { question, label: context?.label, reply: '', status: 'asking' };
    this.turns.push(turn);
    this.scheduleRender();
    try {
      const socket = await findSocket(this.settings.command);
      const result = await ask(
        socket,
        {
          command: 'ask',
          text: question,
          ...(context && { piped: context.text }),
          ...(this.settings.model && { model: this.settings.model }),
          ...(this.chat && { chat: this.chat }),
        },
        {
          onChat: (id) => (this.chat = id),
          onText: (text) => {
            turn.reply += text;
            turn.status = 'asking';
            this.scheduleRender();
          },
          onWaiting: (tool) => {
            turn.status = 'waiting';
            turn.note = `Waiting for you in pockagent: ${tool}`;
            this.scheduleRender();
          },
        },
        running.signal,
      );
      turn.status = 'done';
      turn.note = result.cost !== null && result.cost > 0 ? `$${result.cost.toFixed(4)}` : undefined;
    } catch (error) {
      turn.status = running.signal.aborted ? 'stopped' : 'failed';
      turn.note = running.signal.aborted ? 'Stopped.' : (error as Error).message;
    } finally {
      if (this.running === running) {
        this.running = undefined;
      }
      this.scheduleRender();
    }
  }

  private scheduleRender(): void {
    if (this.disposed) {
      return;
    }
    this.renderTimer ??= setTimeout(() => {
      this.renderTimer = undefined;
      void this.render();
    }, RENDER_EVERY);
  }

  /** Draws every turn. Renders don't overlap, so a slow one can't post over a newer one. */
  private async render(): Promise<void> {
    if (this.rendering) {
      this.dirty = true;
      return;
    }
    this.rendering = true;
    try {
      do {
        this.dirty = false;
        const turns = await Promise.all(
          this.turns.map(async (t) => ({
            question: t.question,
            label: t.label ?? '',
            reply: t.reply ? await markdown(t.reply) : '',
            status: t.status,
            note: t.note ?? '',
          })),
        );
        if (this.disposed) {
          return;
        }
        await this.panel.webview.postMessage({ type: 'render', turns, busy: this.running !== undefined });
      } while (this.dirty && !this.disposed);
    } finally {
      this.rendering = false;
    }
  }

  private html(): string {
    const nonce = [...Array(32)].map(() => Math.floor(Math.random() * 36).toString(36)).join('');
    const csp = [
      "default-src 'none'",
      // No 'unsafe-inline': a reply's raw HTML can't restyle the panel or lay a fake button over it.
      `style-src 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${this.panel.webview.cspSource} data:`,
    ].join('; ');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 16px 120px; line-height: 1.5; }
  .turn { border-bottom: 1px solid var(--vscode-panel-border); padding: 12px 0; }
  .question { font-weight: 600; white-space: pre-wrap; }
  .label { font-family: var(--vscode-editor-font-family); font-size: 0.9em; color: var(--vscode-textLink-foreground); margin-bottom: 4px; }
  .note { color: var(--vscode-descriptionForeground); font-size: 0.9em; margin-top: 6px; }
  .failed .note { color: var(--vscode-errorForeground); }
  .reply pre { background: var(--vscode-textCodeBlock-background); padding: 8px; overflow-x: auto; border-radius: 4px; }
  .reply code { font-family: var(--vscode-editor-font-family); }
  .reply table { border-collapse: collapse; }
  .reply th, .reply td { border: 1px solid var(--vscode-panel-border); padding: 2px 6px; }
  footer { position: fixed; bottom: 0; left: 0; right: 0; padding: 8px 16px; background: var(--vscode-editor-background); border-top: 1px solid var(--vscode-panel-border); }
  textarea { width: 100%; box-sizing: border-box; resize: vertical; min-height: 2.5em; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, transparent); padding: 4px 6px; }
  textarea:focus { outline: 1px solid var(--vscode-focusBorder); }
  .buttons { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
  button { font: inherit; padding: 3px 10px; border: none; border-radius: 2px; cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button[hidden] { display: none; }
  button:disabled { opacity: 0.5; cursor: default; }
</style>
</head>
<body>
<main id="turns"></main>
<footer>
  <textarea id="input" rows="2" placeholder="Follow up… (Enter to send, Shift+Enter for a new line)"></textarea>
  <div class="buttons">
    <button id="send" class="primary">Send</button>
    <button id="stop" hidden>Stop</button>
    <button id="copy">Copy reply</button>
    <button id="open">Open in pockagent</button>
  </div>
</footer>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const input = document.getElementById('input');
  const main = document.getElementById('turns');
  const stop = document.getElementById('stop');
  const sendButton = document.getElementById('send');
  let busy = true;
  const send = () => {
    if (busy || !input.value.trim()) return;
    vscode.postMessage({ type: 'followUp', text: input.value });
    input.value = '';
  };
  document.getElementById('send').onclick = send;
  stop.onclick = () => vscode.postMessage({ type: 'stop' });
  document.getElementById('copy').onclick = () => vscode.postMessage({ type: 'copy' });
  document.getElementById('open').onclick = () => vscode.postMessage({ type: 'open' });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  const text = (tag, className, value) => {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = value;
    return el;
  };
  window.addEventListener('message', ({ data }) => {
    if (data.type !== 'render') return;
    const atBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 40;
    main.replaceChildren(...data.turns.map((t) => {
      const turn = document.createElement('section');
      turn.className = 'turn ' + t.status;
      if (t.label) turn.append(text('div', 'label', t.label));
      turn.append(text('div', 'question', t.question || 'About this code'));
      const reply = document.createElement('div');
      reply.className = 'reply';
      // VS Code's own Markdown renderer wrote this; the page's CSP keeps any script in it from running.
      reply.innerHTML = t.reply;
      turn.append(reply);
      const note = t.note || (t.status === 'asking' ? 'Asking pockagent…' : '');
      if (note) turn.append(text('div', 'note', note));
      return turn;
    }));
    busy = data.busy;
    stop.hidden = !busy;
    sendButton.disabled = busy;
    if (atBottom) window.scrollTo(0, document.body.scrollHeight);
  });
  vscode.postMessage({ type: 'ready' });
  input.focus();
</script>
</body>
</html>`;
  }
}

/** Renders Markdown with VS Code's built-in renderer, or as plain text if it isn't there. */
async function markdown(text: string): Promise<string> {
  try {
    const html = await vscode.commands.executeCommand<string>('markdown.api.render', text);
    if (typeof html === 'string') {
      return html;
    }
  } catch {
    // Fall through to plain text.
  }
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<pre style="white-space: pre-wrap">${escaped}</pre>`;
}
