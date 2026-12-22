import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { hunksFor } from './diff';
import { editorLink, parseEditorLink } from './editorLink';
import {
  formatCombined,
  formatProblems,
  formatReference,
  FormatOptions,
  LineRange,
  PathQuoting,
  Problem,
  Section,
  SectionScope,
  toLineRange,
  truncateLines,
  quotePath,
  uses,
  Variables,
} from './format';
import { getGitContext } from './git';
import { AskPanel } from './panel';
import { permalink } from './permalink';
import { askLink, MAX_LINK_TEXT, pockagentMention } from './pockagent';
import { openPockagentLink } from './pockagentApp';
import { enclosingSymbol, SymbolNode } from './symbols';

interface Config {
  options: FormatOptions;
  pathStyle: 'relative' | 'absolute';
  pathQuoting: PathQuoting;
  emptySelection: 'file' | 'line';
  multipleSelections: 'separate' | 'combined';
  unsavedFiles: 'save' | 'warn' | 'ignore';
  /** 0 means no limit. */
  snippetMaxLines: number;
}

/**
 * Where references go:
 * - `clipboard`: copied, in the user's format
 * - `pockagentLink`: into a new pockagent chat through a `pockagent://` link, as `@path:14-16`
 *   mentions with absolute paths, which pockagent attaches as those lines wherever the chat is linked
 * - `pockagentAsk`: asked about in the panel, attached as a text file with the code in it
 */
type Target = 'clipboard' | 'pockagentLink' | 'pockagentAsk';

interface ReadOptions {
  notebook?: boolean;
  forceSnippet?: boolean;
  forceDiagnostics?: boolean;
  target?: Target;
}

/** File-level variables, plus the variables that depend on which lines are referenced. */
interface Context {
  vars: Variables;
  forRange(range: LineRange | undefined): Variables;
}

type SavableDocument = vscode.TextDocument | vscode.NotebookDocument;

interface Built {
  references: string[];
  separator: string;
}

const SYMBOL_TIMEOUT_MS = 2000;

/** The context key menus use to show pockagent's commands only where it's installed. */
const POCKAGENT_CONTEXT = 'agentPath.pockagent';

const MENTION_TEMPLATE = '{mention}';

const MINOR_SYMBOLS = new Set([
  vscode.SymbolKind.Variable,
  vscode.SymbolKind.Constant,
  vscode.SymbolKind.Property,
  vscode.SymbolKind.Field,
  vscode.SymbolKind.EnumMember,
  vscode.SymbolKind.TypeParameter,
  vscode.SymbolKind.Key,
]);

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('agentPath.copy', () => copyFromEditor(false)),
    vscode.commands.registerCommand('agentPath.copyWithSnippet', () => copyFromEditor(true)),
    vscode.commands.registerCommand('agentPath.copyFile', copyFiles),
    vscode.commands.registerCommand('agentPath.sendToPockagent', sendToPockagent),
    vscode.commands.registerCommand('agentPath.sendFileToPockagent', sendFilesToPockagent),
    vscode.commands.registerCommand('agentPath.askPockagent', askPockagent),
    vscode.commands.registerCommand('agentPath.askPockagentAboutProblem', askAboutProblem),
    vscode.commands.registerCommand('agentPath.sendProblemToPockagent', sendProblem),
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, new ProblemActions(), {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
    vscode.window.registerUriHandler({ handleUri: openEditorLink }),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('agentPath.pockagent') && refreshPockagent()),
    // Installing pockagent or turning its command-line tool on happens outside the editor.
    vscode.window.onDidChangeWindowState((state) => state.focused && refreshPockagent()),
  );
  refreshPockagent();
}

export function deactivate(): void {}

async function copyFromEditor(forceSnippet: boolean): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('Agent Path: no active editor.');
    return;
  }
  const { references, separator } = await editorReferences(editor.document, editor.selections, { forceSnippet });
  await copy(references, separator);
}

