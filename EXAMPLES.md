# Examples

All examples use `src/auth/session.ts` in a workspace on branch `main` at commit `a1b2c3d`.

## Default settings

**Copy Agent Path** (`⌘⌥C` / `Ctrl+Alt+C`)

| Selection                                | Copied                          |
| ---------------------------------------- | ------------------------------- |
| Cursor on line 14, nothing selected      | `@src/auth/session.ts`          |
| A word on line 14                        | `@src/auth/session.ts line 14`  |
| Lines 10 to 20                           | `@src/auth/session.ts lines 10-20` |
| Lines 10 to 20 by whole lines (cursor ends at the start of line 21) | `@src/auth/session.ts lines 10-20` |

### Multiple cursors

Selecting lines 40–42 and then a word on line 12:

```
@src/auth/session.ts line 12
@src/auth/session.ts lines 40-42
```

References are sorted by line, and a range selected twice appears once.

To get one line instead, set `"agentPath.multipleSelections": "combined"`:

```
@src/auth/session.ts lines 12, 40-42
```

### Cursor line instead of the whole file

With `"agentPath.emptySelection": "line"`, the cursor on line 14 and nothing selected copies:

```
@src/auth/session.ts line 14
```

### Explorer and tab menus

Right-click a file or folder, or several, and choose **Copy Agent Path**. Folders end in `/`, and the workspace root is `./`:

```
@src/auth/session.ts
@src/auth/
@./
```

### Paths with spaces

Paths containing spaces are quoted, so agents read them as one path:

```
@"docs/release notes.md" lines 3-8
```

Set `agentPath.pathQuoting` to `always` or `never` to change this.

### Notebooks

In a Jupyter notebook, the reference points at the `.ipynb` file. Line numbers count from the top of the cell:

```
@analysis.ipynb cell 3
@analysis.ipynb cell 3 line 2
@analysis.ipynb cell 3 lines 2-4
```

### Unsaved changes

Agents read the file from disk, so by default the file is saved before copying. That keeps the line numbers pointing at the code you selected. With `"agentPath.unsavedFiles": "warn"`, it copies without saving and shows a warning with a **Save** button. Files that have never been saved trigger a warning in either mode.

## With code

**Copy Agent Path with Code** (`⌘⌥⇧C` / `Ctrl+Alt+Shift+C`), lines 14–16 selected:

````
@src/auth/session.ts lines 14-16
```typescript
export function isExpired(session: Session): boolean {
  return session.expiresAt < Date.now();
}
```
````

The code block always holds whole lines, even if the selection starts or ends partway through a line.

### Long snippets

With `"agentPath.snippet.maxLines": 3`, selecting lines 1 to 10 copies the first 3 lines and counts the rest:

````
@src/auth/service.ts lines 1-10
```typescript
export class AuthService {
  login(user: string): number {
    const token = sign(user);
... (7 more lines)
```
````

The reference keeps the full range, so the agent can read the rest from the file. Selections at or under the limit are copied in full.

With multiple cursors, the blocks are separated by a blank line:

````
@src/auth/session.ts line 3
```typescript
import { Session } from './types';
```

@src/auth/session.ts lines 14-16
```typescript
export function isExpired(session: Session): boolean {
  return session.expiresAt < Date.now();
}
```
````

If the code contains a code fence (a Markdown file, for example), the outer fence gets longer so it still wraps cleanly:

`````
@docs/setup.md lines 5-7
````markdown
```sh
npm install
```
````
`````

## With git info

```jsonc
"agentPath.git.include": true
```

| Selection       | Copied                                                                 |
| --------------- | ---------------------------------------------------------------------- |
| Nothing         | `@src/auth/session.ts (branch: main, commit: a1b2c3d)`                 |
| Line 14         | `@src/auth/session.ts line 14 (branch: main, commit: a1b2c3d)`         |
| Lines 10–20     | `@src/auth/session.ts lines 10-20 (branch: main, commit: a1b2c3d)`     |
| Detached HEAD   | `@src/auth/session.ts lines 10-20 (branch: detached, commit: a1b2c3d)` |
| Not in a repo   | `@src/auth/session.ts lines 10-20`                                     |

Shorter suffix:

```jsonc
"agentPath.git.include": true,
"agentPath.git.format": " @ {shortCommit}"
```

```
@src/auth/session.ts lines 10-20 @ a1b2c3d
```

## Optional extras

Turn on any combination. Each example selects lines 14–16 of this file, which has a type error on line 15 and an uncommitted change:

```typescript
14  export function isExpired(session: Session): boolean {
15    const now: number = Date.now().toString();
16    return session.expiresAt < now;
17  }
```

### Enclosing symbol

```jsonc
"agentPath.symbol.include": true
```

```
@src/auth/session.ts lines 14-16 (in isExpired)
```

