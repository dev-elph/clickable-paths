import type { EngineInterface, Register } from 'claude-code'

import { SCRIPT_TYPES, candidates, codeLine, hasControls, parentOf, pathOfUrl, opensSafely, resolvePath, rewrite, sections } from './paths'
import type { Env, Kind, Os, Part } from './paths'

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

type Machine = { os: Os; home: string | undefined; systemRoot: string }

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
  return { os, home, systemRoot: root !== undefined && /^[A-Za-z]:\\/.test(root) ? root : 'C:\\Windows' }
}

/**
 * Programs go by their full path and start in the Windows folder: by name,
 * Windows would first look in the project, where one may have been planted.
 */
async function powershell($: EngineInterface, script: string, env: Record<string, string>) {
  const { systemRoot } = await machineOf($)
  const exe = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  return $.process.run([exe, '-NoProfile', '-NonInteractive', '-Command', script], {
    cwd: systemRoot,
    env: { ...env, CLICKABLE_EXPLORER: `${systemRoot}\\explorer.exe` },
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
async function prepare($: EngineInterface, text: string, requestId: string | undefined, isCode: boolean): Promise<{ env: Env; paths: string[] }> {
  const { os, home } = await machineOf($)
  const key = requestId ?? ''
  if (key === '' || !cwds.has(key)) cwds.set(key, await $.session.cwd().catch(() => undefined))
  const ctx = { os, home, cwd: cwds.get(key) }

  const paths = candidates(text, ctx, isCode)
  const look = (abs: string) => known.get(abs)?.kind
  if (paths.length > 0) await lookUp($, paths)
  // Their folders too: a folder may be a link to something a click would run.
  await lookUp($, [...new Set(paths.filter(path => look(path) !== undefined).map(parentOf))])
  const opens = (abs: string, kind: Kind) => {
    const real = resolvePath(known.get(abs)?.real ?? '', ctx)
    return real !== undefined && opensSafely(abs, kind, os, editable) && opensSafely(real, kind, os, editable)
  }
  if (os === 'windows' && !isAsked && paths.some(path => look(path) === 'file' && isScript(path))) void askOpeners($).catch(() => undefined)
  return { env: { ctx, look, opens }, paths }
}

/**
 * Opens a file or folder, or shows a file selected in its folder. On Windows
 * through PowerShell: Explorer started directly gets a hidden window from
 * Claude Code. The path travels in a variable, never in the command's text.
 * Folders go to Explorer itself: asked to open `docs`, Windows would rather run
 * a `docs.exe` beside it.
 */
async function openPath($: EngineInterface, abs: string, how: 'file' | 'folder' | 'select') {
  const { os } = await machineOf($)
  const run = () => {
    if (os === 'windows') {
      const explorer = (option: string) =>
        `Start-Process -FilePath $env:CLICKABLE_EXPLORER -ArgumentList ('${option}' + [char]34 + $env:CLICKABLE_PATH + [char]34) -ErrorAction Stop`
      const script = how === 'file' ? 'Invoke-Item -LiteralPath $env:CLICKABLE_PATH -ErrorAction Stop' : explorer(how === 'select' ? '/select,' : '')
      return powershell($, script, { CLICKABLE_PATH: abs.replaceAll('/', '\\') })
    }
    if (os === 'macos') return $.process.run(how === 'select' ? ['/usr/bin/open', '-R', abs] : ['/usr/bin/open', abs], { cwd: '/' })
    return $.process.run(['xdg-open', how === 'select' ? parentOf(abs) : abs], { cwd: '/' })
  }
  const result = await run().catch(() => undefined)
  if (result?.exitCode !== 0) $.ui.toast(`Could not open ${abs}`)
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

export const register: Register = on => {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const { text } = e.props
    if (e.surface !== 'terminal' || !/[\\/]/.test(text) || hasControls(text)) return next(e)

    const { env, paths } = await prepare($, text, e.requestId, false)
    const { ctx, look, opens } = env
    const isFullscreen = e.viewport?.isFullscreen === true && !e.props.isSummary
    const drawn = rewrite(text, env)
    if (drawn === text) return next(e)
    if (!isFullscreen) return next({ ...e, props: { ...e.props, text: drawn } })

    // When the reply names one file of a folder, a click on the folder selects it.
    const files = new Map<string, string[]>()
    for (const path of paths) {
      const kind = look(path)
      if (kind === undefined || (kind === 'dir' && opens(path, kind))) continue
      files.set(parentOf(path), [...(files.get(parentOf(path)) ?? []), path])
    }
    const links = [...drawn.matchAll(/\]\((file:\/\/[^)]*)\)/g)].map(m => m[1]!)
    const { Box, Link, Markdown, Text } = $.ui.resolve(e)
    const onLinkPress = async (link: { href: string }) => {
      const target = pathOfUrl(link.href, ctx)
      if (target === undefined) return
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
          <Markdown key={`reply${body.length || ''}`} text={rewrite(md, env)} pressableLinks={[...new Set(links)].slice(0, 256)} onLinkPress={onLinkPress} />
        </Box>,
      )
    }
    const parts = sections(text)
    const sources = parts.flatMap(part => part.code?.source ?? [])
    const code = sources.length > 0 ? await prepare($, sources.join('\n'), e.requestId, true) : undefined
    for (const part of parts) {
      const lines = part.code && code ? part.code.source.split('\n').map(line => codeLine(line, code.env)) : []
      if (!part.code || !isLinked(lines)) {
        pending.push(part.text)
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
        <Text>{e.props.isFirstOfReply ? (ctx.os === 'macos' ? '⏺ ' : '● ') : '  '}</Text>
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
