<img src="media/logo.png" alt="Agent Path" width="128">

# Agent Path

Point your coding agent at the exact lines you mean.

Select some code, press `⌘⌥C`, and paste into Claude Code, Codex, Cursor, Aider or whichever agent you're working with:

```
@src/auth/session.ts lines 14-16
```

Typing paths and line numbers by hand gets old fast. Describing the code instead ("the expiry check near the bottom of session.ts") makes the agent go searching, and it sometimes finds the wrong thing. A path with line numbers tells it exactly where to read.

When the agent needs more than a location, Agent Path can also copy the code itself, the errors on those lines, your uncommitted changes or a GitHub link. All of that is optional and off until you turn it on.

## Quick start

1. Install Agent Path from the Extensions view.
2. Select some lines and press `⌘⌥C` on macOS or `Ctrl+Alt+C` on Windows and Linux.
3. Paste into your agent.

To copy the code along with the reference, press `⌘⌥⇧C` (`Ctrl+Alt+Shift+C`) instead:

````
@src/auth/session.ts lines 14-16
```typescript
export function isExpired(session: Session): boolean {
  return session.expiresAt < Date.now();
}
```
````

## What gets copied

| You select                        | You get                                  |
| --------------------------------- | ---------------------------------------- |
| Nothing                           | `@src/auth/session.ts`                   |
| Part of line 14                   | `@src/auth/session.ts line 14`           |
| Lines 14 to 16                    | `@src/auth/session.ts lines 14-16`       |
| Two ranges, with multiple cursors | `@src/auth/session.ts line 3` and `@src/auth/session.ts lines 14-16`, one per line |
| A folder in the explorer          | `@src/auth/`                             |
| Lines in a notebook cell          | `@analysis.ipynb cell 3 lines 2-4`       |
| A file with a space in its name   | `@"docs/release notes.md" lines 3-8`     |

Selecting whole lines works the way you'd expect. If you select lines 14 to 16 with `Shift+↓`, the cursor ends up at the start of line 17, but the reference still says `14-16`.

If the file has unsaved changes, Agent Path saves it before copying. Agents read files from disk, so without the save, the line numbers could point at different code than you selected. You can switch this to a warning in the settings.

[EXAMPLES.md](EXAMPLES.md) has the full set of outputs.

## Commands

| Command                   | macOS  | Windows and Linux  | Menus                                 |
| ------------------------- | ------ | ------------------ | ------------------------------------- |
| Copy Agent Path           | `⌘⌥C`  | `Ctrl+Alt+C`       | Editor, explorer and tab right-click  |
| Copy Agent Path with Code | `⌘⌥⇧C` | `Ctrl+Alt+Shift+C` | Editor right-click, with a selection  |

To change a shortcut, search for "Agent Path" in Keyboard Shortcuts.

## Adding more context

Each extra is off by default. Turn one on with `agentPath.<name>.include`, and change its wording with `agentPath.<name>.format`.

| Name          | Adds                                                            |
| ------------- | --------------------------------------------------------------- |
| `symbol`      | The function, class or method around the selection              |
| `git`         | The branch and commit                                           |
| `permalink`   | A GitHub, GitLab or Bitbucket link to the lines at this commit  |
| `snippet`     | The selected lines as a code block                              |
| `diff`        | Uncommitted changes that touch the selection                    |
| `diagnostics` | Errors and warnings on the selected lines                       |

With `symbol`, `git` and `diagnostics` on, a copy looks like this:

```
@src/auth/session.ts lines 14-16 (in isExpired) (branch: main, commit: a1b2c3d)
Problems:
- line 15, error ts(2322): Type 'string' is not assignable to type 'number'.
```

An extra that has nothing to add is left out. Outside a git repository you won't get `(branch: , commit: )`, and a selection with no errors gets no `Problems:` heading.

The symbol is the most useful of these. Line numbers go stale as soon as the agent edits the file, but `isExpired` can still be found. Permalinks only work once the commit is pushed.

To keep big selections from flooding the chat, set `agentPath.snippet.maxLines`. With a limit of 3, a 40-line selection copies its first 3 lines and then `... (37 more lines)`. The reference still says `lines 1-40`, so the agent can read the rest from the file if it needs to.