/** Invoked from the explorer or tab context menu, which pass the clicked item and the full multi-selection. */
async function copyFiles(clicked?: vscode.Uri, selected?: vscode.Uri[]): Promise<void> {
  const uris = urisFrom(clicked, selected);
  if (uris) {
    const { references, separator } = await fileReferences(uris, {});
    await copy(references, separator);
  }
}

/** The explorer's multi-selection, the clicked item, or else the active file. Undefined, with a warning, for none. */
function urisFrom(clicked?: vscode.Uri, selected?: vscode.Uri[]): vscode.Uri[] | undefined {
  const uris = selected?.length ? selected : clicked instanceof vscode.Uri ? [clicked] : [];
  if (uris.length === 0) {
    const active = activeResource();
    if (!active) {
      vscode.window.showWarningMessage('Agent Path: no file selected.');
      return undefined;
    }
    uris.push(active);
  }
  return uris;
}

/** References to the selections in a document, saving it first if the settings say to. */
async function editorReferences(
  document: vscode.TextDocument,
  selections: readonly vscode.Selection[],
  read: ReadOptions,
): Promise<Built> {
  // A notebook cell has its own document; the reference points at the .ipynb, with lines relative to the cell.
  const cell = notebookCellFor(document);
  const file: SavableDocument = cell?.notebook ?? document;
  const config = readConfig(file.uri, { ...read, notebook: cell !== undefined });

  // Save before reading the selection: format-on-save can move lines, and the editor's selections follow.
  if (config.unsavedFiles === 'save' && file.isDirty && !file.isUntitled) {
    await file.save();
  }

  const context = await loadContext(file.uri, config, { document, notebook: cell !== undefined });
  context.vars.language = document.languageId;
  if (cell) {
    context.vars.cell = cell.index + 1;
  }

  const parts = new Map<string, { range: LineRange; selection: string }>();
  for (const selection of selections) {
    const line = selection.active.line + 1;
    const range = toLineRange(selection) ?? (config.emptySelection === 'line' ? { start: line, end: line } : undefined);
    if (range) {
      let text = document.getText(selection);
      // Matches toLineRange: a selection ending at column 0 of a later line doesn't include that line's break.
      if (selection.end.character === 0 && selection.end.line > selection.start.line) {
        text = text.replace(/\r?\n$/, '');
      }
      parts.set(`${range.start}-${range.end}`, { range, selection: text });
    }
  }
  const ranges = [...parts.values()]
    .sort((a, b) => a.range.start - b.range.start)
    .map(({ range, selection }) => {
      // {code} covers the whole lines so it matches the line numbers in the reference.
      const lines = new vscode.Range(range.start - 1, 0, range.end - 1, document.lineAt(range.end - 1).text.length);
      const code = truncateLines(document.getText(lines), config.snippetMaxLines);
      return { range, vars: { ...context.forRange(range), selection: truncateLines(selection, config.snippetMaxLines), code } };
    });

  const { options } = config;
  let references: string[];
  if (ranges.length === 0) {
    references = [formatReference(options, { ...context.forRange(undefined), selection: '', code: '' })];
  } else if (ranges.length > 1 && config.multipleSelections === 'combined') {
    const fileVars = { ...context.forRange(undefined), selection: '', code: '', diff: '', diagnostics: '' };
    references = [formatCombined(options, fileVars, ranges)];
  } else {
    references = ranges.map(({ range, vars }) => formatReference(options, vars, range));
  }

  warnIfNotOnDisk(file, config);
  return { references, separator: separatorFor(options) };
}

async function fileReferences(uris: vscode.Uri[], read: ReadOptions): Promise<Built> {
  const references = await Promise.all(
    uris.map(async (uri) => {
      const config = readConfig(uri, read);
      const directory = await isDirectory(uri);
      const context = await loadContext(uri, config, { directory, notebook: uri.path.endsWith('.ipynb') });
      const vars = { ...context.forRange(undefined), selection: '', code: '', language: '' };
      return formatReference(config.options, vars);
    }),
  );
  return { references, separator: separatorFor(readConfig(uris[0], read).options) };
}

