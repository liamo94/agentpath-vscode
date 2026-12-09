/** 1-based, inclusive line range. */
export interface LineRange {
  start: number;
  end: number;
}

/** Structural subset of vscode.Selection, so this module stays free of the vscode import. */
export interface SelectionLike {
  start: { line: number; character: number };
  end: { line: number; character: number };
  isEmpty: boolean;
}

export interface Templates {
  noSelection: string;
  singleLine: string;
  multiLine: string;
  /** Used when several selections are combined into one reference. */
  multipleSelections: string;
}

/**
 * Where an optional section goes:
 * - `file`: after the reference line, also when selections are combined (git info)
 * - `range`: after the reference line, but dropped when selections are combined (symbol, permalink)
 * - `block`: below the reference, once per selection (snippet, diff, problems)
 */
export type SectionScope = 'file' | 'range' | 'block';

export interface Section {
  template: string;
  /** The section is skipped when this variable is empty. */
  requires: string;
  scope: SectionScope;
}

export interface FormatOptions {
  templates: Templates;
  sections: Section[];
}

export type Variables = Record<string, string | number | undefined>;

export type PathQuoting = 'whenNeeded' | 'always' | 'never';

export interface Problem {
  line: number;
  endLine: number;
  severity: 'error' | 'warning';
  message: string;
  source?: string;
  code?: string;
}

export function toLineRange(selection: SelectionLike): LineRange | undefined {
  if (selection.isEmpty) {
    return undefined;
  }
  let endLine = selection.end.line;
  // Selecting whole lines (shift+down, triple-click) ends at column 0 of the following line,
  // which the user doesn't consider part of the selection.
  if (endLine > selection.start.line && selection.end.character === 0) {
    endLine--;
  }
  return { start: selection.start.line + 1, end: endLine + 1 };
}

/** Wraps a path in double quotes so agents don't stop reading it at the first space. */
export function quotePath(path: string, mode: PathQuoting): string {
  if (mode === 'never' || (mode === 'whenNeeded' && !/\s/.test(path))) {
    return path;
  }
  return `"${path.replace(/"/g, '\\"')}"`;
}

/** Replaces `{name}` placeholders. Unknown names are left as-is so typos stay visible. */
export function render(template: string, vars: Variables): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(vars, name) ? String(vars[name] ?? '') : match,
  );
}

export function templateFor(templates: Templates, range?: LineRange): string {
  if (!range) {
    return templates.noSelection;
  }
  return range.start === range.end ? templates.singleLine : templates.multiLine;
}

/** Whether any template or section refers to one of the given variables, so expensive lookups can be skipped. */
export function uses(options: FormatOptions, ...names: string[]): boolean {
  const pattern = new RegExp(`\\{(${names.join('|')})\\}`);
  const templates = [...Object.values(options.templates), ...options.sections.map((s) => s.template)];
  return templates.some((t) => pattern.test(t));
}

/** A backtick fence one longer than any backtick run in the code, so the code can't close it early. */
export function fenceFor(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

/** Keeps the first `max` lines and replaces the rest with a count. A `max` of 0 keeps everything. */
export function truncateLines(text: string, max: number): string {
  const lines = text.split('\n');
  if (max <= 0 || lines.length <= max) {
    return text;
  }
  const remaining = lines.length - max;
  return [...lines.slice(0, max), `... (${remaining} more ${remaining === 1 ? 'line' : 'lines'})`].join('\n');
}

/** "10-20, 40" */
export function formatRanges(ranges: LineRange[]): string {
  return ranges.map((r) => (r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`)).join(', ');
}

export function formatProblems(problems: Problem[]): string {
  return problems
    .map((p) => {
      const id = p.source && p.code ? `${p.source}(${p.code})` : (p.source ?? p.code ?? '');
      return `- line ${p.line}, ${p.severity}${id ? ` ${id}` : ''}: ${p.message.replace(/\s*\n\s*/g, ' ')}`;
    })
    .join('\n');
}

function withRange(vars: Variables, range?: LineRange): Variables {
  const fence = fenceFor(`${vars.code ?? ''}\n${vars.diff ?? ''}`);
  // Without a range the line variables are blank, not left as literal {line}.
  return range
    ? { ...vars, start: range.start, end: range.end, line: range.start, fence }
    : { ...vars, start: '', end: '', line: '', fence };
}

function appendSections(out: string, sections: Section[], vars: Variables, scopes: SectionScope[]): string {
  for (const section of sections) {
    const value = vars[section.requires];
    if (scopes.includes(section.scope) && value !== undefined && value !== '') {
      out += render(section.template, vars);
    }
  }
  return out;
}

export function formatReference(options: FormatOptions, vars: Variables, range?: LineRange): string {
  const all = withRange(vars, range);
  return appendSections(render(templateFor(options.templates, range), all), options.sections, all, ['file', 'range', 'block']);
}

/** One reference line covering every selection, followed by each selection's blocks. */
export function formatCombined(
  options: FormatOptions,
  fileVars: Variables,
  parts: { range: LineRange; vars: Variables }[],
): string {
  const header = withRange({ ...fileVars, ranges: formatRanges(parts.map((p) => p.range)) });
  let out = appendSections(render(options.templates.multipleSelections, header), options.sections, header, ['file']);
  for (const part of parts) {
    out = appendSections(out, options.sections, withRange(part.vars, part.range), ['block']);
  }
  return out;
}
