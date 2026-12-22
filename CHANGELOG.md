# Change Log

## 0.2.0

- **Send to pockagent**: opens a new [pockagent](https://pockagent.com) chat with `@path:14-16` mentions, which pockagent attaches as those lines, from the editor, explorer or tabs
- **Ask pockagent…**: asks about the selected code and streams the reply into a panel beside it, with follow-ups in the same chat
- Lightbulb actions on errors and warnings: ask pockagent about the problem, or send it there
- `agentPath.preset: "pockagent"` copies references in pockagent's form, and the `{mention}` variable writes one in any template
- `vscode://liamoco.agent-path/open?lines=14-16&path=…` opens a file with the lines selected, and `{editorLink}` writes that link
- pockagent's commands only show on a Mac with pockagent installed (`agentPath.pockagent.show`)
- The extension now starts when VS Code finishes starting up, so the lightbulb is ready, and when a link opens it
- New icon

## 0.1.0

- Initial release
- Copy `@path` references with line ranges (`⌘⌥C` / `Ctrl+Alt+C`), from the editor, explorer or tabs
- Copy with the selected code as a fenced block (`⌘⌥⇧C` / `Ctrl+Alt+Shift+C`)
- Customisable templates for files, lines, ranges, combined selections and notebook cells
- Optional extras: enclosing symbol, git branch and commit, permalink, uncommitted diff, errors and warnings
- Saves unsaved files before copying so line numbers match what agents read
- Folders, notebooks and paths with spaces
- Optional limit on snippet length (`agentPath.snippet.maxLines`)
