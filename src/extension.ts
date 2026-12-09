import { promises as fs } from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { hunksFor } from './diff';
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
import { permalink } from './permalink';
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

/** File-level variables, plus the variables that depend on which lines are referenced. */
interface Context {
  vars: Variables;
  forRange(range: LineRange | undefined): Variables;
}

type SavableDocument = vscode.TextDocument | vscode.NotebookDocument;

const SYMBOL_TIMEOUT_MS = 2000;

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
  );
}

export function deactivate(): void {}

async function copyFromEditor(forceSnippet: boolean): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showWarningMessage('Agent Path: no active editor.');
    return;
  }
  const { document } = editor;
  // A notebook cell has its own document; the reference points at the .ipynb, with lines relative to the cell.
  const cell = notebookCellFor(document);
  const file: SavableDocument = cell?.notebook ?? document;
  const config = readConfig(file.uri, { forceSnippet, notebook: cell !== undefined });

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
  for (const selection of editor.selections) {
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

  await copy(references, separatorFor(options));
  warnIfNotOnDisk(file, config);
}

/** Invoked from the explorer or tab context menu, which pass the clicked item and the full multi-selection. */
async function copyFiles(clicked?: vscode.Uri, selected?: vscode.Uri[]): Promise<void> {
  const uris = selected?.length ? selected : clicked ? [clicked] : [];
  if (uris.length === 0) {
    const active = activeResource();
    if (!active) {
      vscode.window.showWarningMessage('Agent Path: no file selected.');
      return;
    }
    uris.push(active);
  }

  const references = await Promise.all(
    uris.map(async (uri) => {
      const config = readConfig(uri);
      const directory = await isDirectory(uri);
      const context = await loadContext(uri, config, { directory, notebook: uri.path.endsWith('.ipynb') });
      const vars = { ...context.forRange(undefined), selection: '', code: '', language: '' };
      return formatReference(config.options, vars);
    }),
  );
  await copy(references, separatorFor(readConfig(uris[0]).options));
}

function readConfig(scope: vscode.Uri, { forceSnippet = false, notebook = false } = {}): Config {
  const c = vscode.workspace.getConfiguration('agentPath', scope);
  // Every key has a default in package.json, so get() always returns a value.
  const get = <T>(key: string) => c.get<T>(key) as T;
  const prefix = notebook ? 'format.notebook.' : 'format.';
  const section = (name: string, requires: string, scope: SectionScope, force = false): Section[] =>
    force || get<boolean>(`${name}.include`) ? [{ template: get(`${name}.format`), requires, scope }] : [];

  return {
    options: {
      templates: {
        noSelection: get(`${prefix}noSelection`),
        singleLine: get(`${prefix}singleLine`),
        multiLine: get(`${prefix}multiLine`),
        multipleSelections: get(`${prefix}multipleSelections`),
      },
      sections: [
        ...section('symbol', 'symbol', 'range'),
        ...section('git', 'commit', 'file'),
        ...section('permalink', 'permalink', 'range'),
        ...section('snippet', 'code', 'block', forceSnippet),
        ...section('diff', 'diff', 'block'),
        ...section('diagnostics', 'diagnostics', 'block'),
      ],
    },
    pathStyle: get('pathStyle'),
    pathQuoting: get('pathQuoting'),
    emptySelection: get('emptySelection'),
    multipleSelections: get('multipleSelections'),
    unsavedFiles: get('unsavedFiles'),
    snippetMaxLines: get('snippet.maxLines'),
  };
}

/** Looks up only what the templates use: git, diagnostics and symbols can each be slow or noisy. */
async function loadContext(
  uri: vscode.Uri,
  config: Config,
  source: { document?: vscode.TextDocument; notebook?: boolean; directory?: boolean },
): Promise<Context> {
  const { options } = config;
  const needs = (...names: string[]) => uses(options, ...names);
  const vars = pathVariables(uri, config, source.directory ?? false);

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
    }),
  };
}

function pathVariables(uri: vscode.Uri, config: Config, directory: boolean): Variables {
  const { pathStyle, pathQuoting } = config;
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  const absolutePath = uri.scheme === 'file' ? uri.fsPath : uri.toString();
  const relativePath = folder?.uri.toString() === uri.toString() ? '.' : vscode.workspace.asRelativePath(uri, false);
  // A trailing separator tells agents the reference is a folder.
  const finish = (p: string) => {
    const withSlash = directory && !/[\\/]$/.test(p) ? p + (p === absolutePath ? path.sep : '/') : p;
    return quotePath(withSlash, pathQuoting);
  };
  return {
    path: finish(pathStyle === 'absolute' ? absolutePath : relativePath),
    absolutePath: finish(absolutePath),
    fileName: path.basename(uri.path),
    workspace: folder?.name ?? '',
    cell: '',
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
