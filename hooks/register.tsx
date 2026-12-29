import type { EngineInterface, Register } from 'claude-code'

import { SCRIPT_TYPES, blocks, candidates, codeLine, drawsAlike, editorUrl, fileUrl, hasControls, isEditable, isText, mountsOf, opensSafely, parentOf, pathOfUrl, resolvePath, rewrite, sections, windowsPath, wslUrl } from './paths'
import type { Env, Kind, Os, Part, Place, Row, Wsl } from './paths'

/** How long a lookup is trusted: a file rarely vanishes, a missing one may appear soon. */
const HIT_MS = 60_000
const MISS_MS = 3_000
/** The most lookups per message, and entries remembered. */
const MAX_LOOKUPS = 1_000
const LOOKUPS_AT_ONCE = 32
const MAX_CACHE = 5_000
/** A disconnected drive must not hold up the drawing of a reply. */
const LOOKUP_TIMEOUT_MS = 400

/**
 * Asks Windows which program opens the given file types. Reading the registry
 * is not enough: it does not say when the system shows "Open with" instead.
 */
const ASK_OPENERS = `
Add-Type -TypeDefinition @'
using System.Text; using System.Runtime.InteropServices;
public static class Opener {
  [DllImport("Shlwapi.dll", CharSet = CharSet.Unicode)]
  static extern uint AssocQueryStringW(uint flags, uint what, string ext, string verb, StringBuilder text, ref uint size);
  public static string Of(string ext) {
    uint size = 2048; var text = new StringBuilder(2048);
    return AssocQueryStringW(0, 1, ext, null, text, ref size) == 0 ? text.ToString() : "";
  }
}
'@
foreach ($t in $env:CLICKABLE_TYPES.Split(' ')) { $t + '=' + [Opener]::Of('.' + $t) }`

/** Programs that run the file they open instead of showing it. */
const INTERPRETER =
  /^"?(?:%1|[^"]*?(?:^|[\\/"])(?:wscript|cscript|mshta|pyw?|python[\w.]*|ipython\d*|node|deno|bun|tsx|ts-node|javaw?|groovy\w*|ruby\w*|w?perl|php[\w-]*|lua[\w.]*|wlua|rscript|julia|runghc|ghci?|winghci|w?erl|escript|iex|elixir|bash|git-bash|zsh|sh|mintty|wsl|wt|cmd|powershell|pwsh|autohotkey\w*|autoit\w*|rundll32|regsvr32|msiexec)(?:\.exe)?(?:["\s]|$))/i

/** The script types that, by the system's answer, an ordinary program opens. */
export function editableOf(answer: string): string[] {
  return answer
    .split(/\r?\n/)
    .map(line => /^(\w+)=(.+)$/.exec(line.trim()))
    .filter(m => m !== null && !INTERPRETER.test(m[2]!.trim()))
    .map(m => m![1]!.toLowerCase())
}

/** The narrowest window in which Claude Code shows a file beside the chat. */
const PANEL_COLUMNS = 110

/** Where each editor lies, and the scheme of the addresses it answers. */
const EDITORS = {
  vscode: {
    scheme: 'vscode',
    windows: ['Microsoft VS Code/Code.exe'],
    macos: ['/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'],
    linux: ['/usr/bin/code', '/usr/share/code/bin/code', '/snap/bin/code'],
  },
  cursor: {
    scheme: 'cursor',
    windows: ['cursor/Cursor.exe'],
    macos: ['/Applications/Cursor.app/Contents/Resources/app/bin/cursor'],
    linux: ['/usr/bin/cursor', '/usr/share/cursor/bin/cursor'],
  },
} as const

type Editor = { scheme: string; exe: string }
type Machine = { os: Os; wsl: Wsl | undefined; home: string | undefined; systemRoot: string; isInVsCode: boolean; editor: Editor | undefined }

/** What the person chose in /config. */
let settings = { isPanelOn: true, editor: 'vscode' }
/** The whole window's width. A reply's own is less while the panel is open. */
let windowColumns = 0

let machine: Promise<Machine> | undefined
let editable: ReadonlySet<string> = new Set()
let isAsked = false
/** What is at a path, and where it leads when it or a folder on the way is a link. */
const known = new Map<string, { kind: Kind | undefined; real: string | undefined; until: number }>()
/** The working directory when a reply was first drawn: a later `cd` breaks no links. */
const cwds = new Map<string, string | undefined>()

