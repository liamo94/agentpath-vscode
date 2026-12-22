import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createServer, Server } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { editorLink, parseEditorLink } from '../editorLink';
import { askLink, chatLink, LineReader, pockagentMention, socketFromScript } from '../pockagent';
import { ask, findSocket, NotRunningError } from '../pockagentApp';

describe('pockagentMention', () => {
  it('writes lines after a colon, with a dash for a range', () => {
    assert.equal(pockagentMention('src/app.ts', { start: 14, end: 16 }), '@src/app.ts:14-16');
    assert.equal(pockagentMention('src/app.ts', { start: 14, end: 14 }), '@src/app.ts:14');
    assert.equal(pockagentMention('/Users/me/app/x.py', { start: 3, end: 9 }), '@/Users/me/app/x.py:3-9');
  });

  it('puts the lines inside the quotes of a path with a space', () => {
    assert.equal(pockagentMention('docs/release notes.md', { start: 3, end: 8 }), '@"docs/release notes.md:3-8"');
    assert.equal(pockagentMention('docs/release notes.md'), '@"docs/release notes.md"');
  });

  it('makes a bare file name without lines one pockagent spots', () => {
    assert.equal(pockagentMention('README.md'), '@./README.md');
    assert.equal(pockagentMention('README.md', { start: 1, end: 2 }), '@README.md:1-2');
    assert.equal(pockagentMention('src/auth/'), '@src/auth/');
    assert.equal(pockagentMention('./'), '@./');
  });
});

describe('askLink', () => {
  it('encodes the text so pockagent reads it back exactly', () => {
    const text = '@src/a b.ts:1-2\nWhy is a + b & c 100%?';
    const link = askLink({ text, folder: '/Users/me/my app', model: 'anthropic/claude-sonnet-5-5' });
    assert.match(link, /^pockagent:\/\/ask\?/);
    assert.doesNotMatch(link, /[ +]/);
    const params = new URL(link).searchParams;
    assert.equal(params.get('q'), text);
    assert.equal(params.get('folder'), '/Users/me/my app');
    assert.equal(params.get('model'), 'anthropic/claude-sonnet-5-5');
  });

  it('leaves out what is not given', () => {
    assert.equal(askLink({ text: 'hi' }), 'pockagent://ask?q=hi');
  });

  it('links a chat', () => {
    assert.equal(chatLink('abc-123'), 'pockagent://chat/abc-123');
  });
});

describe('socketFromScript', () => {
  it('reads the socket from the installed command, undoing shell quoting', () => {
    const script = [
      '#!/bin/sh',
      "POCKAGENT_SOCKET='/var/folders/x/it'\\''s.sock' ELECTRON_RUN_AS_NODE=1 exec '/Applications/pockagent.app/node' 'cli.js' \"$@\"",
    ].join('\n');
    assert.equal(socketFromScript(script), "/var/folders/x/it's.sock");
    assert.equal(socketFromScript('#!/bin/sh\necho hi'), undefined);
  });
});

describe('LineReader', () => {
  it('waits for whole lines across chunks', () => {
    const reader = new LineReader();
    assert.deepEqual(reader.push('{"type":"chat","id":"a"}\n{"type":"te'), [{ type: 'chat', id: 'a' }]);
    assert.deepEqual(reader.push('xt","text":"hi"}\n'), [{ type: 'text', text: 'hi' }]);
  });
});

describe('editorLink', () => {
  // VS Code decodes the query before the handler sees it, so the tests parse what it would hand over.
  const handed = (link: string) => decodeURIComponent(link.slice(link.indexOf('?') + 1));

  it('round-trips a path and lines', () => {
    const link = editorLink('vscode', '/Users/me/my app/x.ts', { start: 14, end: 16 });
    assert.equal(link, 'vscode://liamoco.agent-path/open?lines=14-16&path=/Users/me/my%20app/x.ts');
    assert.deepEqual(parseEditorLink(handed(link)), { path: '/Users/me/my app/x.ts', range: { start: 14, end: 16 } });
  });

  it('keeps a path with &, =, + and % whole', () => {
    const path = '/Users/me/R&D/a+b=c 100%.ts';
    assert.deepEqual(parseEditorLink(handed(editorLink('cursor', path, { start: 3, end: 3 }))), {
      path,
      range: { start: 3, end: 3 },
    });
    assert.deepEqual(parseEditorLink(handed(editorLink('vscode', path))), { path });
  });

  it('takes a single line, a reversed range, or none', () => {
    assert.deepEqual(parseEditorLink('line=7&path=a.ts'), { path: 'a.ts', range: { start: 7, end: 7 } });
    assert.deepEqual(parseEditorLink('lines=9-3&path=a.ts'), { path: 'a.ts', range: { start: 3, end: 9 } });
    assert.deepEqual(parseEditorLink('lines=0&path=a.ts'), { path: 'a.ts' });
    assert.deepEqual(parseEditorLink('lines=x&path=a.ts'), { path: 'a.ts' });
    assert.equal(parseEditorLink('lines=3'), undefined);
  });
});

describe('ask', () => {
  let dir: string;
  let server: Server;
  let socket: string;
  let received: unknown;

  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentpath-'));
    socket = path.join(dir, 's.sock');
    // Stands in for pockagent's app: reads one request line, answers as its socket does.
    server = createServer((connection) => {
      let read = '';
      connection.on('data', (chunk) => {
        read += chunk.toString();
        if (!read.includes('\n')) {
          return;
        }
        received = JSON.parse(read.slice(0, read.indexOf('\n')));
        const lines = [
          { type: 'chat', id: 'chat-1' },
          { type: 'text', text: 'Hel' },
          { type: 'text', text: 'lo' },
          { type: 'done', usage: { inputTokens: 1, outputTokens: 2, cost: 0.01 } },
        ];
        // Split mid-line, as a socket may.
        const all = lines.map((l) => JSON.stringify(l) + '\n').join('');
        connection.write(all.slice(0, 20));
        setTimeout(() => connection.end(all.slice(20)), 5);
      });
    });
    await new Promise<void>((resolve) => server.listen(socket, resolve));
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('sends the request and streams the reply', async () => {
    let chat = '';
    let text = '';
    const result = await ask(
      socket,
      { command: 'ask', text: 'Why?', piped: '@a.ts:1-2' },
      { onChat: (id) => (chat = id), onText: (t) => (text += t), onWaiting: () => {} },
    );
    assert.deepEqual(received, { command: 'ask', text: 'Why?', piped: '@a.ts:1-2' });
    assert.equal(chat, 'chat-1');
    assert.equal(text, 'Hello');
    assert.equal(result.cost, 0.01);
  });

  it('says pockagent is not running when there is no socket', async () => {
    await assert.rejects(
      ask(path.join(dir, 'missing.sock'), { command: 'ask', text: 'x' }, { onChat() {}, onText() {}, onWaiting() {} }),
      NotRunningError,
    );
  });

  it('finds the socket from the command, or says the tool is off', async () => {
    const command = path.join(dir, 'pockagent');
    await fs.writeFile(command, `#!/bin/sh\nPOCKAGENT_SOCKET='${socket}' exec node cli.js "$@"\n`);
    assert.equal(await findSocket(command), socket);
    await assert.rejects(findSocket(path.join(dir, 'nope')), NotRunningError);
  });
});
