import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fenceFor,
  formatCombined,
  formatProblems,
  formatReference,
  FormatOptions,
  quotePath,
  render,
  Section,
  SelectionLike,
  Templates,
  toLineRange,
  truncateLines,
  uses,
} from '../format';

const templates: Templates = {
  noSelection: '@{path}',
  singleLine: '@{path} line {line}',
  multiLine: '@{path} lines {start}-{end}',
  multipleSelections: '@{path} lines {ranges}',
};

const git: Section = { template: ' (branch: {branch}, commit: {shortCommit})', requires: 'commit', scope: 'file' };
const symbol: Section = { template: ' (in {symbol})', requires: 'symbol', scope: 'range' };
const snippet: Section = { template: '\n{fence}{language}\n{code}\n{fence}', requires: 'code', scope: 'block' };
const problems: Section = { template: '\nProblems:\n{diagnostics}', requires: 'diagnostics', scope: 'block' };

function options(...sections: Section[]): FormatOptions {
  return { templates, sections };
}

function selection(startLine: number, startChar: number, endLine: number, endChar: number): SelectionLike {
  return {
    start: { line: startLine, character: startChar },
    end: { line: endLine, character: endChar },
    isEmpty: startLine === endLine && startChar === endChar,
  };
}

describe('toLineRange', () => {
  it('returns undefined for an empty selection', () => {
    assert.equal(toLineRange(selection(4, 2, 4, 2)), undefined);
  });

  it('converts to 1-based lines', () => {
    assert.deepEqual(toLineRange(selection(9, 3, 19, 5)), { start: 10, end: 20 });
  });

  it('treats a selection within one line as a single line', () => {
    assert.deepEqual(toLineRange(selection(9, 0, 9, 8)), { start: 10, end: 10 });
  });

  it('excludes the trailing line when the selection ends at column 0', () => {
    assert.deepEqual(toLineRange(selection(9, 0, 20, 0)), { start: 10, end: 20 });
    assert.deepEqual(toLineRange(selection(9, 0, 10, 0)), { start: 10, end: 10 });
  });
});

describe('formatReference', () => {
  const vars = { path: 'path/to/file.ts' };

  it('formats each selection shape with the default templates', () => {
    assert.equal(formatReference(options(), vars), '@path/to/file.ts');
    assert.equal(formatReference(options(), vars, { start: 10, end: 10 }), '@path/to/file.ts line 10');
    assert.equal(formatReference(options(), vars, { start: 10, end: 20 }), '@path/to/file.ts lines 10-20');
  });

  it('appends sections in order', () => {
    const out = formatReference(
      options(symbol, git),
      { ...vars, symbol: 'Session.isExpired', branch: 'main', commit: 'abc1234def', shortCommit: 'abc1234' },
      { start: 3, end: 7 },
    );
    assert.equal(out, '@path/to/file.ts lines 3-7 (in Session.isExpired) (branch: main, commit: abc1234)');
  });

  it('blanks line variables when there is no range', () => {
    assert.equal(formatReference({ templates: { ...templates, noSelection: '@{path}{line}' }, sections: [] }, vars), '@path/to/file.ts');
  });

  it('skips sections whose required variable is empty', () => {
    const out = formatReference(options(symbol, git, problems), { ...vars, symbol: '', commit: '', diagnostics: '' }, {
      start: 3,
      end: 7,
    });
    assert.equal(out, '@path/to/file.ts lines 3-7');
  });
});

describe('formatCombined', () => {
  it('lists every range on one line, then each block', () => {
    const out = formatCombined(options(symbol, git, snippet), { path: 'a.ts', commit: 'abc', shortCommit: 'abc', branch: 'main', language: 'ts' }, [
      { range: { start: 2, end: 3 }, vars: { path: 'a.ts', language: 'ts', code: 'b\nc', symbol: 'f' } },
      { range: { start: 9, end: 9 }, vars: { path: 'a.ts', language: 'ts', code: 'i', symbol: 'g' } },
    ]);
    assert.equal(out, '@a.ts lines 2-3, 9 (branch: main, commit: abc)\n```ts\nb\nc\n```\n```ts\ni\n```');
  });
});

