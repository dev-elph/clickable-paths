# Changelog

What changed in each version of clickable-paths, newest first. Versions follow
[semver](https://semver.org): a new minor for new things, a new patch for fixes.
`claude plugin list` shows the version you have.

## Unreleased

### New

- WSL: links lead to where Windows finds the file, and a click in fullscreen opens it there. Before, every click failed except the one that shows a project file in the panel. On the main screen, Linux files get a link on the line number and in code blocks only: see [WSL](README.md#wsl).

### Security

- Under WSL, the rules for what a click may open are those of Windows, not of Linux.

### Fixed

- In `inline code`, a file without a link and its line number, such as `LICENSE:3`, showed two extra backticks between them.

## [0.2.0] - 2026-12-17

### New

- The line number is a link of its own: a click on `:42` in `main.ts:42` opens VS Code or Cursor at that line.
- In fullscreen, a click on a file of your project shows it in Claude Code's own panel, now for `C:\...` paths as well.
- Two settings in `/config`: whether project files open in the panel, and which editor opens line numbers.

### Fixed

- A bare folder such as `src/` was not a link.

## [0.1.1] - 2026-12-17

### Security

- On Windows, a click could run a program planted in a repository, such as `LICENSE.exe` beside `LICENSE`, `docs.exe` beside `docs/` or the repository's own `explorer.exe`. Now only known, harmless file types open, a file without an extension is never a link, and folders open with the Explorer that belongs to Windows.
- Links on disk are judged by where they lead.
- Paths that mount a network drive, names that Windows misreads and characters that reorder text are skipped.

### Fixed

- Text crafted to be slow to search no longer holds up a reply for seconds.

## [0.1.0] - 2026-12-17

The first version.

### New

- File and folder paths in Claude's replies become links: click the folder part to open the folder, the name to open the file.