// pockagent (https://pockagent.com): a macOS menu bar app for asking models.

/** Whether pockagent's commands show, as the context key says, for code that can't read context keys. */
let pockagentShown = false;

/** pockagent's commands show on a Mac with pockagent installed, unless `agentPath.pockagent.show` says otherwise. */
function refreshPockagent(): void {
  const show = vscode.workspace.getConfiguration('agentPath').get<string>('pockagent.show', 'auto');
  const installed =
    process.platform === 'darwin' &&
    [
      path.join('/Applications', 'pockagent.app'),
      path.join(os.homedir(), 'Applications', 'pockagent.app'),
      expandHome(pockagentSettings().command),
    ].some((p) => existsSync(p));
  pockagentShown = show === 'always' || (show === 'auto' && installed);
  void vscode.commands.executeCommand('setContext', POCKAGENT_CONTEXT, pockagentShown);
}

function pockagentSettings(): { command: string; model: string; linkFolder: boolean } {
  const c = vscode.workspace.getConfiguration('agentPath.pockagent');
  return {
    command: c.get<string>('command') || '~/.local/bin/pockagent',
    model: c.get<string>('model', '').trim(),
    linkFolder: c.get<boolean>('linkFolder', true),
  };
}

/** Opens a pockagent:// link, warning if pockagent isn't there to open it. */
async function openLink(link: string): Promise<void> {
  try {
    await openPockagentLink(link);
  } catch {
    vscode.window.showWarningMessage('Agent Path: couldn’t open pockagent. Is it installed?');
  }
}

function expandHome(p: string): string {
  return p.replace(/^~(?=$|\/)/, os.homedir());
}

async function sendToPockagent(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('Agent Path: no active editor.');
    return;
  }
  const built = await editorReferences(editor.document, editor.selections, { target: 'pockagentLink' });
  // A notebook cell's own URI isn't in any workspace folder; its notebook's is.
  await openInPockagent(built, notebookCellFor(editor.document)?.notebook.uri ?? editor.document.uri);
}

async function sendFilesToPockagent(clicked?: vscode.Uri, selected?: vscode.Uri[]): Promise<void> {
  const uris = urisFrom(clicked, selected);
  if (uris) {
    await openInPockagent(await fileReferences(uris, { target: 'pockagentLink' }), uris[0]);
  }
}

/**
 * Opens a new pockagent chat with the references in its composer, linked to the workspace folder.
 * pockagent fills it in and waits: links never send. Too long for a link, they're copied instead.
 */
async function openInPockagent({ references, separator }: Built, scope: vscode.Uri): Promise<void> {
  const settings = pockagentSettings();
  const folder = settings.linkFolder ? vscode.workspace.getWorkspaceFolder(scope)?.uri : undefined;
  const text = `${references.join(separator)}\n\n`;
  const link = (q: string) =>
    askLink({ text: q, model: settings.model, folder: folder?.scheme === 'file' ? folder.fsPath : undefined });
  if (text.length > MAX_LINK_TEXT) {
    await vscode.env.clipboard.writeText(text);
    await openLink(link(''));
    vscode.window.showInformationMessage('Agent Path: that was too long for a pockagent link, so it was copied. Paste it into pockagent.');
    return;
  }
  await openLink(link(text));
}

/** `question` lets a keybinding's `args` ask the same thing every time, without the input box. */
async function askPockagent(question?: unknown): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('Agent Path: no active editor.');
    return;
  }
  const built = await editorReferences(editor.document, editor.selections, { target: 'pockagentAsk', forceSnippet: true });
  const label = labelFor(built.references);
  const asked =
    typeof question === 'string'
      ? question
      : await vscode.window.showInputBox({
          title: 'Ask pockagent',
          prompt: `About ${label}. The code goes with your question.`,
          placeHolder: 'What does this do?',
        });
  if (asked !== undefined) {
    AskPanel.start(asked.trim(), { label, text: built.references.join(built.separator) }, pockagentSettings());
  }
}

