import * as assert from 'assert';
import { execFile } from 'child_process';
import { createServer, Server } from 'net';
import * as path from 'path';
import * as vscode from 'vscode';
import { linkOpener } from '../../pockagentApp';

/** Runs in the extension host of the VS Code that run.ts starts. */

const tests: [string, () => Promise<void>][] = [];
const test = (name: string, fn: () => Promise<void>) => tests.push([name, fn]);

const root = () => vscode.workspace.workspaceFolders![0].uri.fsPath;
const file = (name: string) => vscode.Uri.file(path.join(root(), name));
const config = () => vscode.workspace.getConfiguration('agentPath');
const set = (key: string, value: unknown) => config().update(key, value, vscode.ConfigurationTarget.Workspace);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, check: () => T | undefined | Promise<T | undefined>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value !== undefined && value !== false) {
      return value;
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Opens a file and selects whole lines, as Shift+↓ does: the cursor ends at the start of the next line. */
async function select(name: string, start: number, end: number): Promise<vscode.TextEditor> {
  const editor = await vscode.window.showTextDocument(file(name));
  editor.selection = new vscode.Selection(start - 1, 0, end, 0);
  return editor;
}

async function copied(command: string, ...args: unknown[]): Promise<string> {
  await vscode.env.clipboard.writeText('');
  await vscode.commands.executeCommand(command, ...args);
  return vscode.env.clipboard.readText();
}

/** The pockagent:// links the extension opened, oldest first. None reach the real pockagent. */
const links: string[] = [];
linkOpener.open = async (link) => {
  links.push(link);
};
const opened = async () => links;

async function lastOpened(before: number): Promise<URL> {
  await until('pockagent to be opened', () => links.length > before);
  return new URL(links[links.length - 1]);
}

/** Answers on the fake pockagent socket as pockagent's app does, and resolves to each request it gets. */
class FakePockagent {
  requests: Record<string, unknown>[] = [];
  private server: Server;

  constructor(reply: string[]) {
    this.server = createServer((connection) => {
      let read = '';
      connection.on('data', (chunk) => {
        read += chunk.toString();
        if (!read.includes('\n')) {
          return;
        }
        this.requests.push(JSON.parse(read.slice(0, read.indexOf('\n'))));
        const lines = [
          { type: 'chat', id: 'chat-1' },
          ...reply.map((text) => ({ type: 'text', text })),
          { type: 'done', usage: { inputTokens: 10, outputTokens: 20, cost: 0.0012 } },
        ];
        connection.end(lines.map((l) => JSON.stringify(l) + '\n').join(''));
      });
    });
  }

  listen(): Promise<void> {
    return new Promise((resolve) => this.server.listen(process.env.AGENTPATH_TEST_SOCKET!, resolve));
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

test('copies the default format', async () => {
  await select('src/auth/session.ts', 5, 7);
  assert.equal(await copied('agentPath.copy'), '@src/auth/session.ts lines 5-7');
});

test('the pockagent preset copies @path:lines, quoted pockagent’s way', async () => {
  await set('preset', 'pockagent');
  try {
    await select('src/auth/session.ts', 5, 7);
    assert.equal(await copied('agentPath.copy'), '@src/auth/session.ts:5-7');
    const editor = await vscode.window.showTextDocument(file('src/auth/session.ts'));
    editor.selection = new vscode.Selection(5, 9, 5, 16);
    assert.equal(await copied('agentPath.copy'), '@src/auth/session.ts:6');
    await select('docs/release notes.md', 1, 3);
    assert.equal(await copied('agentPath.copy'), '@"docs/release notes.md:1-3"');
    assert.equal(await copied('agentPath.copyFile', file('src/auth')), '@src/auth/');
    assert.equal(await copied('agentPath.copyFile', file('README.md')), '@./README.md');

    // A template set by hand wins over the preset.
    await set('format.multiLine', 'L{start}-{end} of {path}');
    await select('src/auth/session.ts', 5, 7);
    assert.equal(await copied('agentPath.copy'), 'L5-7 of src/auth/session.ts');
  } finally {
    await set('format.multiLine', undefined);
    await set('preset', undefined);
  }
});

test('the preset copies several selections one per line', async () => {
  await set('preset', 'pockagent');
  await set('multipleSelections', 'combined');
  try {
    const editor = await vscode.window.showTextDocument(file('src/auth/session.ts'));
    editor.selections = [new vscode.Selection(0, 0, 1, 5), new vscode.Selection(4, 0, 5, 3)];
    assert.equal(await copied('agentPath.copy'), '@src/auth/session.ts:1-2\n@src/auth/session.ts:5-6');
  } finally {
    await set('multipleSelections', undefined);
    await set('preset', undefined);
  }
});

test('Send to pockagent opens a new chat with absolute mentions, linked to the folder', async () => {
  await set('snippet.include', true);
  await set('symbol.include', true);
  try {
    const before = (await opened()).length;
    await select('src/auth/session.ts', 6, 6);
    await vscode.commands.executeCommand('agentPath.sendToPockagent');
    const link = await lastOpened(before);
    assert.equal(link.protocol, 'pockagent:');
    assert.equal(link.host, 'ask');
    assert.equal(link.searchParams.get('folder'), root());
    // The snippet is left out (pockagent attaches the lines); the symbol stays, if TypeScript answered in time.
    const q = link.searchParams.get('q')!;
    assert.match(q, new RegExp(`^@${root().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/src/auth/session\\.ts:6( \\(in isExpired\\))?\\n\\n$`));
  } finally {
    await set('snippet.include', undefined);
    await set('symbol.include', undefined);
  }
});

test('Send to pockagent from the explorer, a path with a space and a +', async () => {
  const before = (await opened()).length;
  await vscode.commands.executeCommand('agentPath.sendFileToPockagent', file('R&D/a+b.ts'), [
    file('R&D/a+b.ts'),
    file('docs/release notes.md'),
  ]);
  const q = (await lastOpened(before)).searchParams.get('q');
  assert.equal(q, `@${root()}/R&D/a+b.ts\n@"${root()}/docs/release notes.md"\n\n`);
});

test('Ask pockagent sends the question with the code, and the panel shows the reply', async () => {
  const pockagent = new FakePockagent(['It checks ', 'whether the **session** has expired.']);
  await pockagent.listen();
  try {
    await select('src/auth/session.ts', 5, 7);
    await vscode.commands.executeCommand('agentPath.askPockagent', 'What does this do?');
    const request = await until('the ask request', () => pockagent.requests[0]);
    assert.equal(request.command, 'ask');
    assert.equal(request.text, 'What does this do?');
    assert.equal(request.chat, undefined);
    const piped = request.piped as string;
    assert.match(piped, /^@src\/auth\/session\.ts:5-7\n```typescript\nexport function isExpired/);
    assert.match(piped, /return session\.expiresAt < Date\.now\(\);\n}\n```$/);
    await until('the pockagent panel', () =>
      vscode.window.tabGroups.all
        .flatMap((g) => g.tabs)
        .find((t) => t.label === 'pockagent' && t.input instanceof vscode.TabInputWebview),
    );
    if (process.env.AGENTPATH_TEST_SCREENSHOT) {
      await sleep(1500);
      await new Promise((resolve) => execFile('screencapture', ['-x', process.env.AGENTPATH_TEST_SCREENSHOT!], resolve));
    }
  } finally {
    await pockagent.close();
  }
});

test('Ask pockagent doesn’t throw when pockagent isn’t answering', async () => {
  // Nothing listens on the socket now.
  await select('src/auth/session.ts', 5, 7);
  await vscode.commands.executeCommand('agentPath.askPockagent', 'Anyone there?');
  // The panel shows the error; the command itself doesn't throw.
  await sleep(300);
});

test('the lightbulb offers pockagent on errors and warnings, and only as a quick fix', async () => {
  const diagnostics = vscode.languages.createDiagnosticCollection('test');
  try {
    const uri = file('src/auth/session.ts');
    await vscode.window.showTextDocument(uri);
    const range = new vscode.Range(5, 2, 5, 8);
    diagnostics.set(uri, [new vscode.Diagnostic(range, 'Something is off here.', vscode.DiagnosticSeverity.Error)]);
    const titles = async (kind?: string) =>
      (
        (await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', uri, range, kind)) ?? []
      ).map((a) => a.title);
    assert.ok((await titles()).includes('Ask pockagent about this problem'));
    assert.ok((await titles()).includes('Send this problem to pockagent'));
    assert.ok((await titles('quickfix')).includes('Ask pockagent about this problem'));
    assert.ok(!(await titles('refactor')).includes('Ask pockagent about this problem'));

    const hint = new vscode.Range(0, 0, 0, 6);
    diagnostics.set(uri, [new vscode.Diagnostic(hint, 'Just a hint.', vscode.DiagnosticSeverity.Hint)]);
    assert.ok(!(await titles()).includes('Ask pockagent about this problem'));
  } finally {
    diagnostics.dispose();
  }
});

test('Ask pockagent about this problem sends the problem with its code', async () => {
  const diagnostics = vscode.languages.createDiagnosticCollection('test');
  const pockagent = new FakePockagent(['Use a number.']);
  await pockagent.listen();
  try {
    const uri = file('src/auth/session.ts');
    const range = new vscode.Range(5, 2, 5, 8);
    diagnostics.set(uri, [new vscode.Diagnostic(range, 'Something is off here.', vscode.DiagnosticSeverity.Error)]);
    await vscode.commands.executeCommand('agentPath.askPockagentAboutProblem', uri, range);
    const request = await until('the ask request', () => pockagent.requests[0]);
    assert.equal(request.text, "What's causing this problem, and how do I fix it?");
    assert.match(request.piped as string, /^@src\/auth\/session\.ts:6\n```typescript\n {2}return session/);
    assert.match(request.piped as string, /Problems:\n- line 6, error: Something is off here\.$/);
  } finally {
    diagnostics.dispose();
    await pockagent.close();
  }
});

test('Send this problem to pockagent stops before a range’s column-0 end', async () => {
  const diagnostics = vscode.languages.createDiagnosticCollection('test');
  try {
    const uri = file('src/auth/session.ts');
    // Lines 5 and 6, ending at the start of line 7.
    const range = new vscode.Range(4, 0, 6, 0);
    diagnostics.set(uri, [new vscode.Diagnostic(range, 'Two lines.', vscode.DiagnosticSeverity.Warning)]);
    const before = (await opened()).length;
    await vscode.commands.executeCommand('agentPath.sendProblemToPockagent', uri, range);
    const q = (await lastOpened(before)).searchParams.get('q')!;
    assert.ok(q.startsWith(`@${root()}/src/auth/session.ts:5-6\n`), q);
    assert.match(q, /Problems:\n- line 5, warning: Two lines\.\n\n$/);
  } finally {
    diagnostics.dispose();
  }
});

test('{editorLink} round-trips through VS Code, with & and + in the path', async () => {
  await set('format.multiLine', '{editorLink}');
  try {
    await select('R&D/a+b.ts', 2, 3);
    const link = await copied('agentPath.copy');
    assert.ok(link.startsWith(`${vscode.env.uriScheme}://liamoco.agent-path/open?lines=2-3&path=`), link);
    await vscode.window.showTextDocument(file('README.md'));
    await vscode.env.openExternal(vscode.Uri.parse(link));
    const editor = await until('the linked file', () => {
      const e = vscode.window.activeTextEditor;
      return e?.document.uri.fsPath.endsWith('a+b.ts') ? e : undefined;
    });
    assert.equal(editor.document.uri.fsPath, file('R&D/a+b.ts').fsPath);
    assert.deepEqual([editor.selection.start.line, editor.selection.end.line], [1, 2]);
  } finally {
    await set('format.multiLine', undefined);
  }
});

test('a relative editor link opens from the workspace', async () => {
  await vscode.window.showTextDocument(file('README.md'));
  await vscode.env.openExternal(
    vscode.Uri.parse(`${vscode.env.uriScheme}://liamoco.agent-path/open?lines=5&path=src%2Fauth%2Fsession.ts`),
  );
  const editor = await until('the linked file', () => {
    const e = vscode.window.activeTextEditor;
    return e?.document.uri.fsPath.endsWith('session.ts') ? e : undefined;
  });
  assert.deepEqual([editor.selection.start.line, editor.selection.end.line], [4, 4]);
});

export async function run(): Promise<void> {
  await vscode.extensions.getExtension('liamoco.agent-path')!.activate();
  const clipboard = await vscode.env.clipboard.readText();
  let failed = 0;
  try {
    for (const [name, fn] of tests) {
      try {
        await fn();
        console.log(`  ✔ ${name}`);
      } catch (error) {
        failed++;
        console.log(`  ✖ ${name}\n${(error as Error).stack}`);
      }
    }
  } finally {
    // The suite uses the real system clipboard.
    await vscode.env.clipboard.writeText(clipboard);
  }
  console.log(`${tests.length - failed} passed, ${failed} failed`);
  if (failed) {
    throw new Error(`${failed} integration test(s) failed`);
  }
}
