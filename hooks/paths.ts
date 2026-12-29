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
  /** Set under WSL, where `os` is `linux`. */
  wsl?: Wsl | undefined
}

/**
 * WSL is Linux, but what opens a file there is a Windows program, and Windows
 * has other names for the same files.
 */
export type Wsl = { distro: string; mounts: readonly Mount[] }
/** A mounted file system, and its folder as Windows spells it; undefined when Windows must not or cannot open it. */
export type Mount = { at: string; windows: string | undefined }

export type Env = {
  ctx: Ctx
  /** What a path is; undefined when it does not exist. */
  look: (abs: string) => Kind | undefined
  /** Whether a click may open it; if not, only its folder is a link. */
  opens: (abs: string, kind: Kind) => boolean
  /** The address of a path, when not the plain `file://` one; undefined leaves it as text. */
  urlOf?: (abs: string, kind: Kind) => string | undefined
  /** The address of a file's name, when not the one of `urlOf`. */
  fileHref?: (abs: string, at: Place | undefined) => string | undefined
  /** The address of a line number after a file; undefined leaves it as text. */
  lineHref?: (abs: string, at: Place) => string | undefined
}

/** A place in a file, as written after its name: `:42:7`, `#L42`. */
export type Place = { line: number; column: number | undefined }

type Found = { spelled: string; suffix: string; abs: string; kind: Kind }

/**
 * How many following words may belong to a path with spaces. Past the first
 * few, only words that look like more of a path (`/`, `.txt`) are tried, so an
 * ordinary sentence does not multiply the disk lookups.
 */
const ANY_EXTRA_WORDS = 5
const MAX_EXTRA_WORDS = 20
const PATH_LIKE = /[\\/]|\.[\p{L}\p{N}]{1,10}(?![\p{L}\p{N}])/u

/**
 * Control characters and lone surrogates cannot be put in a URL. Characters
 * that reorder text (U+202E) would show a name other than the file's.
 */
const UNSAFE = /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]|\p{Cs}/u

/** Text the mod must not draw itself: an escape sequence would reach the terminal. */
export const hasControls = (text: string) => /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)
/**
 * Names Windows reads as another one: it drops a final dot or space, and takes
 * a folder called `x.{class id}` for the program of that class.
 */
const MISREAD = /[. ]$|\.\{[0-9a-f-]{36}\}$/i
/** Characters Linux allows in a name and Windows does not: there the path would be another one. */
const NOT_IN_WINDOWS = /[\\:"<>|?*]/
/** Folders that mount a server on access, and ones that hold no files. */
const NOT_LOCAL = /^\/(?:net|Network|afs|dev|proc|sys)(?:\/|$)/i
const NOT_LOCAL_MACOS = /^(?:\/System\/Volumes\/Data)?\/(?:net|Network|home)(?:\/|$)/i

/** The mounts in the text of `/proc/mounts`, which writes a space as `\040`. */
export function mountsOf(table: string, distro: string): Mount[] {
  return table.split('\n').flatMap(line => {
    const [source = '', at = '', type = ''] = line.split(' ').map(field => field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))))
    if (!at.startsWith('/')) return []
    if (!/^(?:9p|drvfs|virtiofs)$/.test(type)) return [{ at, windows: `//wsl.localhost/${distro}${at === '/' ? '' : at}` }]
    // A folder of Windows: of a drive, or of a server, which is left alone.
    const isDrive = /^[A-Za-z]:(?:\\|$)/.test(source)
    return [{ at, windows: isDrive ? source.replaceAll('\\', '/').replace(/\/$/, '') : undefined }]
  })
}

const isUnder = (abs: string, folder: string) => folder === '/' || abs === folder || abs.startsWith(`${folder}/`)

/** A WSL path as Windows spells it, with forward slashes: `C:/work`, `//wsl.localhost/Ubuntu/home/me`. */
export function windowsPath(abs: string, { mounts }: Wsl): string | undefined {
  let mount: Mount | undefined
  // The deepest one holds the file; of two on one folder, the later one.
  for (const m of mounts) if (isUnder(abs, m.at) && m.at.length >= (mount?.at.length ?? 0)) mount = m
  if (mount?.windows === undefined) return undefined
  const path = mount.windows + (mount.at === '/' ? abs : abs.slice(mount.at.length))
  return path.endsWith(':') ? `${path}/` : path
}

