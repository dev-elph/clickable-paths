# clickable-paths

[![test](https://github.com/dev-elph/clickable-paths/actions/workflows/test.yml/badge.svg)](https://github.com/dev-elph/clickable-paths/actions/workflows/test.yml)

**A Claude Code mod that turns the file paths in Claude's replies into links. Click the folder part to open the folder, click the name to open the file.**

![A reply with three paths, each split into a folder link and a file link](assets/demo.svg)

Claude Code prints most paths as plain text. Some terminals, such as iTerm2 and Ghostty, find paths in that text by themselves. Windows Terminal only finds web addresses, so there you end up copying paths by hand ([anthropics/claude-code#79839](https://github.com/anthropics/claude-code/issues/79839)).

This mod makes the links itself, so they work in any terminal that supports hyperlinks. No character of the reply changes.

## Install

You need Claude Code 2.1.287 or later. In Claude Code:

```
/plugin install clickable-paths --marketplace dev-elph/clickable-paths
```

Or from your shell:

```
claude plugin marketplace add dev-elph/clickable-paths
claude plugin install clickable-paths@dev-elph
```

Start a new session, or run `/reload-plugins` in an open one. To turn it off: `claude plugin disable clickable-paths@dev-elph`.

## What becomes a link

| Where | Spellings |
| --- | --- |
| Windows | `C:/x`, `C:\x`, `/c/x` (Git Bash) |
| macOS, Linux | `/Users/x`, `/home/x` |
| Everywhere | `~/x`, `./x`, `../x`, `src/x.ts` |

- **Only paths that exist.** Each one is checked on disk first, so `and/or` stays text and there are no dead links.
- **In prose, tables, `inline code` and code blocks**, including paths inside a command such as `git add src/main.ts`.
- **With spaces and accents** in their names.
- **With a line number.** In `main.ts:42` the number stays next to the link.
- **Existing markdown links to files** get a full address, because a terminal cannot resolve a relative one.

## What a click does

| | Main screen | Fullscreen (`/tui fullscreen`) |
| --- | --- | --- |
| How | Ctrl+click (Cmd+click on macOS) | click |
| File name | opens the file | opens the file |
| Folder part | opens the folder | opens the folder, with the file selected if it is the only one the reply names there |
| In a code block | the same | Ctrl+click, which shows the file in your file manager |

## Safety

A reply can name any file, including one planted in a repository you just cloned. So a click must never run anything:

- **Only known file types open**: documents, data, source code, images, audio and video. For everything else, such as `.exe`, `.bat`, `.msi`, `.app`, `.csproj`, archives or an unknown type, only the folder is a link.
- **Files without an extension are never linked.** Asked to open `LICENSE`, Windows runs a `LICENSE.exe` lying beside it.
- **Scripts are linked only when that is safe.** On Windows the mod asks the system what opens `.js`, `.py`, `.sh` and other script types. If it is an interpreter, only the folder is a link.
- **Links on disk are followed first.** A `notes.md` that leads to a program or to a server is not linked.
- **Network paths are skipped.** Checking `\\server\share` would contact another computer.
- **Nothing leaves your machine.** No network calls and no telemetry. The stored conversation, `/copy` and what Claude sees stay as they were.

What opens is as safe as opening it by hand, no safer: an HTML file runs in your browser, and a Word or Excel file from a stranger is still a stranger's. Links that Claude writes itself to places that do not exist on your disk are left as they are.

Found a way around this? Please [report it privately](https://github.com/dev-elph/clickable-paths/security/advisories/new).

## Limits

- Only Claude's replies are covered, not the output of tools.
- The file opens in its default program, not at the line named.
- In a code block, lines with a path lose their syntax colors. A code block inside a list gets no links.
- Clicking has been tested on Windows 11 with Claude Code 2.1.351. On macOS and Linux only the automated tests have been run. [Reports are welcome](https://github.com/dev-elph/clickable-paths/issues).

## How it works

The mod hooks `ui.render` for `AssistantMessage` and `CodeBlock`. It finds path-like text, resolves it against the session's working directory, checks it on disk and hands the engine the same text with `file://` links in it. Claude Code then writes them as [OSC 8 hyperlinks](https://gist.github.com/egmontkob/eb114294efbcd5adb1944c9f3cb5feda).

- [`hooks/paths.ts`](hooks/paths.ts): finding, resolving and splitting paths. No engine calls.
- [`hooks/register.tsx`](hooks/register.tsx): disk checks, drawing and clicks.

## Development

```
claude --plugin-dir .       # run it from this folder
claude plugin validate .
claude plugin test .
```

## License

[MIT](LICENSE)