function machineOf($: EngineInterface): Promise<Machine> {
  return (machine ??= readMachine($))
}

async function readMachine($: EngineInterface): Promise<Machine> {
  const { sysname } = await $.session.machine()
  const os: Os = sysname === 'Windows_NT' ? 'windows' : sysname === 'Darwin' ? 'macos' : 'linux'
  const home = os === 'windows' ? await $.env.get('USERPROFILE') : await $.env.get('HOME')
  const root = os === 'windows' ? await $.env.get('SystemRoot') : undefined
  const wsl = os === 'linux' ? await readWsl($) : undefined
  return {
    os,
    wsl,
    home,
    systemRoot: root !== undefined && /^[A-Za-z]:\\/.test(root) ? root : 'C:\\Windows',
    isInVsCode: (await $.env.get('TERM_PROGRAM')) === 'vscode',
    editor: await (wsl ? findEditorFromWsl($, wsl) : findEditor($, os)),
  }
}

/** How Windows reaches the files, when this Linux is WSL and has the drive with Windows on it. */
async function readWsl($: EngineInterface): Promise<Wsl | undefined> {
  const distro = await $.env.get('WSL_DISTRO_NAME')
  if (distro === undefined || !/^[\w.-]+$/.test(distro)) return undefined
  const mounts = await $.fs.read('/proc/mounts').then(table => mountsOf(table, distro), () => [])
  return mounts.some(mount => mount.windows === 'C:') ? { distro, mounts } : undefined
}

/**
 * The chosen editor on Windows. WSL puts the folders of Windows' PATH in its
 * own, and both editors have one there: `.../Microsoft VS Code/bin`.
 */
async function findEditorFromWsl($: EngineInterface, wsl: Wsl): Promise<Editor | undefined> {
  if (!(settings.editor in EDITORS)) return undefined
  const { scheme, windows } = EDITORS[settings.editor as keyof typeof EDITORS]
  const folders = ((await $.env.get('PATH')) ?? '').split(':')
  for (const place of windows) {
    const name = `/${place.slice(0, place.indexOf('/'))}/`.toLowerCase()
    for (const folder of folders) {
      const at = folder.toLowerCase().indexOf(name)
      const exe = at < 0 ? undefined : resolvePath(`${folder.slice(0, at)}/${place}`, { os: 'linux', wsl })
      if (exe === undefined || windowsPath(exe, wsl)?.startsWith('//') !== false) continue
      if (await $.fs.stat(exe).then(s => s.kind === 'file', () => false)) return { scheme, exe }
    }
  }
  return undefined
}

/** The chosen editor, if it is installed. */
async function findEditor($: EngineInterface, os: Os): Promise<Editor | undefined> {
  if (!(settings.editor in EDITORS)) return undefined
  const { scheme, [os]: places } = EDITORS[settings.editor as keyof typeof EDITORS]
  const local = os === 'windows' ? await $.env.get('LOCALAPPDATA') : undefined
  const shared = os === 'windows' ? await $.env.get('ProgramFiles') : undefined
  const roots = os === 'windows' ? [local && `${local}/Programs/`, shared && `${shared}/`] : ['']
  for (const root of roots) {
    for (const place of places) {
      const exe = resolvePath(`${root ?? ''}${place}`, { os })
      if (root === undefined || exe === undefined) continue
      if (await $.fs.stat(exe).then(s => s.kind === 'file', () => false)) return { scheme, exe }
    }
  }
  return undefined
}

/** A path as a Windows program takes it. */
const forWindows = (abs: string, wsl: Wsl | undefined) => ((wsl && windowsPath(abs, wsl)) ?? abs).replaceAll('/', '\\')

/**
 * Programs go by their full path and start in the Windows folder: by name,
 * Windows would first look in the project, where one may have been planted.
 */
async function powershell($: EngineInterface, script: string, variables: Record<string, string>) {
  const { systemRoot, wsl } = await machineOf($)
  const env = { ...variables, CLICKABLE_EXPLORER: `${systemRoot}\\explorer.exe` }
  const exe = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  // WSL starts it by its Linux path, and hands it only the variables named in WSLENV.
  const here = (path: string) => (wsl && resolvePath(path, { os: 'linux', wsl })) ?? path
  return $.process.run([here(exe), '-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: here(systemRoot),
    env: wsl ? { ...env, WSLENV: Object.keys(env).join(':') } : env,
  })
}