describe('formatCombined header', () => {
  it('fills {fence} and blank line variables instead of leaving them literal', () => {
    const out = formatCombined(
      { templates: { ...templates, multipleSelections: '@{path} {ranges}{line}{fence}' }, sections: [] },
      { path: 'a.ts' },
      [
        { range: { start: 1, end: 1 }, vars: { path: 'a.ts' } },
        { range: { start: 5, end: 6 }, vars: { path: 'a.ts' } },
      ],
    );
    assert.equal(out, '@a.ts 1, 5-6```');
  });
});

describe('snippets', () => {
  const vars = { path: 'a.ts', language: 'typescript', code: 'const x = 1;\nconst y = 2;' };

  it('appends a fenced code block when there is a selection', () => {
    assert.equal(
      formatReference(options(snippet), vars, { start: 1, end: 2 }),
      '@a.ts lines 1-2\n```typescript\nconst x = 1;\nconst y = 2;\n```',
    );
  });

  it('skips the snippet without code', () => {
    assert.equal(formatReference(options(snippet), { ...vars, code: '' }), '@a.ts');
  });

  it('lengthens the fence when the code contains backticks', () => {
    assert.equal(fenceFor('plain'), '```');
    assert.equal(fenceFor('```md\n```'), '````');
  });
});

describe('truncateLines', () => {
  const code = 'a\nb\nc\nd\ne\nf\ng';

  it('keeps everything when the limit is 0 or not reached', () => {
    assert.equal(truncateLines(code, 0), code);
    assert.equal(truncateLines(code, 7), code);
  });

  it('cuts after the limit and counts what was left out', () => {
    assert.equal(truncateLines(code, 5), 'a\nb\nc\nd\ne\n... (2 more lines)');
    assert.equal(truncateLines(code, 6), 'a\nb\nc\nd\ne\nf\n... (1 more line)');
  });
});

describe('formatProblems', () => {
  it('formats one problem per line', () => {
    const out = formatProblems([
      { line: 12, endLine: 12, severity: 'error', message: "Argument of type 'string'\n  is not assignable.", source: 'ts', code: '2345' },
      { line: 14, endLine: 14, severity: 'warning', message: 'Unused variable.' },
    ]);
    assert.equal(out, "- line 12, error ts(2345): Argument of type 'string' is not assignable.\n- line 14, warning: Unused variable.");
  });
});

describe('render', () => {
  it('leaves unknown placeholders untouched', () => {
    assert.equal(render('{path} {nope}', { path: 'a.ts' }), 'a.ts {nope}');
  });

  it('does not re-expand placeholders inside substituted values', () => {
    assert.equal(render('{selection} {path}', { selection: '{path}', path: 'a.ts' }), '{path} a.ts');
  });
});

describe('quotePath', () => {
  it('quotes paths with whitespace when needed', () => {
    assert.equal(quotePath('src/a.ts', 'whenNeeded'), 'src/a.ts');
    assert.equal(quotePath('src/my file.ts', 'whenNeeded'), '"src/my file.ts"');
  });

  it('honours always and never', () => {
    assert.equal(quotePath('src/a.ts', 'always'), '"src/a.ts"');
    assert.equal(quotePath('src/my file.ts', 'never'), 'src/my file.ts');
  });

  it('escapes embedded quotes', () => {
    assert.equal(quotePath('say "hi".ts', 'whenNeeded'), '"say \\"hi\\".ts"');
  });
});

describe('uses', () => {
  it('detects variables in templates and sections', () => {
    assert.equal(uses(options(), 'branch', 'commit'), false);
    assert.equal(uses(options(git), 'commit', 'shortCommit'), true);
    assert.equal(uses({ templates: { ...templates, multiLine: '{permalink}' }, sections: [] }, 'permalink'), true);
  });
});
