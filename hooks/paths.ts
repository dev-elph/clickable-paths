/**
 * Everything that does not need the engine: finds file paths in a reply's
 * markdown and turns them into `file://` links, the folder and the file name
 * each a link of its own.
 *
 * Absolute paths are kept with forward slashes internally:
 * `C:/work/notes.txt` on Windows, `/Users/me/notes.txt` elsewhere.
 */

export type Os = 'windows' | 'macos' | 'linux'
export type Kind = 'file' | 'dir'

export type Ctx = {
  os: Os
  /** The session's working directory, for relative paths. */
  cwd?: string | undefined
  /** The home directory, for `~/`. */
  home?: string | undefined
}

export type Env = {
  ctx: Ctx
  /** What a path is; undefined when it does not exist. */
  look: (abs: string) => Kind | undefined
  /** Whether opening it would run something; then only its folder is a link. */
  runs: (abs: string, kind: Kind) => boolean
}

type Found = { spelled: string; suffix: string; abs: string; kind: Kind }

/**
 * How many following words may belong to a path with spaces. Past the first
 * few, only words that look like more of a path (`/`, `.txt`) are tried, so an
 * ordinary sentence does not multiply the disk lookups.
 */
const ANY_EXTRA_WORDS = 5
const MAX_EXTRA_WORDS = 20
const PATH_LIKE = /[\\/]|\.[\p{L}\p{N}]{1,10}(?![\p{L}\p{N}])/u

/** Control characters and lone surrogates: such a path cannot be put in a URL. */
const UNSAFE = /[\x00-\x1f\x7f]|\p{Cs}/u

/**
 * The absolute path for a spelling, `.` and `..` folded. Network paths
 * (`//server`, `\\server`) are refused: merely checking whether the file exists
 * would contact another computer.
 */
export function resolvePath(spelled: string, ctx: Ctx): string | undefined {
  const isWindows = ctx.os === 'windows'
  const slashes = (p: string) => (isWindows ? p.replaceAll('\\', '/') : p)
  let path = slashes(spelled)

  if (path === '' || path.startsWith('//') || UNSAFE.test(path)) return undefined

  if (path === '~' || path.startsWith('~/')) {
    if (!ctx.home) return undefined
    path = slashes(ctx.home) + path.slice(1)
  } else if (isWindows && /^\/[A-Za-z](?:\/|$)/.test(path)) {
    // Git Bash spelling: /c/work/notes.txt
    path = `${path[1]}:${path.slice(2) || '/'}`
  } else if (!path.startsWith('/') && !(isWindows && /^[A-Za-z]:/.test(path))) {
    if (!ctx.cwd) return undefined
    path = `${slashes(ctx.cwd).replace(/\/+$/, '')}/${path}`
  }

  let drive = ''
  if (isWindows) {
    const m = /^([A-Za-z]):(\/.*)$/.exec(path)
    // A later colon names an NTFS stream, not a file.
    if (!m || m[2]!.includes(':')) return undefined
    drive = `${m[1]!.toUpperCase()}:`
    path = m[2]!
  }
  if (path.startsWith('//')) return undefined

  const parts: string[] = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `${drive}/${parts.join('/')}`
}

/** The folder a path lies in. */
export function parentOf(abs: string): string {
  const parent = abs.slice(0, abs.lastIndexOf('/'))
  return parent === '' || parent.endsWith(':') ? `${parent}/` : parent
}