/** Once per session, in the background: until it answers, scripts link to their folder only. */
async function askOpeners($: EngineInterface) {
  if (isAsked) return
  isAsked = true
  const { exitCode, stdout } = await powershell($, ASK_OPENERS, { CLICKABLE_TYPES: SCRIPT_TYPES.join(' ') })
  if (exitCode !== 0) return
  editable = new Set(editableOf(stdout))
  if (editable.size > 0) $.ui.invalidate('ui.render')
}

async function lookUp($: EngineInterface, paths: string[]) {
  const now = await $.clock.now()
  if (known.size > MAX_CACHE) known.clear()
  const wanted = paths.filter(path => (known.get(path)?.until ?? -1) < now).slice(0, MAX_LOOKUPS)
  let isStuck = false
  // In small groups, and none after one that hung: each takes a thread with it.
  for (let i = 0; i < wanted.length && !isStuck; i += LOOKUPS_AT_ONCE) {
    await Promise.all(
      wanted.slice(i, i + LOOKUPS_AT_ONCE).map(async path => {
        const stat = $.fs.stat(path, { resolve: true }).then(
          s => (s.kind === 'other' || s.realPath === undefined ? undefined : { kind: s.kind, real: s.realPath }),
          () => undefined,
        )
        const late = $.clock.sleep(LOOKUP_TIMEOUT_MS).then(
          () => 'late' as const,
          () => 'late' as const,
        )
        const answer = await Promise.race([stat, late])
        const found = answer === 'late' ? undefined : answer
        if (answer === 'late') isStuck = true
        // One that hung is not asked again soon.
        known.set(path, { kind: found?.kind, real: found?.real, until: now + (found || answer === 'late' ? HIT_MS : MISS_MS) })
      }),
    )
  }
}

const isScript = (path: string) => (SCRIPT_TYPES as readonly string[]).includes(path.slice(path.lastIndexOf('.') + 1).toLowerCase())

/** Looks up the paths in a text and returns them with what `rewrite` needs. */
async function prepare($: EngineInterface, text: string, requestId: string | undefined, isCode: boolean): Promise<{ env: Env & Required<Pick<Env, 'urlOf'>>; address: Required<Env>['urlOf']; paths: string[] }> {
  const { os, home, wsl, editor, isInVsCode } = await machineOf($)
  const key = requestId ?? ''
  if (key === '' || !cwds.has(key)) cwds.set(key, await $.session.cwd().catch(() => undefined))
  const ctx = { os, home, wsl, cwd: cwds.get(key) }

  const paths = candidates(text, ctx, isCode)
  const look = (abs: string) => known.get(abs)?.kind
  if (paths.length > 0) await lookUp($, paths)
  // Their folders too: a folder may be a link to something a click would run.
  await lookUp($, [...new Set(paths.filter(path => look(path) !== undefined).map(parentOf))])
  // Under WSL it is Windows that opens the file, so its rules hold.
  const opener = wsl ? 'windows' : os
  const opens = (abs: string, kind: Kind) => {
    const real = resolvePath(known.get(abs)?.real ?? '', ctx)
    return real !== undefined && opensSafely(abs, kind, opener, editable) && opensSafely(real, kind, opener, editable)
  }
  if (opener === 'windows' && !isAsked && paths.some(path => look(path) === 'file' && isScript(path))) void askOpeners($).catch(() => undefined)
  const lineHref = (abs: string, at: Place) =>
    editor && isEditable(abs) && resolvePath(known.get(abs)?.real ?? '', ctx) !== undefined ? editorUrl(editor.scheme, abs, at, wsl) : undefined
  // Under WSL the terminal runs on Windows, except the one of VS Code. A Linux
  // file has an address there too, but in markdown Claude Code takes the
  // `wsl.localhost` in it for a folder of the project. A `Link` keeps it.
  const address = (abs: string, kind: Kind) => (wsl && !isInVsCode ? wslUrl(abs, kind, wsl) : fileUrl(abs, kind))
  const urlOf = (abs: string, kind: Kind) => {
    const url = address(abs, kind)
    return isCode || url?.startsWith('file:///') ? url : undefined
  }
  return { env: { ctx, look, opens, urlOf, lineHref }, address, paths }
}

/**
 * Opens a file or folder, or shows a file selected in its folder. On Windows
 * through PowerShell: Explorer started directly gets a hidden window from
 * Claude Code. The path travels in a variable, never in the command's text.
 * Folders go to Explorer itself: asked to open `docs`, Windows would rather run
 * a `docs.exe` beside it.
 */