## Settings

| Setting                               | Default                       | Options                                                    |
| ------------------------------------- | ----------------------------- | ---------------------------------------------------------- |
| `agentPath.format.noSelection`        | `@{path}`                     |                                                            |
| `agentPath.format.singleLine`         | `@{path} line {line}`         |                                                            |
| `agentPath.format.multiLine`          | `@{path} lines {start}-{end}` |                                                            |
| `agentPath.format.multipleSelections` | `@{path} lines {ranges}`      | Used when `multipleSelections` is `combined`               |
| `agentPath.format.notebook.*`         | `@{path} cell {cell} …`       | The same four templates, for notebook cells                |
| `agentPath.pathStyle`                 | `relative`                    | `relative` to the workspace folder, or `absolute`          |
| `agentPath.pathQuoting`               | `whenNeeded`                  | `whenNeeded` quotes paths with spaces, `always`, `never`   |
| `agentPath.emptySelection`            | `file`                        | `file`, or `line` for the line the cursor is on            |
| `agentPath.multipleSelections`        | `separate`                    | `separate`, or `combined` for `lines 3, 14-16`             |
| `agentPath.unsavedFiles`              | `save`                        | `save`, `warn` or `ignore`                                 |
| `agentPath.snippet.maxLines`          | `0`                           | Longest code snippet in lines. `0` means no limit          |
| `agentPath.<extra>.include`           | `false`                       | See [Adding more context](#adding-more-context)            |
| `agentPath.<extra>.format`            | Varies                        | The text added for that extra                              |

## Templates

Every format setting is a template. Anything in braces gets replaced:

| Variable                              | Value                                                       |
| ------------------------------------- | ----------------------------------------------------------- |
| `{path}`                              | File path, following `pathStyle` and `pathQuoting`          |
| `{absolutePath}`                      | Full file system path                                       |
| `{fileName}`                          | File name only                                              |
| `{workspace}`                         | Workspace folder name                                       |
| `{language}`                          | VS Code language id, such as `typescript`                   |
| `{start}` `{end}` `{line}`            | Selected line numbers. `{line}` is the same as `{start}`    |
| `{ranges}`                            | Every selected range, such as `3, 14-16`                    |
| `{cell}`                              | Notebook cell number                                        |
| `{selection}`                         | The exact text you selected                                 |
| `{code}`                              | The selected lines in full                                  |
| `{fence}`                             | A backtick fence long enough to wrap `{code}` and `{diff}`  |
| `{symbol}`                            | Enclosing symbol, such as `AuthService.login`               |
| `{permalink}`                         | Link to the lines at the current commit                     |
| `{diff}`                              | Uncommitted changes touching the selection                  |
| `{diagnostics}`                       | Errors and warnings, one per line                           |
| `{branch}` `{commit}` `{shortCommit}` | From VS Code's built-in git extension                       |

A misspelled variable stays in the output as written, so `{pth}` shows up as `{pth}` and you'll spot it. Agent Path only looks up git info, errors and symbols when a template uses them.

A few alternatives to the default format:

```jsonc
// GitHub-style anchors: @src/auth/session.ts#L14-16
"agentPath.format.singleLine": "@{path}#L{line}",
"agentPath.format.multiLine": "@{path}#L{start}-{end}",

// path:line, which VS Code's terminal also turns into a link: src/auth/session.ts:14-16
"agentPath.format.noSelection": "{path}",
"agentPath.format.singleLine": "{path}:{line}",
"agentPath.format.multiLine": "{path}:{start}-{end}",

// Pin the reference to a commit: @src/auth/session.ts lines 14-16 @ a1b2c3d
"agentPath.git.include": true,
"agentPath.git.format": " @ {shortCommit}"
```

## Development

```sh
pnpm install
pnpm test       # compile and run the unit tests
pnpm package    # build agent-path-<version>.vsix
pnpm release    # publish to the Marketplace (run pnpm vsce login liamoco first)
```

Press F5 in VS Code to try your changes in an Extension Development Host. Release notes are in [CHANGELOG.md](CHANGELOG.md).
