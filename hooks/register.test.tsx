import { describe, expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On } from 'claude-code'

import { editableOf } from './register'

type Call = { argv: readonly string[]; path: string | undefined; cwd: string | undefined; explorer: string | undefined; editor: string | undefined }

/** Stands in for a computer: its system, files and the programs it starts. */
function computer(on: On, options: { sysname?: string; files?: Record<string, 'file' | 'dir'>; leadsTo?: Record<string, string>; openers?: string; exitCode?: number; env?: Record<string, string> } = {}) {
  const { sysname = 'Windows_NT', files = { 'C:/work/a b.txt': 'file', 'C:/work/x.js': 'file', 'C:/work/setup.bat': 'file', 'C:/work': 'dir' }, leadsTo = {}, openers = '', exitCode = 0 } = options
  const calls: Call[] = []
  const toasts: string[] = []
  const at = { cwd: sysname === 'Windows_NT' ? 'C:\\work' : '/w' }
  mock.clock(on)
  mock.env(on, { USERPROFILE: 'C:\\Users\\me', HOME: '/home/me', SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Local', ...options.env })
  on('session.machine', () => ({ value: { sysname, release: '1', machine: 'x86_64', packageManagers: [], runtimes: [] } }))
  on('session.cwd', () => ({ value: at.cwd }))
  on('fs.stat', (_, e) => {
    // The engine spells a path its host's way: a drive letter and backslashes on
    // Windows, the host's working directory in front of `C:/` elsewhere.
    const path = e.path.replaceAll('\\', '/')
    const name = Object.keys(files).find(file => path === file || path.endsWith(file.startsWith('/') ? file : `/${file}`))
    if (name === undefined) throw new Error('ENOENT')
    return { value: { kind: files[name]!, size: 1, mtimeMs: 1, isLink: name in leadsTo, realPath: leadsTo[name] ?? name, version: 1 } }
  })
  on('process.run', (_, e) => {
    const isQuestion = e.init?.env?.CLICKABLE_TYPES !== undefined
    if (!isQuestion) calls.push({ argv: e.argv, path: e.init?.env?.CLICKABLE_PATH, cwd: e.init?.cwd, explorer: e.init?.env?.CLICKABLE_EXPLORER, editor: e.init?.env?.CLICKABLE_EDITOR })
    return { value: { exitCode: isQuestion ? 0 : exitCode, stdout: isQuestion ? openers : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  return { calls, toasts, at }
}

/** Stands in for the engine's own drawing and records what it was given. */
function engine(on: On): string[] {
  const seen: string[] = []
  on('ui.render', ($, e) => {
    if (e.component === 'AssistantMessage') seen.push(e.props.text)
    if (e.component === 'CodeBlock') seen.push(e.props.source)
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  return seen
}

const reply = (text: string, isFullscreen: boolean, surface: 'terminal' | 'desktop' = 'terminal') =>
  ({
    plugin: 'clickable-paths',
    surface,
    component: 'AssistantMessage',
    requestId: 'r1',
    viewport: { columns: 120, rows: 40, isFullscreen },
    props: { text, isFirstOfReply: true },
  }) as const

describe('main screen', () => {
  test('the engine draws the text with links in it', async ($, on) => {
    computer(on)
    const seen = engine(on)
    await (await $.ui.mount(reply('File C:\\work\\a b.txt is ready', false))).unmount()
    expect(seen.at(-1)).toBe('File [C:\\\\work\\\\](file:///C:/work/)[a b.txt](file:///C:/work/a%20b.txt) is ready')
  })

  test('without an existing path, and off the terminal, the text is untouched', async ($, on) => {
    computer(on)
    const seen = engine(on)
    await (await $.ui.mount(reply('and/or C:/not/here.txt', false))).unmount()
    await (await $.ui.mount(reply('C:/work/a b.txt', false, 'desktop'))).unmount()
    expect(seen).toEqual(['and/or C:/not/here.txt', 'C:/work/a b.txt'])
  })
})

describe('fullscreen', () => {
  test('a click on the name opens the file, on the folder selects it there', async ($, on) => {
    const { calls, toasts } = computer(on)
    const ui = await $.ui.mount(reply('C:/work/a b.txt', true))
    await ui.press({ key: 'reply', link: { href: 'file:///C:/work/a%20b.txt' } })
    await ui.press({ key: 'reply', link: { href: 'file:///C:/work/' } })
    expect(calls.map(c => c.path)).toEqual(['C:\\work\\a b.txt', 'C:\\work\\a b.txt'])
    expect(calls[0]!.argv[0]).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
    expect(calls[0]!.argv.at(-1)).toMatch(/^Invoke-Item -LiteralPath/)
    expect(calls[1]!.argv.at(-1)).toMatch(/\/select,/)
    expect(toasts).toEqual([])
    // By full path and from the Windows folder: the project may hold an explorer.exe.
    expect(calls[1]!.argv.at(-1)).toMatch(/^Start-Process -FilePath \$env:CLICKABLE_EXPLORER /)
    expect(calls.map(c => c.explorer)).toEqual(['C:\\Windows\\explorer.exe', 'C:\\Windows\\explorer.exe'])
    expect(calls.map(c => c.cwd)).toEqual(['C:\\Windows', 'C:\\Windows'])
    await ui.unmount()
  })

  test('several files of one folder: a click opens it and selects none', async ($, on) => {
    const { calls } = computer(on)
    const ui = await $.ui.mount(reply('C:/work/a b.txt\nC:/work/x.js', true))
    await ui.press({ key: 'reply', link: { href: 'file:///C:/work/' } })
    expect(calls.map(c => c.path)).toEqual(['C:\\work'])
    // Not Invoke-Item: for a folder `work` it would run a `work.exe` beside it.
    expect(calls[0]!.argv.at(-1)).toMatch(/^Start-Process -FilePath \$env:CLICKABLE_EXPLORER -ArgumentList \('' /)
    await ui.unmount()
  })

  test('a .bat file: no link leads to it, a click on the folder only selects it', async ($, on) => {
    const { calls } = computer(on)
    const ui = await $.ui.mount(reply('C:/work/setup.bat', true))
    expect((await ui.find({ key: 'reply' }))?.text).toBe('[C:/work/](file:///C:/work/)setup.bat')
    await ui.press({ key: 'reply', link: { href: 'file:///C:/work/' } })
    expect(calls.map(c => c.path)).toEqual(['C:\\work\\setup.bat'])
    expect(calls[0]!.argv.at(-1)).toMatch(/\/select,/)
    await ui.unmount()
  })

  test('a code block between paragraphs gets links as well', async ($, on) => {
    computer(on)
    const ui = await $.ui.mount(reply('File C:/work/x.js\n\n```sh\nls\n\ncat "C:/work/a b.txt"\n```\n\nDone C:/work/x.js', true))
    // The test kit reads a link as its address and its text together.
    expect((await ui.findAll({ type: 'Link' })).map(l => l.text)).toEqual(['file:///C:/work/' + 'C:/work/', 'file:///C:/work/a%20b.txt' + 'a b.txt'])
    expect((await ui.findAll({ type: 'Markdown' })).map(m => m.text)).toEqual([
      'File [C:/work/](file:///C:/work/)x.js\n',
      '```sh\nls\n```',
      '\nDone [C:/work/](file:///C:/work/)x.js',
    ])
    await ui.unmount()
  })

  test('a failed open says so', async ($, on) => {
    const { toasts } = computer(on, { exitCode: 1 })
    const ui = await $.ui.mount(reply('C:/work/a b.txt', true))
    await ui.press({ key: 'reply', link: { href: 'file:///C:/work/a%20b.txt' } })
    expect(toasts).toEqual(['Could not open C:/work/a b.txt'])
    await ui.unmount()
  })

  test('macOS uses open and open -R', async ($, on) => {
    const { calls } = computer(on, { sysname: 'Darwin', files: { '/w/src/a.ts': 'file', '/w/src': 'dir' } })
    const ui = await $.ui.mount(reply('src/a.ts', true))
    await ui.press({ key: 'reply', link: { href: 'file:///w/src/a.ts' } })
    await ui.press({ key: 'reply', link: { href: 'file:///w/src/' } })
    expect(calls.map(c => c.argv)).toEqual([['/usr/bin/open', '/w/src/a.ts'], ['/usr/bin/open', '-R', '/w/src/a.ts']])
    await ui.unmount()
  })
})

test('a reply or code block with escape sequences is left to the engine', async ($, on) => {
  computer(on)
  const seen = engine(on)
  const text = 'C:/work/a b.txt \u001b]52;c;eA==\u0007'
  await (await $.ui.mount(reply(text, false))).unmount()
  expect(seen).toEqual([text])
})

const CODE = 'C:/Local/Programs/Microsoft VS Code/Code.exe'
const PROJECT = { 'C:/work/.git': 'dir', 'C:/work/src/a.ts': 'file', 'C:/work/src': 'dir', 'C:/work/pic.png': 'file', 'C:/work': 'dir', 'C:/other/b.ts': 'file', 'C:/other': 'dir', [CODE]: 'file' } as const
const A = 'file:///C:/work/src/a.ts'

describe('the panel beside the chat', () => {
  const wide = (text: string, columns = 120) => ({ ...reply(text, true), viewport: { columns, rows: 40, isFullscreen: true } }) as const
  /** The links the mod answers itself; the engine shows the others in its panel. */
  const answered = async ($: Parameters<TestBody>[0], drawing: ReturnType<typeof wide>) => {
    const ui = await $.ui.mount(drawing)
    const props = (await ui.find({ type: 'Markdown' }))?.props as { pressableLinks?: readonly string[] } | undefined
    await ui.unmount()
    return props?.pressableLinks ?? []
  }

  test('a project file is left to Claude Code, at its line', async ($, on) => {
    computer(on, { files: PROJECT })
    const ui = await $.ui.mount(wide('src/a.ts:42'))
    expect((await ui.find({ type: 'Markdown' }))?.text).toBe(`[src/](file:///C:/work/src/)[a.ts](${A}?#L42)[:42](${A}?edit#L42)`)
    await ui.unmount()
    expect(await answered($, wide('src/a.ts:42'))).toEqual(['file:///C:/work/src/', `${A}?edit#L42`])
  })

  test('a narrow window, another project and a picture are not', async ($, on) => {
    computer(on, { files: PROJECT })
    expect(await answered($, wide('src/a.ts', 109))).toContain(A)
    expect(await answered($, wide('../other/b.ts'))).toContain('file:///C:/other/b.ts')
    expect(await answered($, wide('./pic.png'))).toContain('file:///C:/work/pic.png')
  })

  test('nor outside a git repository, or in the terminal of VS Code', async ($, on) => {
    const { 'C:/work/.git': _, ...noGit } = PROJECT
    computer(on, { files: noGit })
    expect(await answered($, wide('src/a.ts'))).toContain(A)
  })

  test('nor in the terminal of VS Code', async ($, on) => {
    computer(on, { files: PROJECT, env: { TERM_PROGRAM: 'vscode' } })
    expect(await answered($, wide('src/a.ts'))).toContain(A)
  })

  test('turned off, the name opens its program', { options: { show_in_panel: false } }, async ($, on) => {
    const { calls } = computer(on, { files: PROJECT })
    const ui = await $.ui.mount(wide('src/a.ts'))
    await ui.press({ key: 'reply', link: { href: A } })
    expect(calls.map(c => c.path)).toEqual(['C:\\work\\src\\a.ts'])
    expect(calls[0]!.argv.at(-1)).toMatch(/^Invoke-Item/)
    await ui.unmount()
  })
})

describe('line numbers', () => {
  test('a click opens the editor at the line, by its full path', async ($, on) => {
    const { calls } = computer(on, { files: PROJECT })
    const ui = await $.ui.mount(reply('src/a.ts:42:7', true))
    await ui.press({ key: 'reply', link: { href: `${A}?edit#L42:7` } })
    expect(calls.map(c => [c.editor, c.path])).toEqual([[CODE.replaceAll('/', '\\'), 'C:\\work\\src\\a.ts:42:7']])
    await ui.unmount()
  })

  test('on the main screen the terminal gets the address of the editor', async ($, on) => {
    computer(on, { files: PROJECT })
    const seen = engine(on)
    await (await $.ui.mount(reply('src/a.ts:42', false))).unmount()
    expect(seen.at(-1)).toBe(`[src/](file:///C:/work/src/)[a.ts](${A})[:42](vscode://file/C:/work/src/a.ts:42)`)
  })

  test('no editor installed: the number stays text', async ($, on) => {
    const { [CODE]: _, ...files } = PROJECT
    computer(on, { files })
    const seen = engine(on)
    await (await $.ui.mount(reply('src/a.ts:42', false))).unmount()
    expect(seen.at(-1)).toBe(`[src/](file:///C:/work/src/)[a.ts](${A}):42`)
  })

  test('editor set to none: the number stays text', { options: { editor: 'none' } }, async ($, on) => {
    computer(on, { files: PROJECT })
    const seen = engine(on)
    await (await $.ui.mount(reply('src/a.ts:42', false))).unmount()
    expect(seen.at(-1)).toBe(`[src/](file:///C:/work/src/)[a.ts](${A}):42`)
  })
})

describe('links on disk', () => {
  const MAC = { sysname: 'Darwin', files: { '/w/docs/a.md': 'file', '/w/docs': 'dir' } } as const
  const drawn = async ($: Parameters<TestBody>[0], on: On, leadsTo: Record<string, string>) => {
    computer(on, { ...MAC, leadsTo })
    const seen = engine(on)
    await (await $.ui.mount(reply('docs/a.md', false))).unmount()
    return seen.at(-1)
  }

  test('a file that leads to a program is not linked', async ($, on) => {
    expect(await drawn($, on, { '/w/docs/a.md': '/w/x.command' })).toBe('[docs/](file:///w/docs/)a.md')
  })

  test('a folder that leads to an app is not linked', async ($, on) => {
    expect(await drawn($, on, { '/w/docs': '/w/Evil.app', '/w/docs/a.md': '/w/Evil.app/a.md' })).toBe('docs/[a.md](file:///w/docs/a.md)')
  })

  test('nothing that leads to a server is linked', async ($, on) => {
    expect(await drawn($, on, { '/w/docs': '//server/x', '/w/docs/a.md': '//server/x/a.md' })).toBe('docs/a.md')
  })
})

describe('code block', () => {
  const block = (source: string, isClosed = true) =>
    ({
      plugin: 'clickable-paths',
      surface: 'terminal',
      component: 'CodeBlock',
      requestId: 'b1',
      viewport: { columns: 120, rows: 40, isFullscreen: false },
      props: { language: 'sh', source, isClosed },
    }) as const

  test('lines with a path get links, the engine colors the rest', async ($, on) => {
    computer(on)
    const sources = engine(on)
    const ui = await $.ui.mount(block('# a\nls\ncat C:/work/x.js # b\necho'))
    expect(sources).toEqual(['# a\nls', 'echo'])
    expect(await ui.find({ type: 'Text', text: /^cat .*x\.js # b$/ })).toBeDefined()
    expect((await ui.findAll({ type: 'Link' })).map(l => l.text)).toEqual(['file:///C:/work/' + 'C:/work/'])
    await ui.unmount()
  })

  test('the engine draws a block without existing paths, and one still streaming', async ($, on) => {
    computer(on)
    const sources = engine(on)
    await (await $.ui.mount(block('cat C:/not/here.txt'))).unmount()
    await (await $.ui.mount(block('', false))).unmount()
    expect(sources).toEqual(['cat C:/not/here.txt', ''])
  })
})

describe('scripts', () => {
  const ANSWER = [
    'js=C:\\Windows\\system32\\OpenWith.exe "%1"',
    'py="C:\\Program Files\\Microsoft VS Code\\Code.exe" "%1"',
    'ps1="C:\\Program Files\\WindowsApps\\Microsoft.WindowsNotepad\\Notepad\\Notepad.exe"',
    'sh="C:\\Program Files\\Git\\git-bash.exe" --no-cd "%L" %*',
    'rb=C:\\Windows\\System32\\WScript.exe "%1" %*',
    'pl="%1" %*',
    'php=',
    'jar="C:\\Program Files\\Java\\bin\\javaw.exe" -jar "%1"',
    'pyw="C:\\Windows\\py.exe" "%L" %*',
  ].join('\r\n')

  test('an editor and "Open with" count, an interpreter and no answer do not', () => {
    expect(editableOf(ANSWER)).toEqual(['js', 'py', 'ps1'])
  })

  test('a .js file is linked only once the system has answered', async ($, on) => {
    computer(on, { openers: ANSWER })
    const seen = engine(on)
    await (await $.ui.mount(reply('C:/work/x.js', false))).unmount()
    expect(seen[0]).toBe('[C:/work/](file:///C:/work/)x.js')
    await (await $.ui.mount(reply('C:/work/x.js', false))).unmount()
    expect(seen.at(-1)).toBe('[C:/work/](file:///C:/work/)[x.js](file:///C:/work/x.js)')
  })
})

test('a cd during the session breaks no earlier reply', async ($, on) => {
  const { at } = computer(on)
  const seen = engine(on)
  await (await $.ui.mount(reply('./x.js', false))).unmount()
  at.cwd = 'C:\\elsewhere'
  await (await $.ui.mount(reply('./x.js', false))).unmount()
  expect(seen.at(-1)).toMatch(/file:\/\/\/C:\/work\//)
})
