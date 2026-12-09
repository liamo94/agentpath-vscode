import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { hunksFor } from '../diff';
import { permalink, webUrlFor } from '../permalink';
import { enclosingSymbol, SymbolNode } from '../symbols';

describe('webUrlFor', () => {
  it('handles https, ssh and scp-style remotes', () => {
    assert.equal(webUrlFor('https://github.com/liamo94/agentpath-vscode.git'), 'https://github.com/liamo94/agentpath-vscode');
    assert.equal(webUrlFor('https://user@github.com/a/b'), 'https://github.com/a/b');
    assert.equal(webUrlFor('git@github.com:a/b.git'), 'https://github.com/a/b');
    assert.equal(webUrlFor('ssh://git@gitlab.example.com:2222/group/sub/b.git'), 'https://gitlab.example.com/group/sub/b');
  });

  it('keeps an http(s) port but drops an ssh port', () => {
    assert.equal(webUrlFor('https://gitlab.corp.com:8443/group/repo.git'), 'https://gitlab.corp.com:8443/group/repo');
    assert.equal(webUrlFor('http://git.local:3000/a/b.git'), 'http://git.local:3000/a/b');
    assert.equal(webUrlFor('ssh://git@git.local:2222/a/b.git'), 'https://git.local/a/b');
  });

  it('rejects local paths', () => {
    assert.equal(webUrlFor('/Users/me/repo'), undefined);
    assert.equal(webUrlFor('C:\\repos\\b'), undefined);
  });
});

describe('permalink', () => {
  it('uses each host\'s line anchors', () => {
    assert.equal(
      permalink('git@github.com:a/b.git', 'abc', 'src/my file.ts', { start: 10, end: 20 }),
      'https://github.com/a/b/blob/abc/src/my%20file.ts#L10-L20',
    );
    assert.equal(
      permalink('https://gitlab.com/a/b.git', 'abc', 'x.ts', { start: 10, end: 20 }),
      'https://gitlab.com/a/b/-/blob/abc/x.ts#L10-20',
    );
    assert.equal(
      permalink('https://bitbucket.org/a/b.git', 'abc', 'x.ts', { start: 10, end: 20 }),
      'https://bitbucket.org/a/b/src/abc/x.ts#lines-10:20',
    );
  });

  it('links a single line, or the whole file without a range', () => {
    assert.equal(permalink('git@github.com:a/b.git', 'abc', 'x.ts', { start: 4, end: 4 }), 'https://github.com/a/b/blob/abc/x.ts#L4');
    assert.equal(permalink('git@github.com:a/b.git', 'abc', 'x.ts'), 'https://github.com/a/b/blob/abc/x.ts');
  });
});

describe('hunksFor', () => {
  const diff = [
    'diff --git a/x.ts b/x.ts',
    'index 1111111..2222222 100644',
    '--- a/x.ts',
    '+++ b/x.ts',
    '@@ -1,3 +1,3 @@',
    ' a',
    '-b',
    '+B',
    ' c',
    '@@ -40,2 +40,3 @@',
    ' x',
    '+y',
    ' z',
    '',
  ].join('\n');

  it('keeps only hunks that touch the range', () => {
    assert.equal(hunksFor(diff, { start: 41, end: 41 }), '--- a/x.ts\n+++ b/x.ts\n@@ -40,2 +40,3 @@\n x\n+y\n z');
  });

  it('keeps every hunk without a range', () => {
    assert.equal(hunksFor(diff).split('\n').filter((l) => l.startsWith('@@')).length, 2);
  });

  it('returns empty when nothing matches', () => {
    assert.equal(hunksFor(diff, { start: 10, end: 20 }), '');
    assert.equal(hunksFor('', { start: 1, end: 1 }), '');
  });
});

describe('enclosingSymbol', () => {
  const node = (name: string, start: number, end: number, children: SymbolNode[] = [], minor = false): SymbolNode => ({
    name,
    start,
    end,
    minor,
    children,
  });
  const symbols = [
    node('AuthService', 1, 50, [node('login', 10, 20, [node('token', 12, 12, [], true)]), node('logout', 22, 30)]),
    node('handler', 60, 70, [], true),
  ];

  it('returns the dotted path of the innermost symbol', () => {
    assert.equal(enclosingSymbol(symbols, { start: 12, end: 15 }), 'AuthService.login');
  });

  it('ignores nested variables but names top-level ones', () => {
    assert.equal(enclosingSymbol(symbols, { start: 12, end: 12 }), 'AuthService.login');
    assert.equal(enclosingSymbol(symbols, { start: 62, end: 64 }), 'handler');
  });

  it('stops at the symbol that contains the whole range', () => {
    assert.equal(enclosingSymbol(symbols, { start: 15, end: 25 }), 'AuthService');
    assert.equal(enclosingSymbol(symbols, { start: 52, end: 55 }), undefined);
  });
});