/** The first line of a single reference, or how many there are. */
function labelFor(references: string[]): string {
  return references.length === 1 ? references[0].split('\n')[0] : `${references.length} references`;
}

/** Whole lines covering a problem, so the reference and its code are the lines the problem is on. */
function problemSelection(document: vscode.TextDocument, range: vscode.Range): vscode.Selection {
  // As in problemsFor, a range ending at column 0 of a later line doesn't cover that line.
  const last = range.end.character === 0 && range.end.line > range.start.line ? range.end.line - 1 : range.end.line;
  const end = Math.min(last, document.lineCount - 1);
  return new vscode.Selection(range.start.line, 0, end, document.lineAt(end).text.length);
}

async function askAboutProblem(uri: vscode.Uri, range: vscode.Range): Promise<void> {
  const document = await vscode.workspace.openTextDocument(uri);
  const built = await editorReferences(document, [problemSelection(document, range)], {
    target: 'pockagentAsk',
    forceSnippet: true,
    forceDiagnostics: true,
  });
  const question = vscode.workspace.getConfiguration('agentPath.pockagent').get<string>('problemQuestion', '');
  AskPanel.start(question, { label: labelFor(built.references), text: built.references.join(built.separator) }, pockagentSettings());
}

async function sendProblem(uri: vscode.Uri, range: vscode.Range): Promise<void> {
  const document = await vscode.workspace.openTextDocument(uri);
  const built = await editorReferences(document, [problemSelection(document, range)], {
    target: 'pockagentLink',
    forceDiagnostics: true,
  });
  await openInPockagent(built, uri);
}

/** A lightbulb on errors and warnings: ask pockagent about them, here or in pockagent. */
class ProblemActions implements vscode.CodeActionProvider {
  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    if (context.only && !context.only.contains(vscode.CodeActionKind.QuickFix)) {
      return [];
    }
    if (!vscode.workspace.getConfiguration('agentPath.pockagent').get<boolean>('quickFix', true) || !pockagentShown) {
      return [];
    }
    const problems = context.diagnostics.filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning);
    if (problems.length === 0) {
      return [];
    }
    const range = problems.map((d) => d.range).reduce((a, b) => a.union(b));
    const action = (title: string, command: string) => {
      const a = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix);
      a.command = { title, command, arguments: [document.uri, range] };
      a.diagnostics = problems;
      return a;
    };
    return [
      action('Ask pockagent about this problem', 'agentPath.askPockagentAboutProblem'),
      action('Send this problem to pockagent', 'agentPath.sendProblemToPockagent'),
    ];
  }
}

/**
 * `<scheme>://liamoco.agent-path/open?path=src/app.ts&lines=14-16` opens the file with those lines
 * selected. A relative path is looked for in each workspace folder.
 */
