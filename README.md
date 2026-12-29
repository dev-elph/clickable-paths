# clickable-paths

[![test](https://github.com/dev-elph/clickable-paths/actions/workflows/test.yml/badge.svg)](https://github.com/dev-elph/clickable-paths/actions/workflows/test.yml)

**A Claude Code mod that turns the file paths in Claude's replies into links. Click the folder part to open the folder, the name to open the file, the line number to open your editor at that line.**

![A reply with three paths, split into links to the folder, the file and the line](assets/demo.svg)

**Website: [clickable-paths.elph.dev](https://clickable-paths.elph.dev)**

Claude Code can show a file beside the chat when you click its path, but only in fullscreen, in a window at least 110 columns wide, inside a git repository, for files of that project. On Windows it finds relative paths such as `src/main.ts`, but not `C:\...`. The main screen, folders and files of other projects are plain text. Some terminals, such as iTerm2 and Ghostty, find paths in that text by themselves. Windows Terminal only finds web addresses, so there you end up copying paths by hand ([anthropics/claude-code#79839](https://github.com/anthropics/claude-code/issues/79839)).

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

While installing, Claude Code may warn that "a hook may approve or rewrite every tool call" and that it "couldn't check what this hook does". It said the same of an empty test mod that only hooks drawing. This mod hooks only `ui.render`, the drawing of replies, and no tool calls: `claude plugin validate .` in a copy of this repository lists its hooks.

Start a new session, or run `/reload-plugins` in an open one. To turn it off: `claude plugin disable clickable-paths@dev-elph`.

## What becomes a link

| Where | Spellings |
| --- | --- |
| Windows | `C:/x`, `C:\x`, `/c/x` (Git Bash) |
| macOS, Linux | `/Users/x`, `/home/x` |
| WSL | `/home/x`, `/mnt/c/x`, `C:\x`, `\\wsl.localhost\Ubuntu\x` |
| Everywhere | `~/x`, `./x`, `../x`, `src/x.ts` |

- **Only paths that exist.** Each one is checked on disk first, so `and/or` stays text and there are no dead links.
- **In prose, tables, `inline code` and code blocks**, including paths inside a command such as `git add src/main.ts`.
- **With spaces and accents** in their names.
- **With a line number.** In `main.ts:42` the number is a link of its own, if your editor (VS Code unless you [choose another](#settings)) is installed.
- **Existing markdown links to files** get a full address, because a terminal cannot resolve a relative one.

## What a click does

![Without the mod, clicking a path does nothing. With it, the folder, the file and the line open.](assets/demo.gif)

*An animation, not a recording. In your terminal the text looks the same as before.*

| | Main screen | Fullscreen (`/tui fullscreen`) |
| --- | --- | --- |
| How | Ctrl+click (Cmd+click on macOS) | click |
| File name | opens the file | shows a file of your project in Claude Code's own panel, if the window is wide enough for it; otherwise opens the file |
| Line number | opens your editor at the line | the same |
| Folder part | opens the folder | opens the folder, with the file selected if it is the only one the reply names there |
| In a code block | the same | Ctrl+click; a plain click on a file of your project shows the panel |

In fullscreen, click once: a double click selects the text. Where the panel opens, Ctrl+click still opens the file itself in Windows Terminal.

### Apple Terminal

If you see addresses in parentheses, such as `paths.ts (file:///Users/...)`, Claude Code has decided that your terminal has no hyperlinks. It does so in Apple Terminal, where a click then does nothing. Turn the links on when you start Claude Code, and use fullscreen:

```
FORCE_HYPERLINK=1 claude
/tui fullscreen
```

Then click without Cmd. On the main screen the links look right, but Apple Terminal does not open them. iTerm2 and the terminal of VS Code need none of this.

### WSL

Under WSL, Claude Code runs in Linux, while your terminal, Explorer and editor run on Windows and know the same files by other names. The mod translates between the two:

| | Main screen | Fullscreen |
| --- | --- | --- |
| Files on a Windows drive (`/mnt/c/...`) | folder, name and line number | the same |
| Linux files (`/home/...`) | folder, name and line number in paragraphs, lists and code blocks; only the line number in headings, tables and quotes | folder, name and line number |

- **On the main screen the mod draws some lines itself.** Claude Code (as of 2.1.358) turns the address Windows needs for a Linux file, `file://wsl.localhost/...`, into a path that does not exist. So the mod draws the paragraphs and lists with such a path, and only when it is sure to match Claude Code character for character. The blue of the links in them may differ a little. In such a reply, line numbers in headings, tables and quotes are not links.
- **In fullscreen, click without Ctrl.** A plain click reaches the mod and works. Ctrl+click on a Linux file goes to Windows Terminal, which says that the link type is not supported.
- **The line number of a Linux file** opens in VS Code through its WSL extension.
- **VS Code asks once** whether to allow the host `wsl.localhost`, when a Linux file first opens in it by its name.
- **A click in fullscreen takes a second or two**, because it starts Windows PowerShell.

## Settings

In Claude Code, run `/config`:

| Setting | Values |
| --- | --- |
| Show project files in the panel | `true` (default), or `false` to always open the file itself |
| Editor for line numbers | `vscode` (default), `cursor`, or `none` |

## Safety

A reply can name any file, including one planted in a repository you just cloned. So a click must never run anything:

- **Only known file types open**: documents, data, source code, images, audio and video. For everything else, such as `.exe`, `.bat`, `.msi`, `.app`, `.csproj`, archives or an unknown type, only the folder is a link.
- **The name of a file without an extension is never a link.** Asked to open `LICENSE`, Windows runs a `LICENSE.exe` lying beside it.
- **A line number goes to your editor**, which shows a file and never runs it. So `build.sh:12` has a link even where `build.sh` has none.
- **Scripts are linked only when that is safe.** On Windows the mod asks the system what opens `.js`, `.py`, `.sh` and other script types. If it is an interpreter, only the folder is a link. Under WSL the rules are those of Windows, which opens the file.
- **Links on disk are followed first.** A `notes.md` that leads to a program or to a server is not linked.
- **Network paths are skipped.** Checking `\\server\share` would contact another computer. Under WSL, the files of your own distribution at `\\wsl.localhost` are not skipped.
- **Nothing leaves your machine.** No network calls and no telemetry. The stored conversation, `/copy` and what Claude sees stay as they were.

What opens is as safe as opening it by hand, no safer: an HTML file runs in your browser, and a Word or Excel file from a stranger is still a stranger's. Links that Claude writes itself to places that do not exist on your disk are left as they are.

Found a way around this? Please [report it privately](https://github.com/dev-elph/clickable-paths/security/advisories/new).

## Limits

- Only Claude's replies are covered, not the output of tools.
- In the terminal of VS Code on macOS, files and folders open in VS Code itself.
- Your terminal may ask before it opens the editor for a line number.
- The Cursor setting has not been tried with Cursor itself.
- In a code block, lines with a path lose their syntax colors. A code block inside a list gets no links.
- Clicking has been tested with Claude Code 2.1.351 on Windows 11 and on macOS 26.2, in iTerm2 3.7.10, [Apple Terminal](#apple-terminal) (fullscreen only) and the terminal of VS Code. Under WSL 2, clicks have been tested with Claude Code 2.1.358 on Ubuntu 26.04: on the main screen in Windows Terminal, and in fullscreen. On other Linux systems only the automated tests have been run. [Reports are welcome](https://github.com/dev-elph/clickable-paths/issues).

## How it works

The mod hooks `ui.render` for `AssistantMessage` and `CodeBlock`. It finds path-like text, resolves it against the session's working directory, checks it on disk and hands the engine the same text with `file://` and `vscode://` links in it. Claude Code then writes them as [OSC 8 hyperlinks](https://gist.github.com/egmontkob/eb114294efbcd5adb1944c9f3cb5feda). In fullscreen, clicks come to the mod, which opens the file, folder or editor itself.

- [`hooks/paths.ts`](hooks/paths.ts): finding, resolving and splitting paths. No engine calls.
- [`hooks/register.tsx`](hooks/register.tsx): disk checks, drawing and clicks.

## Development

```
claude --plugin-dir .       # run it from this folder
claude plugin validate .
claude plugin test .
```

## Changelog

What changed in each version: [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