/** The WSL path for a Windows spelling: `C:\work`, `\\wsl.localhost\Ubuntu\home\me`. */
function fromWindows(spelled: string, { distro, mounts }: Wsl): string | undefined {
  const [, drive, inDrive] = /^([A-Za-z]:)([\\/].*)$/s.exec(spelled) ?? []
  if (drive !== undefined) {
    const mount = mounts.findLast(m => m.windows?.toUpperCase() === drive.toUpperCase())
    return mount && mount.at + inDrive!.replaceAll('\\', '/')
  }
  const [, name, inDistro] = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)([\\/].*)?$/is.exec(spelled) ?? []
  return name?.toLowerCase() === distro.toLowerCase() ? (inDistro ?? '/').replaceAll('\\', '/') : undefined
}

/**
 * The absolute path for a spelling, `.` and `..` folded. Network paths
 * (`//server`, `\\server`) are refused: merely checking whether the file exists
 * would contact another computer.
 */
export function resolvePath(spelled: string, ctx: Ctx): string | undefined {
  const isWindows = ctx.os === 'windows'
  const slashes = (p: string) => (isWindows ? p.replaceAll('\\', '/') : p)
  let path = (ctx.wsl && fromWindows(spelled, ctx.wsl)) ?? slashes(spelled)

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
  if ((isWindows || ctx.wsl) && parts.some(part => MISREAD.test(part))) return undefined
  const abs = `${drive}/${parts.join('/')}`
  if (ctx.wsl && (NOT_IN_WINDOWS.test(abs) || windowsPath(abs, ctx.wsl) === undefined)) return undefined
  if (!isWindows && (NOT_LOCAL.test(abs) || (ctx.os === 'macos' && NOT_LOCAL_MACOS.test(abs)))) return undefined
  return abs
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

/** The `file://` URL of a WSL path for a terminal, which runs on Windows. */
export function wslUrl(abs: string, kind: Kind, wsl: Wsl): string | undefined {
  const path = windowsPath(abs, wsl)
  if (path === undefined || !path.startsWith('//')) return path && fileUrl(path, kind)
  return fileUrl(path.slice(1), kind).replace('file:///', 'file://')
}

/**
 * The address that has an editor open a file at a line: `vscode://file/C:/work/a.ts:42`.
 * A Linux file in WSL goes through the editor's connection to the distribution.
 */
export function editorUrl(scheme: string, abs: string, at: Place, wsl?: Wsl): string {
  const onWindows = wsl ? windowsPath(abs, wsl) : abs
  const isRemote = wsl !== undefined && onWindows?.startsWith('//') !== false
  const path = fileUrl(isRemote ? abs : onWindows!, 'file').slice('file://'.length)
  return `${scheme}://${isRemote ? `vscode-remote/wsl+${wsl.distro}` : 'file'}${path}:${at.line}${at.column === undefined ? '' : `:${at.column}`}`
}

/** The path of a `file://` URL; undefined for a host other than this one. */
export function pathOfUrl(url: string, ctx: Ctx): string | undefined {
  const m = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(url) ?? (ctx.wsl && /^file:(\/\/wsl(?:\.localhost|\$)\/.*)$/i.exec(url))
  if (!m) return undefined
  let path: string
  try {
    path = decodeURIComponent(m[1]!)
  } catch {
    return undefined
  }
  if (ctx.os === 'windows' || ctx.wsl) path = path.replace(/^\/(?=[A-Za-z]:)/, '')
  return resolvePath(path, ctx)
}

const set = (words: string) => new Set(words.split(' '))

/**
 * The types a click may open: documents, data, source code, media. A list of
 * what is allowed, because a list of what is dangerous is never complete.
 * Left out on purpose: programs and installers, archives, shortcuts, Office
 * files with macros, and project files (`.sln`, `.csproj`), whose editors run
 * build steps on opening.
 */
const OPENABLE = set(
  'txt text md mdx markdown rst adoc asciidoc org log csv tsv json jsonc json5 jsonl ndjson yaml yml toml ini cfg conf ' +
    'properties env example sample lock diff patch tex bib srt vtt pdf docx xlsx pptx odt ods odp epub ' +
    'ts tsx jsx cts mts vue svelte astro css scss sass less styl html htm svg xml xsd graphql gql proto sql prisma ' +
    'c h cc cpp cxx hh hpp hxx m mm swift rs go java kt cs fs scala dart ex clj zig nim tf hcl nix cmake gradle ' +
    'ejs hbs pug njk j2 tmpl snap http ipynb ' +
    'png jpg jpeg gif webp bmp ico tif tiff avif heic mp3 wav ogg flac m4a mp4 mov mkv webm avi',
)

/** Dotfiles Windows opens by their whole name. Elsewhere they have no extension. */
const OPENABLE_DOTFILES = set('gitignore gitattributes gitmodules editorconfig dockerignore npmrc nvmrc prettierrc eslintrc env')

/** Script types: an editor or an interpreter, depending on the computer's settings. */
export const SCRIPT_TYPES = ['js', 'mjs', 'cjs', 'py', 'pyw', 'rb', 'pl', 'php', 'sh', 'bash', 'zsh', 'ps1', 'lua', 'r', 'jl', 'groovy', 'hs', 'erl', 'exs'] as const
const isScriptType = (ext: string) => (SCRIPT_TYPES as readonly string[]).includes(ext)
/** Scripts that macOS may hand to Terminal or to Python Launcher, which run them. */
const RUN_BY_MACOS = set('py pyw sh bash zsh')

/** Folders macOS treats as one program or plug-in: opening one runs or installs it. */
const BUNDLES = set('app prefpane saver workflow action pkg mpkg plugin bundle kext osax scptd qlgenerator component vst appex service wdgt xcodeproj xcworkspace playground')

/** Openable types that are no text: the panel beside the chat cannot show them. */
const NOT_TEXT = set('pdf docx xlsx pptx odt ods odp epub png jpg jpeg gif webp bmp ico tif tiff avif heic mp3 wav ogg flac m4a mp4 mov mkv webm avi')
const extensionOf = (abs: string) => /\.([A-Za-z0-9-]+)$/.exec(abs)?.[1]?.toLowerCase() ?? ''
export const isText = (abs: string) => !NOT_TEXT.has(extensionOf(abs))
/** An editor only shows a file, whatever its type, except one that opens a whole workspace. */
export const isEditable = (abs: string) => extensionOf(abs) !== 'code-workspace'

/**
 * Whether a click may open the path: a folder, or a file of a known harmless
 * type. A file without an extension is refused everywhere. Windows, asked to
 * open `LICENSE`, runs a `LICENSE.exe` lying beside it; macOS runs the file
 * itself in Terminal when it is marked executable.
 *
 * @param editable the script types the system said no interpreter opens
 *   (Windows only)
 */
export function opensSafely(abs: string, kind: Kind, os: Os, editable: ReadonlySet<string>): boolean {
  const name = abs.slice(abs.lastIndexOf('/') + 1)
  const ext = /[^.].*\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase()
  if (kind === 'dir') return os !== 'macos' || ext === undefined || !BUNDLES.has(ext)
  if (ext === undefined) return os === 'windows' && name.startsWith('.') && OPENABLE_DOTFILES.has(name.slice(1).toLowerCase())
  if (isScriptType(ext)) return os === 'windows' ? editable.has(ext) : os !== 'macos' || !RUN_BY_MACOS.has(ext)
  return OPENABLE.has(ext)
}

/** `:42`, `:42:7`, `:42-50`, `#L42`: stays as text after the link. */
const SUFFIX = /(?::\d+(?:[:-]\d+)?|#L\d+(?:-L?\d+)?)$/

function placeOf(suffix: string): Place | undefined {
  const m = /^(?::|#L)(\d{1,9})(?::(\d{1,9}))?/.exec(suffix)
  return m ? { line: Number(m[1]), column: m[2] === undefined ? undefined : Number(m[2]) } : undefined
}

/** Punctuation that ends a sentence, not a path. */
const TRAILING = /[.,;:!?…]+$/

/** The path without its punctuation and line number, if it exists. */
function find(raw: string, env: Env): Found | undefined {
  if (raw.length > MAX_PATH) return undefined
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

function addressOf(abs: string, kind: Kind, at: Place | undefined, env: Env): string | undefined {
  if (kind === 'file' && env.fileHref) return env.fileHref(abs, at)
  return env.urlOf ? env.urlOf(abs, kind) : fileUrl(abs, kind)
}

/**
 * A found path in pieces. A file is two links: everything up to the last slash
 * opens the folder, the name opens the file. A line number may be a third, to
 * that line. A folder is one link. Joined, the pieces are exactly the text the
 * reply had.
 */
function partsOf(f: Found, env: Env): Part[] {
  const at = f.kind === 'file' ? placeOf(f.suffix) : undefined
  const link = (text: string, abs: string, kind: Kind): Part => {
    const url = env.opens(abs, kind) ? addressOf(abs, kind, at, env) : undefined
    return url === undefined ? { text } : { text, url }
  }
  const lineUrl = at && env.lineHref?.(f.abs, at)

  const isWhole = f.kind === 'dir' && env.opens(f.abs, 'dir')
  const cut = isWhole ? 0 : /[^\\/]*[\\/]?$/.exec(f.spelled)!.index
  return [
    link(f.spelled.slice(0, cut), parentOf(f.abs), 'dir'),
    link(f.spelled.slice(cut), f.abs, f.kind),
    lineUrl === undefined ? { text: f.suffix } : { text: f.suffix, url: lineUrl },
  ].filter(part => part.text !== '')
}

/** @param style how a piece is written in markdown: escaped, or in backticks */
const draw = (f: Found, env: Env, style: (text: string) => string) => drawParts(partsOf(f, env), style)

/** Neighbours without a link become one: `a` and `b` in backticks, side by side, would show the ticks between them. */
function drawParts(parts: Part[], style: (text: string) => string): string {
  const joined: Part[] = []
  for (const part of parts) {
    const last = joined.at(-1)
    if (last && last.url === undefined && part.url === undefined) joined[joined.length - 1] = { text: last.text + part.text }
    else joined.push(part)
  }
  return joined.map(({ text, url }) => (url === undefined ? style(text) : `[${style(text)}](${url})`)).join('')
}

/** Markdown strips one space from each side of code that has both: add them back. */
const inCode = (ticks: string) => (text: string) => {
  const pad = /^ .*[^ ].* $/.test(text) ? ' ' : ''
  return `${ticks}${pad}${text}${pad}${ticks}`
}

/** Where a path may begin in plain text. */
const startOf = ({ os, wsl }: Ctx) => {
  const sep = os === 'windows' ? '[\\\\/]' : '/'
  const drive = (os === 'windows' || wsl ? '[A-Za-z]:[\\\\/]|' : '') + (wsl ? '[\\\\/]{2}wsl(?:\\.localhost|\\$)[\\\\/]|' : '')
  return new RegExp(
    `(?<![\\p{L}\\p{N}_@.~+$%#&:\\\\/-])(?:${drive}~${sep}|\\.{1,2}${sep}|/(?=[^\\s/])|[\\p{L}\\p{N}_.][\\p{L}\\p{N}_@.+-]*${sep}(?![\\\\/]))`,
    'gu',
  )
}

/** No real path is longer; a cap keeps crafted text from costing seconds. */
const MAX_PATH = 1_024
const MAX_LINE = 10_000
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
  const start = startOf(env.ctx)
  const out: (string | Found)[] = []
  let done = 0
  for (let m = start.exec(s); m; m = start.exec(s)) {
    const at = m.index
    const word = matchAt(WORD, s, at)
    if (word === undefined) continue
    if (word.length > MAX_PATH) {
      start.lastIndex = at + word.length
      continue
    }
    const tries = [word]
    if (ROOTED.test(word)) {
      let longer = word
      for (let i = 1; i <= MAX_EXTRA_WORDS; i++) {
        const next = matchAt(NEXT_WORD, s, at + longer.length)
        if (next === undefined || longer.length + next.length > MAX_PATH || ROOTED.test(next.slice(1))) break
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
  if (line.length > MAX_LINE) return [{ text: line }]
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
  /(?<!`)(?<ticks>`+)(?!`)(?<code>.+?)(?<!`)\k<ticks>(?!`)|(?<image>!?)\[(?<label>(?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\((?<target><[^<>]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?<title>\s[^)]*)?\)|<[A-Za-z/!][^<>]*>|(?<url>\b[A-Za-z][A-Za-z0-9+.-]+:\/\/[^\s<>`|]*)/g

function rewriteLine(line: string, env: Env): string {
  if (line.length > MAX_LINE) return line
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
    if (code.length > MAX_PATH && !/\s/.test(code)) return raw
    const style = inCode(g.ticks!)
    const whole = find(code, env)
    // A command: only its paths become links, the rest stays code beside them.
    const pieces = whole && whole.spelled.length + whole.suffix.length === code.length ? [whole] : scan(code, env)
    const parts = pieces.flatMap(piece => (typeof piece === 'string' ? [{ text: piece }] : partsOf(piece, env)))
    return parts.some(part => part.url !== undefined) ? drawParts(parts, style) : raw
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
  const at = f.kind === 'file' ? placeOf(f.suffix) : undefined
  if (env.opens(f.abs, f.kind)) {
    const url = addressOf(f.abs, f.kind, at, env)
    const named = (text: string) => (url === undefined ? text : `[${text}](${url})`)
    // `[main.ts:42](src/main.ts#L42)`: the number in the label is a link of its own.
    const number = SUFFIX.exec(label)?.[0] ?? ''
    const lineUrl = at && placeOf(number)?.line === at.line ? env.lineHref?.(f.abs, at) : undefined
    if (lineUrl === undefined || number.length === label.length) return named(label)
    return `${named(label.slice(0, -number.length))}[${number}](${lineUrl})`
  }
  // The label shows no folder, so a program's link leads there instead of to the file.
  const parent = parentOf(f.abs)
  const url = env.opens(parent, 'dir') ? addressOf(parent, 'dir', undefined, env) : undefined
  return url === undefined ? label : `[${label}](${url})`
}

/** The file an existing link leads to: a `file://` URL or a bare path. */
function findTarget(target: string, env: Env): Found | undefined {
  if (/^file:/i.test(target)) {
    if (target.length > 3 * MAX_PATH) return undefined
    const s = target.replace(TRAILING, '')
    const suffix = SUFFIX.exec(s)?.[0] ?? ''
    const spelled = s.slice(0, s.length - suffix.length)
    const abs = pathOfUrl(spelled, env.ctx)
    const kind = abs === undefined ? undefined : env.look(abs)
    return abs === undefined || kind === undefined ? undefined : { spelled, suffix, abs, kind }
  }
  if (target === '' || target.length > MAX_PATH || target.startsWith('#') || /^[A-Za-z][A-Za-z0-9+.-]+:/.test(target)) return undefined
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
    if (fence === undefined) {
      plain.push(line)
      continue
    }
    // An unclosed block runs to the end of the reply.
    if (end < 0) {
      plain.push(...lines.slice(i))
      break
    }
    flush()
    const source = lines.slice(i + 1, end).join('\n')
    out.push({ text: lines.slice(i, end + 1).join('\n'), code: { open: line, close: lines[end]!, source } })
    i = end
  }
  flush()
  return out
}

/** A piece of a line in one style. */
export type Span = Part & { code?: true; bold?: true; italic?: true }
/** A line the mod draws itself: a list's marker with its indent, and the text after it. */
export type Row = { marker: string; spans: Span[] }

/** An address that does not survive Claude Code's markdown: it takes the host for a folder. */
const hasHost = (url: string | undefined) => url !== undefined && /^file:\/\/[^/]/.test(url)
/** An address a `Markdown` of the mod's own draws as a link. */
const isForMarkdown = (url: string | undefined) => url === undefined || /^(?:https?:\/\/|file:\/\/\/)/.test(url)

/** Starts a heading, quote, table, tag, definition, rule, list or code block, not a line of a paragraph. */
const NOT_PLAIN = /^(?:\s|[#>|<=]|\[[^\]]*\]:|(?:[-*_]\s*){3,}$|-+\s*$|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$))/
/** What markdown, or Claude Code, may draw as something other than these characters. */
const UNSURE = /[`[\]|\t]|\\(?:[^\p{L}\p{N}\s]|$)|<[A-Za-z/!]|&#?\w+;|#\d|:\/\/|www\.|~[^]*~|\S {2,}\S|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/u

/** Claude Code puts a mark before links to its own site. */
const MARKED = /^https?:\/\/(?:[\w-]+\.)*claude\.(?:ai|com)(?:[/:?#]|$)/i

const last = (s: string | undefined) => s?.at(-1)
/** Neighbours in one style and without a link become one. */
function joinSpans(spans: Span[]): Span[] {
  const out: Span[] = []
  for (const span of spans) {
    const before = out.at(-1)
    if (span.text === '') continue
    if (before && !before.url && !span.url && before.code === span.code && before.bold === span.bold && before.italic === span.italic) out[out.length - 1] = { ...before, text: before.text + span.text }
    else out.push(span)
  }
  return out
}

/** A markdown link in pieces, as `rewriteLink` splits it; undefined when its label or target is anything unusual. */
function linkSpans(label: string, target: string, env: Env): Span[] | undefined {
  const spans = (text: string, url: string) => text.split(/(`[^`]+`)/).map((piece): Span => (/^`.+`$/.test(piece) ? { text: piece.slice(1, -1), url, code: true } : { text: piece, url }))
  if (UNSURE.test(label.replace(/`[^`]+`/g, 'x')) || label.includes('*')) return undefined
  if (/^https?:\/\/[^\s()<>]+$/.test(target)) return MARKED.test(target) ? undefined : spans(label, target)
  const f = findTarget(target.replace(/^<|>$/g, ''), env)
  if (!f) return undefined
  const [, ticks = '', body = ''] = /^(`?)(.*?)\1$/.exec(label) ?? []
  const own = /[\\/]/.test(body) ? find(body, env) : undefined
  if (own?.abs === f.abs && own.spelled.length + own.suffix.length === body.length) return partsOf(own, env).map(part => (ticks ? { ...part, code: true } : part))
  const at = f.kind === 'file' ? placeOf(f.suffix) : undefined
  const url = env.opens(f.abs, f.kind) ? addressOf(f.abs, f.kind, at, env) : undefined
  if (url === undefined) return undefined
  const number = SUFFIX.exec(label)?.[0] ?? ''
  const lineUrl = at && number.length < label.length && placeOf(number)?.line === at.line ? env.lineHref?.(f.abs, at) : undefined
  return lineUrl === undefined ? spans(label, url) : [...spans(label.slice(0, -number.length), url), { text: number, url: lineUrl }]
}

/** A line's text in styled pieces; undefined when it holds anything Claude Code may draw differently. */
function spansOf(line: string, env: Env): Span[] | undefined {
  if (line.length > MAX_LINE) return undefined
  const pieces: (string | Span[])[] = []
  const addPlain = (s: string) => pieces.push(...scan(s, env).map(piece => (typeof piece === 'string' ? piece : partsOf(piece, env))))
  let done = 0
  for (const m of line.matchAll(TOKEN)) {
    const g = m.groups!
    addPlain(line.slice(done, m.index))
    done = m.index + m[0].length
    if (g.code !== undefined) {
      const code = /^ .*[^ ].* $/.test(g.code) ? g.code.slice(1, -1) : g.code
      if (code.length > MAX_PATH) return undefined
      const whole = find(code, env)
      const found = whole && whole.spelled.length + whole.suffix.length === code.length ? [whole] : scan(code, env)
      pieces.push(found.flatMap(piece => (typeof piece === 'string' ? [{ text: piece }] : partsOf(piece, env))).map(part => ({ ...part, code: true })))
    } else if (g.url !== undefined) {
      const [, url, after] = /^(https?:\/\/[\w./~%?=&#+:@-]*[\w/=#+%-])([.,;:!?]*)$/.exec(g.url) ?? []
      if (url === undefined || MARKED.test(url)) return undefined
      pieces.push([{ text: url, url }], after ?? '')
    } else {
      const spans = g.target !== undefined && !g.image && !g.title ? linkSpans(g.label!, g.target, env) : undefined
      if (!spans) return undefined
      pieces.push(spans)
    }
  }
  addPlain(line.slice(done))

  const textOf = (piece: string | Span[] | undefined) => (typeof piece === 'string' ? piece : piece?.map(span => span.text).join(''))
  const filled = pieces.filter(piece => textOf(piece) !== '')
  if (UNSURE.test(filled.map(piece => (typeof piece === 'string' ? piece : 'x')).join(''))) return undefined
  const spans: Span[] = []
  let bold: true | undefined
  let italic: true | undefined
  const add = (span: Span) => spans.push({ ...span, ...(bold && { bold }), ...(italic && { italic }) })
  for (const [i, piece] of filled.entries()) {
    if (typeof piece !== 'string') {
      piece.forEach(add)
      continue
    }
    let from = 0
    for (const m of piece.matchAll(/\*+/g)) {
      const before = m.index > 0 ? piece[m.index - 1] : last(textOf(filled[i - 1]))
      const after = piece[m.index + m[0].length] ?? textOf(filled[i + 1])?.[0]
      const isOpen = m[0] === '**' ? bold : italic
      if (m[0] === '*' && !isOpen && before === ' ' && after === ' ') continue
      add({ text: piece.slice(from, m.index) })
      from = m.index + m[0].length
      // Only where markdown leaves no doubt: `**` at the edge of a word.
      const isAtEdge = isOpen
        ? before !== undefined && !/\s/.test(before) && (after === undefined || /[\s.,;:!?)"'”…–—-]/.test(after))
        : after !== undefined && !/\s/.test(after) && (before === undefined || /[\s("'„“–—-]/.test(before))
      if (!isAtEdge || m[0].length > 2) return undefined
      if (m[0] === '**') bold = isOpen ? undefined : true
      else italic = isOpen ? undefined : true
    }
    add({ text: piece.slice(from) })
  }
  return bold || italic ? undefined : joinSpans(spans)
}

const LIST_LINE = /^( *)(?:([-*+])|(\d{1,9})\.) (?=\S)(.*)$/
/** The space before `5.` in a list: Claude Code makes it a fixed one, so that no wrapped line starts like an item. */
const LIKE_MARKER = / (?=\d{1,9}[.)](?![\p{L}\p{N}_]))/gu
const ROMAN = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x']

/** The markers of a list as Claude Code draws them: counted anew, `a.` on the second level, `i.` on the third. */
function markersOf(items: RegExpExecArray[]): string[] | undefined {
  type Level = { indent: number; content: number; bullet: string | undefined; count: number; drawn: string }
  let levels: Level[] = []
  const out: string[] = []
  for (const [, indent = '', bullet, number] of items) {
    const top = levels.at(-1)
    const content = indent.length + (bullet ?? `${number}.`).length + 1
    if (!top || (indent.length >= top.content && indent.length < top.content + 4)) {
      if (!top && indent !== '') return undefined
      levels = [...levels, { indent: indent.length, content, bullet, count: Number(number ?? 0), drawn: '' }]
    } else {
      levels = levels.slice(0, levels.findLastIndex(level => level.indent === indent.length) + 1)
      const level = levels.at(-1)
      if (!level || level.bullet !== bullet) return undefined
      levels[levels.length - 1] = { ...level, content, count: level.count + 1 }
    }
    const level = levels.at(-1)!
    const name = bullet ? '-' : [String(level.count), String.fromCharCode(96 + level.count), ROMAN[level.count - 1]][levels.length - 1]
    // Beyond these the drawing was not measured.
    if (name === undefined || (!bullet && levels.length > 1 && (level.count < 1 || level.count > ROMAN.length))) return undefined
    if (levels.slice(0, -1).some(outer => outer.drawn.length > 3)) return undefined
    level.drawn = bullet ? '- ' : `${name}. `
    out.push(' '.repeat(levels.slice(0, -1).reduce((sum, outer) => sum + outer.drawn.length, 0)) + level.drawn)
  }
  return out
}

/** The rows of lines without a blank one between them: a paragraph, a list or both. */
function rowsOf(lines: string[], env: Env): Row[] | undefined {
  const start = lines.findIndex(line => LIST_LINE.test(line))
  const text = start < 0 ? lines : lines.slice(0, start)
  const items = start < 0 ? [] : lines.slice(start).map(line => LIST_LINE.exec(line))
  if (text.some(line => NOT_PLAIN.test(line)) || items.some(item => item === null || NOT_PLAIN.test(item[4]!))) return undefined
  // Inside a paragraph, only a list from 1 begins.
  if (text.length > 0 && items[0]?.[3] !== undefined && items[0][3] !== '1') return undefined
  const markers = markersOf(items as RegExpExecArray[])
  if (!markers) return undefined
  const rows: Row[] = []
  for (const [marker, line] of [...text.map(line => ['', line] as const), ...items.map((item, i) => [markers[i]!, item![4]!] as const)]) {
    const spans = spansOf(line.trimEnd(), env)
    if (!spans) return undefined
    rows.push({ marker, spans: marker === '' ? spans : spans.map(span => (span.code || span.url ? span : { ...span, text: span.text.replace(LIKE_MARKER, '\u00a0') })) })
  }
  return rows
}

/**
 * Whether a `Markdown` of the mod's own draws the text as Claude Code draws a
 * reply. It writes out the address of a link that is not to the web or a file,
 * and a definition (`[1]: ...`) does not reach the other pieces of the reply.
 */
export function drawsAlike(markdown: string): boolean {
  return sections(markdown).every(part => part.code || part.text.split('\n').every(line => {
    if (/^ {0,3}\[[^\]]+\]:/.test(line)) return false
    return [...line.matchAll(TOKEN)].every(({ groups: g }) => g!.target === undefined || (!g!.image && /^<?(?:https?|file):/i.test(g!.target)))
  }))
}

/**
 * Splits markdown into what Claude Code draws, as text, and the paragraphs and
 * lists the mod must draw itself, because Claude Code's markdown breaks an
 * address in them. A block is taken only when it is sure to look the same.
 * Joined by `\n` the pieces are the text again.
 *
 * @param env gives the addresses as the terminal needs them
 */
export function blocks(text: string, env: Env): (string | Row[])[] {
  const lines = text.split('\n')
  if (lines.some(line => FENCE.test(line))) return [text]
  type Run = { from: number; to: number; rows: Row[] | undefined }
  const runs: Run[] = []
  for (let from = 0; from < lines.length; from++) {
    if (lines[from]!.trim() === '') continue
    let to = from
    while (to < lines.length && lines[to]!.trim() !== '') to++
    runs.push({ from, to, rows: undefined })
    from = to
  }
  const isList = (run: Run | undefined) => run !== undefined && lines.slice(run.from, run.to).some(line => LIST_ITEM.test(line))
  /** Goes on with a list before the blank line. */
  const goesOn = (run: Run | undefined) => run !== undefined && /^(?:\s|(?:[-*+]|\d+[.)])(?:\s|$))/.test(lines[run.from]!)
  for (const [i, run] of runs.entries()) {
    if ((isList(run) && goesOn(runs[i + 1])) || (goesOn(run) && isList(runs[i - 1]))) continue
    run.rows = rowsOf(lines.slice(run.from, run.to), env)
  }
  const has = (run: Run, test: (url: string | undefined) => boolean) => run.rows?.some(row => row.spans.some(span => test(span.url))) === true
  if (!runs.some(run => has(run, hasHost))) return [text]

  const out: (string | Row[])[] = []
  let done = 0
  for (const run of runs) {
    if (!has(run, url => !isForMarkdown(url))) continue
    if (run.from > done) out.push(lines.slice(done, run.from).join('\n'))
    out.push(run.rows!)
    done = run.to
  }
  if (done < lines.length) out.push(lines.slice(done).join('\n'))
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
    opens: () => true,
  }
  if (isCode) for (const line of text.split('\n')) codeLine(line, ask)
  else rewrite(text, ask)
  return [...seen]
}