async function openEditorLink(uri: vscode.Uri): Promise<void> {
  if (uri.path !== '/open') {
    vscode.window.showWarningMessage(`Agent Path: there's no ${uri.path} link.`);
    return;
  }
  const link = parseEditorLink(uri.query);
  if (!link) {
    vscode.window.showWarningMessage('Agent Path: the link doesn’t say which file to open.');
    return;
  }
  const target = await resolveLinkPath(expandHome(link.path));
  if (!target) {
    vscode.window.showWarningMessage(`Agent Path: there's no ${link.path} here.`);
    return;
  }
  // Anything can open a link, so a file outside the workspace is only opened if you say so.
  if (!vscode.workspace.getWorkspaceFolder(target)) {
    const open = await vscode.window.showWarningMessage(
      `A link asks to open ${target.fsPath}, which is outside the workspace.`,
      { modal: true },
      'Open',
    );
    if (open !== 'Open') {
      return;
    }
  }
  if (target.path.endsWith('.ipynb')) {
    await vscode.commands.executeCommand('vscode.open', target);
    return;
  }
  const document = await vscode.workspace.openTextDocument(target);
  const editor = await vscode.window.showTextDocument(document);
  if (link.range) {
    const end = Math.min(link.range.end, document.lineCount) - 1;
    const start = Math.min(link.range.start - 1, end);
    const selection = new vscode.Selection(start, 0, end, document.lineAt(end).text.length);
    editor.selection = selection;
    editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}

async function resolveLinkPath(p: string): Promise<vscode.Uri | undefined> {
  const candidates = path.isAbsolute(p)
    ? [vscode.Uri.file(p)]
    : (vscode.workspace.workspaceFolders ?? []).map((f) => vscode.Uri.joinPath(f.uri, p));
  for (const candidate of candidates) {
    try {
      if ((await vscode.workspace.fs.stat(candidate)).type & vscode.FileType.File) {
        return candidate;
      }
    } catch {
      // Not in this folder.
    }
  }
  return undefined;
}

function readConfig(
  scope: vscode.Uri,
  { forceSnippet = false, forceDiagnostics = false, notebook = false, target = 'clipboard' }: ReadOptions = {},
): Config {
  const c = vscode.workspace.getConfiguration('agentPath', scope);
  // Every key has a default in package.json, so get() always returns a value.
  const get = <T>(key: string) => c.get<T>(key) as T;
  const prefix = notebook ? 'format.notebook.' : 'format.';
  const section = (name: string, requires: string, scope: SectionScope, force = false): Section[] =>
    force || get<boolean>(`${name}.include`) ? [{ template: get(`${name}.format`), requires, scope }] : [];

  const toPockagent = target !== 'clipboard';
  // pockagent reads `@path:14-16`. It can't follow lines inside a notebook cell, so notebooks keep their own templates.
  const mentions = !notebook && (toPockagent || get('preset') === 'pockagent');
  // Under the preset, a template you set yourself still wins. Sent to pockagent, mentions always do.
  const template = (name: string): string => {
    const key = `${prefix}${name}`;
    return mentions && (toPockagent || !isSet(c, key)) ? MENTION_TEMPLATE : get(key);
  };
  // pockagent attaches the lines a link mentions, so the code itself would be there twice.
  const snippet = forceSnippet || (target !== 'pockagentLink' && get<boolean>('snippet.include'));

  return {
    options: {
      templates: {
        noSelection: template('noSelection'),
        singleLine: template('singleLine'),
        multiLine: template('multiLine'),
        multipleSelections: template('multipleSelections'),
      },
      sections: [
        ...section('symbol', 'symbol', 'range'),
        ...section('git', 'commit', 'file'),
        ...section('permalink', 'permalink', 'range'),
        ...(snippet ? section('snippet', 'code', 'block', true) : []),
        ...section('diff', 'diff', 'block'),
        ...section('diagnostics', 'diagnostics', 'block', forceDiagnostics),
      ],
    },
    // A link's chat may not be linked to this folder, and an absolute path resolves anywhere.
    pathStyle: target === 'pockagentLink' ? 'absolute' : get('pathStyle'),
    pathQuoting: get('pathQuoting'),
    emptySelection: get('emptySelection'),
    // pockagent has no way to write several ranges in one mention.
    multipleSelections: mentions ? 'separate' : get('multipleSelections'),
    unsavedFiles: get('unsavedFiles'),
    snippetMaxLines: get('snippet.maxLines'),
  };
}

/** Whether the user set a key anywhere, rather than leaving it at its default. */
function isSet(c: vscode.WorkspaceConfiguration, key: string): boolean {
  const i = c.inspect(key);
  return [
    i?.globalValue,
    i?.workspaceValue,
    i?.workspaceFolderValue,
    i?.globalLanguageValue,
    i?.workspaceLanguageValue,
    i?.workspaceFolderLanguageValue,
  ].some((v) => v !== undefined);
}

/** Looks up only what the templates use: git, diagnostics and symbols can each be slow or noisy. */
async function loadContext(
  uri: vscode.Uri,
  config: Config,
  source: { document?: vscode.TextDocument; notebook?: boolean; directory?: boolean },
): Promise<Context> {
  const { options } = config;
  const needs = (...names: string[]) => uses(options, ...names);
  const { vars, unquoted } = pathVariables(uri, config, source.directory ?? false);

  const git = needs('branch', 'commit', 'shortCommit', 'permalink', 'diff') ? await getGitContext(uri) : undefined;
  Object.assign(vars, {
    branch: git?.branch ?? '',
    commit: git?.commit ?? '',
    shortCommit: git?.shortCommit ?? '',
  });
  const repoPath = git && uri.scheme === 'file' ? await repoRelativePath(git.root, uri) : undefined;
  // A notebook's diff is JSON with no relation to cell lines, so it's left out.
  const fileDiff =
    git && needs('diff') && !source.directory && !source.notebook ? await git.diff(uri).catch(() => '') : '';
  const problems = needs('diagnostics') && !source.directory ? problemsFor(source.document?.uri ?? uri) : [];
  const symbols = needs('symbol') && source.document ? await symbolsFor(source.document.uri) : [];

  return {
    vars,
    forRange: (range) => ({
      ...vars,
      symbol: range ? (enclosingSymbol(symbols, range) ?? '') : '',
      permalink:
        git?.remoteUrl && repoPath !== undefined
          ? (permalink(git.remoteUrl, git.commit, repoPath, source.notebook ? undefined : range) ?? '')
          : '',
      diff: hunksFor(fileDiff, range),
      diagnostics: formatProblems(problems.filter((p) => !range || (p.line <= range.end && p.endLine >= range.start))),
      // A notebook's lines are counted from the start of its cell, which neither of these can say.
      mention: pockagentMention(unquoted, source.notebook ? undefined : range),
      editorLink:
        uri.scheme === 'file' && !source.directory
          ? editorLink(vscode.env.uriScheme, uri.fsPath, source.notebook ? undefined : range)
          : '',
    }),
  };
}

/** The path variables, and `{path}` before it's quoted, for `{mention}`, which quotes it pockagent's way. */
function pathVariables(uri: vscode.Uri, config: Config, directory: boolean): { vars: Variables; unquoted: string } {
  const { pathStyle, pathQuoting } = config;
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const absolutePath = uri.scheme === 'file' ? uri.fsPath : uri.toString();
  const relativePath = folder?.uri.toString() === uri.toString() ? '.' : vscode.workspace.asRelativePath(uri, false);
  // A trailing separator tells agents the reference is a folder.
  const slashed = (p: string) => (directory && !/[\\/]$/.test(p) ? p + (p === absolutePath ? path.sep : '/') : p);
  const unquoted = slashed(pathStyle === 'absolute' ? absolutePath : relativePath);
  return {
    unquoted,
    vars: {
      path: quotePath(unquoted, pathQuoting),
      absolutePath: quotePath(slashed(absolutePath), pathQuoting),
      fileName: path.basename(uri.path),
      workspace: folder?.name ?? '',
      cell: '',
    },
  };
}

/** The file's path inside the repository, with forward slashes, or undefined if it's outside. */
async function repoRelativePath(root: vscode.Uri, uri: vscode.Uri): Promise<string | undefined> {
  const outside = (p: string) => p.startsWith('..') || path.isAbsolute(p);
  let relative = path.relative(root.fsPath, uri.fsPath);
  if (outside(relative)) {
    // Git reports the resolved root, but the workspace may have been opened through a symlink.
    try {
      relative = path.relative(await fs.realpath(root.fsPath), await fs.realpath(uri.fsPath));
    } catch {
      return undefined;
    }
  }
  return outside(relative) ? undefined : relative.split(path.sep).join('/');
}

function problemsFor(uri: vscode.Uri): Problem[] {
  return vscode.languages
    .getDiagnostics(uri)
    .filter((d) => d.severity <= vscode.DiagnosticSeverity.Warning)
    .sort((a, b) => a.range.start.line - b.range.start.line)
    .map((d) => ({
      line: d.range.start.line + 1,
      // Like a whole-line selection, a range ending at column 0 doesn't cover that line.
      endLine: d.range.end.line + (d.range.end.character === 0 && d.range.end.line > d.range.start.line ? 0 : 1),
      severity: d.severity === vscode.DiagnosticSeverity.Error ? 'error' : 'warning',
      message: d.message,
      source: d.source,
      code: typeof d.code === 'object' ? String(d.code.value) : d.code?.toString(),
    }));
}

async function symbolsFor(uri: vscode.Uri): Promise<SymbolNode[]> {
  // A language server that's still starting can take a while; better to omit the symbol than stall the copy.
  const result = await Promise.race([
    vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined>(
      'vscode.executeDocumentSymbolProvider',
      uri,
    ),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), SYMBOL_TIMEOUT_MS)),
  ]).then(undefined, () => undefined);
  if (!result?.length) {
    return [];
  }
  const toNode = (s: vscode.DocumentSymbol): SymbolNode => ({
    name: s.name,
    start: s.range.start.line + 1,
    end: s.range.end.line + 1,
    minor: MINOR_SYMBOLS.has(s.kind),
    children: s.children.map(toNode),
  });
  if ('children' in result[0]) {
    return (result as vscode.DocumentSymbol[]).map(toNode);
  }
  // Older providers return a flat list; the container name stands in for the hierarchy.
  // Everything in it is top level to enclosingSymbol, so nested variables are dropped here instead.
  return (result as vscode.SymbolInformation[])
    .filter((s) => !(s.containerName && MINOR_SYMBOLS.has(s.kind)))
    .map((s) => ({
    name: s.containerName ? `${s.containerName}.${s.name}` : s.name,
    start: s.location.range.start.line + 1,
    end: s.location.range.end.line + 1,
    minor: MINOR_SYMBOLS.has(s.kind),
    children: [],
  }));
}