async function openPath($: EngineInterface, abs: string, how: 'file' | 'folder' | 'select') {
  const { os, wsl } = await machineOf($)
  const run = () => {
    if (os === 'windows' || wsl) {
      const explorer = (option: string) =>
        `Start-Process -FilePath $env:CLICKABLE_EXPLORER -ArgumentList ('${option}' + [char]34 + $env:CLICKABLE_PATH + [char]34) -ErrorAction Stop`
      const script = how === 'file' ? 'Invoke-Item -LiteralPath $env:CLICKABLE_PATH -ErrorAction Stop' : explorer(how === 'select' ? '/select,' : '')
      return powershell($, script, { CLICKABLE_PATH: forWindows(abs, wsl) })
    }
    if (os === 'macos') return $.process.run(how === 'select' ? ['/usr/bin/open', '-R', abs] : ['/usr/bin/open', abs], { cwd: '/' })
    return $.process.run(['xdg-open', how === 'select' ? parentOf(abs) : abs], { cwd: '/' })
  }
  const result = await run().catch(() => undefined)
  if (result?.exitCode !== 0) $.ui.toast(`Could not open ${abs}`)
}

/** Opens a file in the editor at a line. The editor shows a file and never runs it. */
async function openAtLine($: EngineInterface, editor: Editor, abs: string, at: Place) {
  const { os, wsl } = await machineOf($)
  const place = `:${at.line}${at.column === undefined ? '' : `:${at.column}`}`
  const run = () => {
    if (os !== 'windows' && !wsl) return $.process.run([editor.exe, '--goto', abs + place], { cwd: '/' })
    // A Linux file opens through the editor's own connection to WSL, by its Linux path.
    const isRemote = wsl !== undefined && windowsPath(abs, wsl)?.startsWith('//') === true
    const remote = isRemote ? "'--remote ' + $env:CLICKABLE_REMOTE + ' " : "'"
    return powershell($, `Start-Process -FilePath $env:CLICKABLE_EDITOR -ArgumentList (${remote}--goto ' + [char]34 + $env:CLICKABLE_PATH + [char]34) -ErrorAction Stop`, {
      CLICKABLE_EDITOR: forWindows(editor.exe, wsl),
      CLICKABLE_PATH: (isRemote ? abs : forWindows(abs, wsl)) + place,
      ...(isRemote ? { CLICKABLE_REMOTE: `wsl+${wsl.distro}` } : {}),
    })
  }
  const result = await run().catch(() => undefined)
  if (result?.exitCode !== 0) $.ui.toast(`Could not open ${abs}${place}`)
}

/**
 * Whether Claude Code itself would show the session's files beside the chat:
 * fullscreen, a wide window, not VS Code's terminal, inside a git repository.
 */
async function hasPanel($: EngineInterface, cwd: string | undefined, columns: number): Promise<boolean> {
  if (!settings.isPanelOn || cwd === undefined || Math.max(windowColumns, columns) < PANEL_COLUMNS) return false
  if ((await machineOf($)).isInVsCode) return false
  const gits: string[] = []
  for (let dir = cwd; ; dir = parentOf(dir)) {
    gits.push(`${dir.replace(/\/$/, '')}/.git`)
    if (parentOf(dir) === dir || dir.endsWith('/')) break
  }
  await lookUp($, gits)
  return gits.some(git => known.get(git)?.kind !== undefined)
}

const isLinked = (lines: Part[][]) => lines.some(parts => parts.some(part => part.url !== undefined))

/**
 * A code block split into lines with a path, which the mod draws, and stretches
 * without one, which the engine draws so they keep their colors. The engine
 * trims blank lines off a stretch's ends, so those are the mod's as well.
 */
function codeRows(lines: Part[][]): (Part[] | string)[] {
  const rows: (Part[] | string)[] = []
  let plain: string[] = []
  const flush = () => {
    const isBlank = (line: string | undefined) => line !== undefined && line.trim() === ''
    let after = 0
    while (isBlank(plain[0])) rows.push([{ text: plain.shift() || ' ' }])
    while (isBlank(plain.at(-1))) after += plain.pop() === undefined ? 0 : 1
    if (plain.length > 0) rows.push(plain.join('\n'))
    for (; after > 0; after--) rows.push([{ text: ' ' }])
    plain = []
  }
  for (const parts of lines) {
    if (!isLinked([parts])) {
      plain.push(parts.map(part => part.text).join(''))
      continue
    }
    flush()
    rows.push(parts)
  }
  flush()
  return rows
}