/** The `file://` URL of a path; a folder's ends in a slash. */
export function fileUrl(abs: string, kind: Kind): string {
  const body = abs
    .split('/')
    .map(part => encodeURIComponent(part).replace(/[()'*!]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/')
    .replace(/^([A-Za-z])%3A/, '$1:')
  const end = kind === 'dir' && !body.endsWith('/') ? '/' : ''
  return `file://${body.startsWith('/') ? '' : '/'}${body}${end}`
}

/** The path of a `file://` URL; undefined for a host other than this one. */
export function pathOfUrl(url: string, ctx: Ctx): string | undefined {
  const m = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(url)
  if (!m) return undefined
  let path: string
  try {
    path = decodeURIComponent(m[1]!)
  } catch {
    return undefined
  }
  if (ctx.os === 'windows') path = path.replace(/^\/(?=[A-Za-z]:)/, '')
  return resolvePath(path, ctx)
}

const set = (words: string) => new Set(words.split(' '))

/** Types that run or install something when opened on Windows. */
const RUNS_WINDOWS = set(
  'exe com bat cmd scr pif cpl msi msp mst msix msixbundle appx appxbundle appinstaller msc reg inf ins isp ' +
    'lnk url scf hta vbs vbe jse ws wsf wsh wsc sct chm hlp gadget application appref-ms settingcontent-ms ' +
    'library-ms search-ms searchconnector-ms diagcab theme themepack rdp xll wll iso img vhd vhdx',
)

/** Script types: an editor or an interpreter, depending on the computer's settings. */
export const SCRIPT_TYPES = ['js', 'mjs', 'cjs', 'py', 'pyw', 'rb', 'pl', 'php', 'sh', 'ps1', 'jar'] as const

const RUNS_MACOS = set('app command tool terminal workflow action pkg mpkg dmg jar inetloc fileloc webloc')
const RUNS_LINUX = set('desktop appimage run jar')

/**
 * Whether opening the file (or an `.app` bundle) would run it.
 *
 * @param editable the script types the system said no interpreter opens
 *   (Windows only)
 */
export function runsOnOpen(abs: string, kind: Kind, os: Os, editable: ReadonlySet<string>): boolean {
  if (kind === 'dir' && os !== 'macos') return false
  const name = abs.slice(abs.lastIndexOf('/') + 1)
  // Windows ignores trailing dots and spaces: `x.exe.` is still `x.exe`.
  const ext = /\.([^.]+)$/.exec(name.replace(/[. ]+$/, ''))?.[1]?.toLowerCase()

  if (os === 'windows') {
    if (ext === undefined) return false
    return RUNS_WINDOWS.has(ext) || ((SCRIPT_TYPES as readonly string[]).includes(ext) && !editable.has(ext))
  }
  if (ext !== undefined) return (os === 'macos' ? RUNS_MACOS : RUNS_LINUX).has(ext)
  // macOS runs a program without an extension in Terminal. A leading capital or
  // dot (Makefile, LICENSE, .gitignore) is usually text.
  return os === 'macos' && kind === 'file' && !/^[.A-Z]/.test(name)
}

/** `:42`, `:42:7`, `:42-50`, `#L42`: stays as text after the link. */
const SUFFIX = /(?::\d+(?:[:-]\d+)?|#L\d+(?:-L?\d+)?)$/
/** Punctuation that ends a sentence, not a path. */
const TRAILING = /[.,;:!?…]+$/

/** The path without its punctuation and line number, if it exists. */
function find(raw: string, env: Env): Found | undefined {
  let s = raw.trimEnd()
  for (let before = ''; before !== s; ) {
    before = s
    // A final `..` or `.` after a slash is part of the path.
    if (!/(?:^|[\\/])\.{1,2}$/.test(s)) s = s.replace(TRAILING, '')
    if (s.endsWith(')') && s.split('(').length < s.split(')').length) s = s.slice(0, -1)
  }
  const suffix = SUFFIX.exec(s)?.[0] ?? ''
  const spelled = s.slice(0, s.length - suffix.length)
  const abs = resolvePath(spelled, env.ctx)
  const kind = abs === undefined ? undefined : env.look(abs)
  return abs === undefined || kind === undefined ? undefined : { spelled, suffix, abs, kind }
}

const escapeLabel = (s: string) => s.replace(/[\\`*_[\]<>~|]/g, c => `\\${c}`)

/** A piece of text, linked or not. */
export type Part = { text: string; url?: string }

/**
 * A found path in pieces. A file is two links: everything up to the last slash
 * opens the folder, the name opens the file. A folder is one link. Joined, the
 * pieces are exactly the text the reply had.
 */
function partsOf(f: Found, env: Env): Part[] {
  const link = (text: string, abs: string, kind: Kind): Part =>
    env.runs(abs, kind) ? { text } : { text, url: fileUrl(abs, kind) }

  const isWhole = f.kind === 'dir' && !env.runs(f.abs, 'dir')
  const cut = isWhole ? 0 : /[^\\/]*[\\/]?$/.exec(f.spelled)!.index
  return [
    link(f.spelled.slice(0, cut), parentOf(f.abs), 'dir'),
    link(f.spelled.slice(cut), f.abs, f.kind),
    { text: f.suffix },
  ].filter(part => part.text !== '')
}

/** @param style how a piece is written in markdown: escaped, or in backticks */
const draw = (f: Found, env: Env, style: (text: string) => string) =>
  partsOf(f, env)
    .map(({ text, url }) => (url === undefined ? style(text) : `[${style(text)}](${url})`))
    .join('')

/** Markdown strips one space from each side of code that has both: add them back. */
const inCode = (ticks: string) => (text: string) => {
  const pad = /^ .*[^ ].* $/.test(text) ? ' ' : ''
  return `${ticks}${pad}${text}${pad}${ticks}`
}

/** Where a path may begin in plain text. */
const startOf = (os: Os) => {
  const sep = os === 'windows' ? '[\\\\/]' : '/'
  const drive = os === 'windows' ? '[A-Za-z]:[\\\\/]|' : ''
  return new RegExp(
    `(?<![\\p{L}\\p{N}_@.~+$%#&:\\\\/-])(?:${drive}~${sep}|\\.{1,2}${sep}|/(?=[^\\s/])|[\\p{L}\\p{N}_.][\\p{L}\\p{N}_@.+-]*${sep}(?=[^\\s\\\\/]))`,
    'gu',
  )
}

const WORD = /[^\s`"'<>|*?[\]{}]+/y
const NEXT_WORD = / [^\s`"'<>|*?[\]{}]+/y
/** Something new may begin after these inside a word: `a.ts,b.ts`, `a.ts→b.ts`. */
const GLUE = /[,;()=→]/
const ROOTED = /^(?:[A-Za-z]:|~|\.{0,2})[\\/]/

function matchAt(re: RegExp, s: string, at: number): string | undefined {
  re.lastIndex = at
  return re.exec(s)?.[0]
}

/** Splits text into plain pieces and found paths. The longest spelling that exists wins. */
function scan(s: string, env: Env): (string | Found)[] {
  const start = startOf(env.ctx.os)
  const out: (string | Found)[] = []
  let done = 0
  for (let m = start.exec(s); m; m = start.exec(s)) {
    const at = m.index
    const word = matchAt(WORD, s, at)
    if (word === undefined) continue
    const tries = [word]
    if (ROOTED.test(word)) {
      let longer = word
      for (let i = 1; i <= MAX_EXTRA_WORDS; i++) {
        const next = matchAt(NEXT_WORD, s, at + longer.length)
        if (next === undefined || ROOTED.test(next.slice(1))) break
        longer += next
        if (i <= ANY_EXTRA_WORDS || PATH_LIKE.test(next)) tries.unshift(longer)
      }
    }
    const cut = word.search(GLUE)
    if (cut > 0) tries.push(word.slice(0, cut))

    let hit: Found | undefined
    for (const t of tries) if ((hit = find(t, env))) break
    if (!hit) {
      start.lastIndex = at + m[0].length
      continue
    }
    out.push(s.slice(done, at), hit)
    done = at + hit.spelled.length + hit.suffix.length
    start.lastIndex = done
  }
  return [...out, s.slice(done)].filter(piece => piece !== '')
}

const rewritePlain = (s: string, env: Env) =>
  scan(s, env)
    .map(piece => (typeof piece === 'string' ? piece : draw(piece, env, escapeLabel)))
    .join('')

const URL_IN_CODE = /\b[A-Za-z][A-Za-z0-9+.-]+:\/\/[^\s<>`"'|]*/g

/** A line of a code block in pieces. `https://...` addresses stay plain text. */
export function codeLine(line: string, env: Env): Part[] {
  const parts: Part[] = []
  const add = (s: string) => {
    for (const piece of scan(s, env)) parts.push(...(typeof piece === 'string' ? [{ text: piece }] : partsOf(piece, env)))
  }
  let done = 0
  for (const m of line.matchAll(URL_IN_CODE)) {
    add(line.slice(done, m.index))
    parts.push({ text: m[0] })
    done = m.index + m[0].length
  }
  add(line.slice(done))
  return parts
}

/** Inline code, a link or image, an HTML tag, a bare URL. */
const TOKEN =
  /(?<ticks>`+)(?<code>.+?)(?<!`)\k<ticks>(?!`)|(?<image>!?)\[(?<label>(?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\((?<target><[^<>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?<title>\s+[^)]*)?\)|<[A-Za-z/!][^<>]*>|(?<url>\b[A-Za-z][A-Za-z0-9+.-]+:\/\/[^\s<>`|]*)/g

function rewriteLine(line: string, env: Env): string {
  let out = ''
  let done = 0
  for (const m of line.matchAll(TOKEN)) {
    out += rewritePlain(line.slice(done, m.index), env) + rewriteToken(m[0], m.groups!, env)
    done = m.index + m[0].length
  }
  return out + rewritePlain(line.slice(done), env)
}

function rewriteToken(raw: string, g: Record<string, string | undefined>, env: Env): string {
  if (g.code !== undefined) {
    const code = /^ .*[^ ].* $/.test(g.code) ? g.code.slice(1, -1) : g.code
    if (!/[\\/]/.test(code) || code.includes('`')) return raw
    const style = inCode(g.ticks!)
    const whole = find(code, env)
    if (whole && whole.spelled.length + whole.suffix.length === code.length) return draw(whole, env, style)
    // A command: only its paths become links, the rest stays code beside them.
    const pieces = scan(code, env)
    if (pieces.every(piece => typeof piece === 'string')) return raw
    return pieces.map(piece => (typeof piece === 'string' ? style(piece) : draw(piece, env, style))).join('')
  }
  if (g.url !== undefined) {
    const f = findTarget(g.url, env)
    if (!f) return raw
    return draw(f, env, escapeLabel) + g.url.slice(f.spelled.length + f.suffix.length)
  }
  if (g.target !== undefined && !g.image && !g.title) {
    const f = findTarget(g.target.replace(/^<|>$/g, ''), env)
    return f ? rewriteLink(g.label!, f, env) : raw
  }
  return raw
}

/** An existing link: split when its label is the same path, else kept as one link. */
function rewriteLink(label: string, f: Found, env: Env): string {
  const [, ticks = '', body = ''] = /^(`*)(.*?)\1$/.exec(label) ?? []
  const own = /[\\/]/.test(body) ? find(body, env) : undefined
  if (own?.abs === f.abs && own.spelled.length + own.suffix.length === body.length) {
    return draw(own, env, ticks ? inCode(ticks) : escapeLabel)
  }
  // The label shows no folder, so a program's link leads there instead of to the file.
  const target = env.runs(f.abs, f.kind) ? fileUrl(parentOf(f.abs), 'dir') : fileUrl(f.abs, f.kind)
  return `[${label}](${target})`
}

/** The file an existing link leads to: a `file://` URL or a bare path. */
function findTarget(target: string, env: Env): Found | undefined {
  if (/^file:/i.test(target)) {
    const s = target.replace(TRAILING, '')
    const suffix = SUFFIX.exec(s)?.[0] ?? ''
    const spelled = s.slice(0, s.length - suffix.length)
    const abs = pathOfUrl(spelled, env.ctx)
    const kind = abs === undefined ? undefined : env.look(abs)
    return abs === undefined || kind === undefined ? undefined : { spelled, suffix, abs, kind }
  }
  if (target === '' || target.startsWith('#') || /^[A-Za-z][A-Za-z0-9+.-]+:/.test(target)) return undefined
  let plain = target
  try {
    plain = decodeURIComponent(target)
  } catch {
    // A percent sign that encodes nothing: keep it as written.
  }
  return find(plain, env)
}

const FENCE = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})/
const LIST_ITEM = /^[\s>]*(?:[-*+]|\d+[.)])\s/

/**
 * The reply's markdown with its paths turned into links. Code blocks are left
 * as written, an unclosed one (a reply still streaming) included.
 */
export function rewrite(text: string, env: Env): string {
  let fence: string | undefined
  let isInList = false
  return text
    .split('\n')
    .map(line => {
      const mark = FENCE.exec(line)?.[1]
      if (fence !== undefined) {
        if (mark?.startsWith(fence) && /^[\s>]*[`~]+\s*$/.test(line)) fence = undefined
        return line
      }
      if (mark !== undefined) {
        fence = mark
        return line
      }
      const isIndented = /^(?: {4}|\t)/.test(line)
      if (LIST_ITEM.test(line) && (isInList || !isIndented)) isInList = true
      else if (line.trim() !== '' && !/^\s/.test(line)) isInList = false
      // Indentation outside a list is a code block; `[x]: url` defines a link.
      if ((isIndented && !isInList) || /^ {0,3}\[[^\]]+\]:/.test(line)) return line
      return rewriteLine(line, env)
    })
    .join('\n')
}

/** A piece of a reply: plain markdown, or a closed code block starting at column 0. */
export type Section = { text: string; code?: { open: string; close: string; source: string } }

/** Splits a reply into code blocks and what is between them. Joined by `\n` they are the reply again. */
export function sections(text: string): Section[] {
  const lines = text.split('\n')
  const out: Section[] = []
  let plain: string[] = []
  const flush = () => {
    if (plain.length > 0) out.push({ text: plain.join('\n') })
    plain = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const mark = /^(`{3,})[^`]*$|^(~{3,})/.exec(line)
    const fence = mark?.[1] ?? mark?.[2]
    const end = fence === undefined ? -1 : lines.findIndex((l, j) => j > i && l.trimEnd().startsWith(fence) && /^(?:`+|~+)$/.test(l.trimEnd()))
    if (end < 0) {
      plain.push(line)
      continue
    }
    flush()
    const source = lines.slice(i + 1, end).join('\n')
    out.push({ text: lines.slice(i, end + 1).join('\n'), code: { open: line, close: lines[end]!, source } })
    i = end
  }
  flush()
  return out
}

/** Every path `rewrite` (for code: `codeLine`) will ask about for this text. */
export function candidates(text: string, ctx: Ctx, isCode = false): string[] {
  const seen = new Set<string>()
  const ask: Env = {
    ctx,
    look: abs => {
      seen.add(abs)
      return undefined
    },
    runs: () => false,
  }
  if (isCode) for (const line of text.split('\n')) codeLine(line, ask)
  else rewrite(text, ask)
  return [...seen]
}