Inside a class method, it's `AuthService.login`. If the selection spans two functions, it names the innermost symbol that contains both.

### Errors and warnings

```jsonc
"agentPath.diagnostics.include": true
```

```
@src/auth/session.ts lines 14-16
Problems:
- line 15, error ts(2322): Type 'string' is not assignable to type 'number'.
```

Only errors and warnings within the selection are included. With nothing selected, the whole file's problems are included. Nothing is added when there are none.

### Permalink

```jsonc
"agentPath.permalink.include": true
```

```
@src/auth/session.ts lines 14-16
https://github.com/you/app/blob/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678/src/auth/session.ts#L14-L16
```

GitLab links use `#L14-16` and Bitbucket links `#lines-14:16`. The link uses the full commit hash, so it keeps pointing at these lines after the file changes. It only works once that commit is pushed.

To copy only the link, for a PR comment or a cloud agent:

```jsonc
"agentPath.format.singleLine": "{permalink}",
"agentPath.format.multiLine": "{permalink}",
"agentPath.permalink.include": false
```

### Uncommitted changes

```jsonc
"agentPath.diff.include": true
```

````
@src/auth/session.ts lines 14-16
Uncommitted changes:
```diff
--- a/src/auth/session.ts
+++ b/src/auth/session.ts
@@ -12,6 +12,6 @@ import { Session } from './types';
 
 export function isExpired(session: Session): boolean {
-  const now = Date.now();
+  const now: number = Date.now().toString();
   return session.expiresAt < now;
 }
```
````

Only changes that touch the selection are included. With nothing selected, all of the file's changes are included.

### Everything at once

With `symbol`, `git` and `diagnostics` on, using **Copy Agent Path with Code**:

````
@src/auth/session.ts lines 14-16 (in isExpired) (branch: main, commit: a1b2c3d)
```typescript
export function isExpired(session: Session): boolean {
  const now: number = Date.now().toString();
  return session.expiresAt < now;
```
Problems:
- line 15, error ts(2322): Type 'string' is not assignable to type 'number'.
````

The order is always: reference, symbol, git, permalink, code, diff, problems.

## pockagent preset

With `"agentPath.preset": "pockagent"`, references are written as [pockagent](https://pockagent.com) reads them:

| Selection                                | Copied                                 |
| ---------------------------------------- | -------------------------------------- |
| Nothing                                  | `@src/auth/session.ts`                 |
| A word on line 14                        | `@src/auth/session.ts:14`              |
| Lines 10 to 20                           | `@src/auth/session.ts:10-20`           |
| Lines 3 to 8 of `docs/release notes.md`  | `@"docs/release notes.md:3-8"`         |
| `README.md` at the root, nothing selected | `@./README.md`                        |
| The `src/auth` folder in the explorer    | `@src/auth/`                           |

Several selections are always copied one per line, since pockagent has no way to write several ranges in one mention. Extras such as the symbol still follow: `@src/auth/session.ts:14-16 (in isExpired)`.

**Send to pockagent** uses the same form with the absolute path, `@/Users/you/app/src/auth/session.ts:14-16`, whatever the preset, and leaves out the code snippet, since pockagent attaches the lines itself.

## Custom templates

### GitHub-style line anchors

```jsonc
"agentPath.format.singleLine": "@{path}#L{line}",
"agentPath.format.multiLine": "@{path}#L{start}-{end}"
```

```
@src/auth/session.ts
@src/auth/session.ts#L14
@src/auth/session.ts#L10-20
```

### Colon style

```jsonc
"agentPath.format.singleLine": "{path}:{line}",
"agentPath.format.multiLine": "{path}:{start}-{end}",
"agentPath.format.noSelection": "{path}"
```

```
src/auth/session.ts
src/auth/session.ts:14
src/auth/session.ts:10-20
```

### A prompt to paste straight into chat

```jsonc
"agentPath.format.multiLine": "Look at lines {start}-{end} of @{path} on branch {branch}:"
```

```
Look at lines 10-20 of @src/auth/session.ts on branch main:
```

### Absolute paths

```jsonc
"agentPath.pathStyle": "absolute"
```

```
@/Users/you/projects/app/src/auth/session.ts lines 10-20
```

### Exact selected text instead of whole lines

`{selection}` is exactly what you highlighted. `{code}` is the full lines.

```jsonc
"agentPath.format.singleLine": "@{path} line {line}: `{selection}`"
```

Selecting `expiresAt` on line 15:

```
@src/auth/session.ts line 15: `expiresAt`
```

### Typos stay visible

An unknown variable is left as-is, so a mistake shows up in the output instead of silently disappearing:

```jsonc
"agentPath.format.multiLine": "@{pth} lines {start}-{end}"
```

```
@{pth} lines 10-20
```