export const register: Register = (on, options) => {
  settings = { isPanelOn: options.show_in_panel !== false, editor: String(options.editor ?? 'vscode') }
  machine = undefined

  on('ui.render', { component: 'Underlay' }, ($, e, next) => {
    windowColumns = e.props.columns
    return next(e)
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const { text } = e.props
    if (e.surface !== 'terminal' || !/[\\/]/.test(text) || hasControls(text)) return next(e)

    const { env: base, address, paths } = await prepare($, text, e.requestId, false)
    const { ctx, look, opens } = base
    const { editor } = await machineOf($)
    const isFullscreen = e.viewport?.isFullscreen === true && !e.props.isSummary

    // In fullscreen a click reaches the mod, except on the names left to Claude
    // Code: it shows those files beside the chat, at the line after `#L`. The
    // `?` keeps the line out of the path a terminal opens on Ctrl+click.
    const cwd = resolvePath('.', ctx)
    const isBeside = isFullscreen && (await hasPanel($, cwd, e.viewport?.columns ?? 0))
    const same = (path: string) => (ctx.os === 'windows' ? path.toLowerCase() : path)
    const isInProject = (abs: string) => cwd !== undefined && same(abs).startsWith(`${same(cwd).replace(/\/$/, '')}/`)
    const isForPanel = (abs: string) => isBeside && isInProject(abs) && isText(abs)
    const leftToPanel = new Set<string>()
    // The mod answers the click, so a path needs no address the terminal knows.
    const urlOf = (abs: string, kind: Kind) => base.urlOf(abs, kind) ?? fileUrl(abs, kind)
    const env: Env = !isFullscreen
      ? base
      : {
          ...base,
          urlOf,
          fileHref: (abs, at) => {
            if (!isForPanel(abs)) return urlOf(abs, 'file')
            const url = `${fileUrl(abs, 'file')}${at ? `?#L${at.line}` : ''}`
            leftToPanel.add(url)
            return url
          },
          lineHref: (abs, at) => (base.lineHref?.(abs, at) === undefined ? undefined : `${urlOf(abs, 'file')}?edit#L${at.line}${at.column === undefined ? '' : `:${at.column}`}`),
        }
    const drawn = rewrite(text, env)
    // On the main screen no click reaches the mod, so there it draws the blocks
    // with an address that Claude Code's markdown would break.
    const parts = sections(text)
    const isSplit = !isFullscreen && !e.props.isSummary && ctx.wsl !== undefined
    const pieces = parts.map(part => (part.code || !isSplit ? [part.text] : blocks(part.text, { ...base, urlOf: address })))
    // A `Markdown` of the mod's own takes no address of an editor.
    const { lineHref: _, ...noLines } = env
    const markdownEnv = isFullscreen ? env : noLines
    const all = pieces.flat()
    const hasRows = all.some(piece => typeof piece !== 'string') && all.every(piece => typeof piece !== 'string' || drawsAlike(rewrite(piece, markdownEnv)))
    if (!hasRows && drawn === text) return next(e)
    if (!hasRows && !isFullscreen) return next({ ...e, props: { ...e.props, text: drawn } })

    // When the reply names one file of a folder, a click on the folder selects it.
    const files = new Map<string, string[]>()
    for (const path of paths) {
      const kind = look(path)
      if (kind === undefined || (kind === 'dir' && opens(path, kind))) continue
      files.set(parentOf(path), [...(files.get(parentOf(path)) ?? []), path])
    }
    const links = [...new Set([...drawn.matchAll(/\]\((file:\/\/[^)]*)\)/g)].map(m => m[1]!))].filter(url => isFullscreen && !leftToPanel.has(url)).slice(0, 256)
    const { Box, Link, Markdown, Text } = $.ui.resolve(e)
    const onLinkPress = async (link: { href: string }) => {
      const [, url = '', line, column] = /^([^?#]*)(?:\?edit#L(\d+)(?::(\d+))?)?/.exec(link.href) ?? []
      const target = pathOfUrl(url, ctx)
      if (target === undefined) return
      if (line !== undefined) {
        if (editor) await openAtLine($, editor, target, { line: Number(line), column: column === undefined ? undefined : Number(column) })
        return
      }
      const [file, ...more] = files.get(target) ?? []
      if (file !== undefined && more.length === 0) return openPath($, file, 'select')
      const kind = file === undefined ? look(target) : 'dir'
      if (kind !== undefined && opens(target, kind)) await openPath($, target, kind === 'dir' ? 'folder' : 'file')
    }

    // A `Markdown` of the mod's own raises no `CodeBlock`, so code blocks with
    // paths are placed between the pieces of the reply.
    const body = []
    let pending: string[] = []
    const flush = () => {
      const md = pending.join('\n')
      pending = []
      if (md.trim() === '') {
        if (md !== '' || body.length > 0) body.push(<Text> </Text>)
        return
      }
      body.push(
        <Box flexDirection="column" marginTop={/^\s*\n/.test(md) ? 1 : 0} marginBottom={/\n\s*$/.test(md) ? 1 : 0}>
          {links.length > 0 ? (
            <Markdown key={`reply${body.length || ''}`} text={rewrite(md, markdownEnv)} pressableLinks={links} onLinkPress={onLinkPress} />
          ) : (
            <Markdown text={rewrite(md, markdownEnv)} />
          )}
        </Box>,
      )
    }
    // In the colors of Claude Code. Its links have the terminal's own blue, which
    // a mod cannot name: `ide` is the theme's blue.
    const drawRow = ({ marker, spans }: Row) => (
      <Box flexDirection="row">
        {marker === '' ? null : <Text>{marker}</Text>}
        <Box flexShrink={1}>
          <Text>
            {spans.map(({ text, url, code, bold, italic }) => {
              const color = code ? 'permission' : url === undefined ? undefined : 'ide'
              const styled = <Text {...(color && { color })} {...(bold && { bold })} {...(italic && { italic })}>{text}</Text>
              return url === undefined ? styled : <Link href={url}>{styled}</Link>
            })}
          </Text>
        </Box>
      </Box>
    )
    const sources = parts.flatMap(part => part.code?.source ?? [])
    const code = sources.length > 0 ? (await prepare($, sources.join('\n'), e.requestId, true)).env : undefined
    const codeEnv: Env | undefined = code && { ...code, fileHref: abs => (isForPanel(abs) ? fileUrl(abs, 'file') : code.urlOf(abs, 'file')) }
    for (const [i, part] of parts.entries()) {
      const lines = part.code && codeEnv ? part.code.source.split('\n').map(line => codeLine(line, codeEnv)) : []
      if (!part.code || !isLinked(lines)) {
        for (const piece of pieces[i]!) {
          if (typeof piece === 'string') {
            pending.push(piece)
            continue
          }
          if (pending.length > 0) flush()
          body.push(...piece.map(drawRow))
        }
        continue
      }
      const { open, close } = part.code
      if (pending.length > 0) flush()
      for (const row of codeRows(lines)) {
        body.push(
          typeof row === 'string' ? (
            <Markdown text={`${open}\n${row}\n${close}`} />
          ) : (
            <Text>{row.map(({ text, url }) => (url === undefined ? text : <Link href={url}>{text}</Link>))}</Text>
          ),
        )
      }
    }
    if (pending.length > 0) flush()
    return (
      <Box flexDirection="row">
        <Text color="text">{e.props.isFirstOfReply ? (ctx.os === 'macos' ? '⏺ ' : '● ') : '  '}</Text>
        <Box flexDirection="column" flexGrow={1} flexShrink={1}>
          {body}
        </Box>
      </Box>
    )
  }).catch(($, e, next) => next(e)) // a failure here must never hide a reply

  // Markdown has no links inside a code block, so the mod draws the lines that
  // hold a path. The engine draws the others, so they keep their colors.
  on('ui.render', { component: 'CodeBlock' }, async ($, e, next) => {
    const { source, isClosed } = e.props
    if (!isClosed || !/[\\/]/.test(source) || hasControls(source)) return next(e)

    const { env } = await prepare($, source, e.requestId, true)
    const lines = source.split('\n').map(line => codeLine(line, env))
    if (!isLinked(lines)) return next(e)

    const { Box, Link, Text } = $.ui.resolve(e)
    const rows = []
    for (const row of codeRows(lines)) {
      rows.push(
        typeof row === 'string' ? (
          await next({ ...e, props: { ...e.props, source: row } })
        ) : (
          <Text>{row.map(({ text, url }) => (url === undefined ? text : <Link href={url}>{text}</Link>))}</Text>
        ),
      )
    }
    return <Box flexDirection="column">{rows}</Box>
  }).catch(($, e, next) => next(e))
}