function notebookCellFor(document: vscode.TextDocument): vscode.NotebookCell | undefined {
  if (document.uri.scheme !== 'vscode-notebook-cell') {
    return undefined;
  }
  for (const notebook of vscode.workspace.notebookDocuments) {
    const cell = notebook.getCells().find((c) => c.document === document);
    if (cell) {
      return cell;
    }
  }
  return undefined;
}

function activeResource(): vscode.Uri | undefined {
  const document = vscode.window.activeTextEditor?.document;
  if (document) {
    return notebookCellFor(document)?.notebook.uri ?? document.uri;
  }
  return vscode.window.activeNotebookEditor?.notebook.uri;
}

async function isDirectory(uri: vscode.Uri): Promise<boolean> {
  try {
    return ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0;
  } catch {
    return false;
  }
}

/** References with blocks under them (code, diffs, problems) read better with a blank line between. */
function separatorFor(options: FormatOptions): string {
  return options.sections.some((s) => s.scope === 'block') ? '\n\n' : '\n';
}

/** Agents read files from disk, so flag references whose content on disk doesn't match the editor. */
function warnIfNotOnDisk(file: SavableDocument, config: Config): void {
  if (config.unsavedFiles === 'ignore') {
    return;
  }
  const name = path.basename(file.uri.path);
  if (file.isUntitled) {
    vscode.window.showWarningMessage(`Agent Path: ${name} hasn't been saved, so agents can't read it.`);
  } else if (file.isDirty) {
    vscode.window
      .showWarningMessage(`Agent Path: ${name} has unsaved changes, so agents will read an older version.`, 'Save')
      .then((choice) => choice && file.save());
  }
}

async function copy(references: string[], separator: string): Promise<void> {
  const text = references.join(separator);
  await vscode.env.clipboard.writeText(text);
  const preview = references.length === 1 ? text.split('\n')[0] : `${references.length} references`;
  vscode.window.setStatusBarMessage(`$(clippy) Copied ${preview}`, 3000);
}
