import { describe, expect, test } from 'claude-code/testing'

import { candidates, codeLine, editorUrl, fileUrl, isEditable, mountsOf, pathOfUrl, opensSafely, resolvePath, rewrite, sections, windowsPath, wslUrl } from './paths'
import type { Ctx, Kind, Place } from './paths'

const WIN: Ctx = { os: 'windows', cwd: 'C:\\code\\app', home: 'C:\\Users\\me' }
const MAC: Ctx = { os: 'macos', cwd: '/Users/me/app', home: '/Users/me' }

const FILES: Record<string, Kind> = {
  'C:/work': 'dir',
  'C:/work/notes.txt': 'file',
  'C:/work/my files/a b.txt': 'file',
  'C:/work/Übersicht/naïve.txt': 'file',
  'C:/work/a folder with many spaces/the naïve café résumé final.txt': 'file',
  'C:/work/x(1).txt': 'file',
  'C:/work/setup.bat': 'file',
  'C:/work/script.js': 'file',
  'C:/work/LICENSE': 'file',
  'C:/code/app/src': 'dir',
  'C:/code/app/src/main.ts': 'file',
  'C:/code/app/src/other.ts': 'file',
  'C:/code/app/README.md': 'file',
  'C:/code/lib/index.ts': 'file',
  'C:/Users/me/.claude/CLAUDE.md': 'file',
  '/Users/me/app/src/main.ts': 'file',
  '/Users/me/.zshrc': 'file',
  '/Applications/Game.app': 'dir',
  '/Users/me/app/src': 'dir',
}

const draw = (text: string, ctx: Ctx = WIN, editable: string[] = []) =>
  rewrite(text, {
    ctx,
    look: abs => FILES[abs],
    opens: (abs, kind) => opensSafely(abs, kind, ctx.os, new Set(editable)),
  })

/** Two adjoining links: the folder up to the last slash, and the file name. */
const split = (dir: string, name: string, url: string) => `[${dir}](${url.slice(0, url.lastIndexOf('/') + 1)})[${name}](${url})`
const NOTES = 'file:///C:/work/notes.txt'
const MAIN = 'file:///C:/code/app/src/main.ts'

describe('resolvePath', () => {
  test('every Windows spelling lands on the same file', () => {
    for (const s of ['C:/work/notes.txt', 'C:\\work\\notes.txt', 'c:/work/notes.txt', '/C/work/notes.txt', '/c/work/notes.txt', '../../work/notes.txt', '..\\..\\work\\notes.txt']) {
      expect(resolvePath(s, WIN)).toBe('C:/work/notes.txt')
    }
    expect(resolvePath('~/.claude/CLAUDE.md', WIN)).toBe('C:/Users/me/.claude/CLAUDE.md')
    expect(resolvePath('C:/', WIN)).toBe('C:/')
  })

  test('network paths, NTFS streams and control characters are refused', () => {
    for (const s of ['//server/x/a.txt', '\\\\server\\x\\a.txt', 'C:/a.txt:hidden', 'C:a.txt', 'C:/a\u0007.txt', 'C:/a\u202etxt.md']) {
      expect(resolvePath(s, WIN)).toBe(undefined)
    }
    expect(resolvePath('a.txt', { os: 'windows', cwd: '\\\\server\\share' })).toBe(undefined)
    expect(resolvePath('//server/x', MAC)).toBe(undefined)
  })

  test('names Windows would read as another one are refused', () => {
    for (const s of ['C:/work/a.txt /b.txt', 'C:/work/a./b.txt', 'C:/work/x.{ED7BA470-8E54-465E-825C-99712043E01C}']) expect(resolvePath(s, WIN)).toBe(undefined)
    expect(pathOfUrl('file:///C:/work/a.md%20', WIN)).toBe(undefined)
  })

  test('folders that would mount a server are refused', () => {
    for (const s of ['/net/host/a.txt', '/Network/Servers/x', '/home/x/a.txt', '/System/Volumes/Data/home/x', '/Users/me/../../net/host']) expect(resolvePath(s, MAC)).toBe(undefined)
    expect(resolvePath('/net/host/a.txt', { os: 'linux' })).toBe(undefined)
    expect(resolvePath('/home/me/a.txt', { os: 'linux' })).toBe('/home/me/a.txt')
  })

  test('macOS: from the root, from home and relative', () => {
    expect(resolvePath('/Users/me/app/src/main.ts', MAC)).toBe('/Users/me/app/src/main.ts')
    expect(resolvePath('~/.zshrc', MAC)).toBe('/Users/me/.zshrc')
    expect(resolvePath('./src/../src/main.ts', MAC)).toBe('/Users/me/app/src/main.ts')
  })
})

describe('URLs', () => {
  test('round trip with spaces, accents and parentheses', () => {
    for (const abs of ['C:/work/my files/a b.txt', 'C:/work/Übersicht/naïve.txt', 'C:/work/x(1)#%.txt']) {
      const url = fileUrl(abs, 'file')
      expect(/[\s()#]/.test(url)).toBe(false)
      expect(pathOfUrl(url, WIN)).toBe(abs)
    }
    expect(fileUrl('C:/work', 'dir')).toBe('file:///C:/work/')
    expect(fileUrl('/Users/me', 'dir')).toBe('file:///Users/me/')
    expect(pathOfUrl('file://localhost/C:/work/a.txt', WIN)).toBe('C:/work/a.txt')
    expect(pathOfUrl('file://server/C:/work/a.txt', WIN)).toBe(undefined)
  })
})

describe('rewrite', () => {
  test('the Windows spellings in plain text', () => {
    expect(draw('C:/work/notes.txt')).toBe('[C:/work/](file:///C:/work/)[notes.txt](file:///C:/work/notes.txt)')
    expect(draw('C:\\work\\notes.txt')).toBe('[C:\\\\work\\\\](file:///C:/work/)[notes.txt](file:///C:/work/notes.txt)')
    expect(draw('/C/work/notes.txt')).toBe(split('/C/work/', 'notes.txt', NOTES))
    expect(draw('src/main.ts')).toBe(split('src/', 'main.ts', MAIN))
    expect(draw('../lib/index.ts')).toBe(split('../lib/', 'index.ts', 'file:///C:/code/lib/index.ts'))
  })

  test('a folder is one link', () => {
    expect(draw('C:/work/')).toBe('[C:/work/](file:///C:/work/)')
    expect(draw('see C:/work.')).toBe('see [C:/work](file:///C:/work/).')
    expect(draw('src/')).toBe('[src/](file:///C:/code/app/src/)')
    expect(draw('in src/ and nowhere/ else')).toBe('in [src/](file:///C:/code/app/src/) and nowhere/ else')
  })

  test('what does not exist is left alone', () => {
    for (const s of ['C:/not/here.txt', 'and/or 1/2 24/7', '../nothing', '$HOME/work/notes.txt', '%TEMP%\\a.txt', 'a@b.com/x']) expect(draw(s)).toBe(s)
  })

  test('the visible text is exactly what Claude wrote', () => {
    const shown = (s: string) => s.replace(/\[((?:[^\]\\]|\\.)*)\]\([^)]*\)/g, '$1').replace(/\\([\\_~*])/g, '$1')
    for (const s of ['C:/work/notes.txt:42 and C:\\work\\notes.txt, ../lib/index.ts or C:/work/setup.bat.', '| src/main.ts | C:/work/ |']) {
      expect(shown(draw(s))).toBe(s)
    }
  })

  test('line numbers and punctuation stay outside the link', () => {
    const notes = split('C:/work/', 'notes.txt', NOTES)
    expect(draw('(see C:/work/notes.txt:42).')).toBe(`(see ${notes}:42).`)
    expect(draw('C:/work/notes.txt:42:7, then')).toBe(`${notes}:42:7, then`)
    expect(draw('**C:/work/notes.txt**')).toBe(`**${notes}**`)
    expect(draw('C:/work/x(1).txt')).toBe(split('C:/work/', 'x(1).txt', 'file:///C:/work/x%281%29.txt'))
  })

  test('spaces and accents in names', () => {
    expect(draw('the file C:/work/my files/a b.txt is there')).toBe(
      `the file ${split('C:/work/my files/', 'a b.txt', 'file:///C:/work/my%20files/a%20b.txt')} is there`,
    )
    expect(draw('C:/work/Übersicht/naïve.txt').startsWith('[C:/work/Übersicht/](file:///C:/work/%C3%9Cbersicht/)[naïve.txt](')).toBe(true)
  })

  test('many spaces in both the folder and the file name', () => {
    const out = draw('C:/work/a folder with many spaces/the naïve café résumé final.txt, and then more ordinary words')
    expect(out.startsWith('[C:/work/a folder with many spaces/](file:///C:/work/a%20folder%20with%20many%20spaces/)[the naïve café résumé final.txt](')).toBe(true)
    expect(out.endsWith('.txt), and then more ordinary words')).toBe(true)
  })

  test('a long sentence after a path does not multiply the lookups', () => {
    expect(candidates('C:/work/notes.txt is a file with a great many different words in it and nothing more', WIN).length).toBe(6)
  })

  test('two paths on a line, apart and glued together', () => {
    expect(draw('C:/work/notes.txt and /c/work/notes.txt')).toBe(`${split('C:/work/', 'notes.txt', NOTES)} and ${split('/c/work/', 'notes.txt', NOTES)}`)
    expect(draw('src/main.ts,src/other.ts')).toBe(`${split('src/', 'main.ts', MAIN)},${split('src/', 'other.ts', 'file:///C:/code/app/src/other.ts')}`)
  })

  test('backticks: a path, and paths inside a command', () => {
    const inner = split('`C:/work/`', '`notes.txt`', NOTES)
    expect(draw('`C:\\work\\notes.txt`')).toBe(split('`C:\\work\\`', '`notes.txt`', NOTES))
    expect(draw('`C:/work/notes.txt:3`')).toBe(inner + '`:3`')
    expect(draw('`cat C:/work/notes.txt`')).toBe(`\`cat \`${inner}`)
    expect(draw('`cp C:/work/notes.txt /tmp && ls`')).toBe(`\`cp \`${inner}\` /tmp && ls\``)
    // Markdown strips one space from each side, so one is added to each.
    expect(draw('`diff C:/work/notes.txt C:/work/notes.txt`')).toBe(`\`diff \`${inner}\` \`${inner}`)
    expect(draw('`a C:/work/notes.txt b C:/work/notes.txt`')).toBe(`\`a \`${inner}\`  b  \`${inner}`)
    expect(draw('`git status and/or`')).toBe('`git status and/or`')
  })

  test('backticks: pieces without a link stay one piece of code', () => {
    // Two pieces of code side by side would show the backticks between them.
    expect(draw('`C:/work/LICENSE:3`')).toBe('[`C:/work/`](file:///C:/work/)`LICENSE:3`')
    expect(draw('`cat C:/work/LICENSE:3 x`')).toBe('`cat `[`C:/work/`](file:///C:/work/)`LICENSE:3 x`')
  })

  test('code blocks are left alone, unclosed ones too', () => {
    for (const s of ['```\nC:/work/notes.txt\n```', '```sh\nC:/work/notes.txt', '- x\n  ```\n  C:/work/notes.txt\n  ```', 'text\n\n    C:/work/notes.txt']) {
      expect(draw(s)).toBe(s)
    }
    expect(draw('```\nx\n```\nC:/work/').endsWith('[C:/work/](file:///C:/work/)')).toBe(true)
    expect(draw('- a\n    - C:/work/')).toBe('- a\n    - [C:/work/](file:///C:/work/)')
  })

  test('web links and images are left alone, links to files get a full address', () => {
    for (const s of ['https://example.com/work', '[x](https://example.com/a/b)', '![x](C:/work/notes.txt)', '<https://example.com/a>', '[x](#section)', '[x](mailto:a@b.com)']) {
      expect(draw(s)).toBe(s)
    }
    expect(draw('[CLAUDE.md:4](C:/Users/me/.claude/CLAUDE.md:4)')).toBe('[CLAUDE.md:4](file:///C:/Users/me/.claude/CLAUDE.md)')
    expect(draw('[readme](README.md)')).toBe('[readme](file:///C:/code/app/README.md)')
    expect(draw('file:///C:/work/notes.txt.')).toBe(split('file:///C:/work/', 'notes.txt', NOTES) + '.')
  })

  test('a link labelled with its own path is split as well', () => {
    expect(draw('[src/main.ts:7](src/main.ts#L7)')).toBe(split('src/', 'main.ts', MAIN) + ':7')
    expect(draw('[`src/main.ts`](src/main.ts)')).toBe(split('`src/`', '`main.ts`', MAIN))
    expect(draw('[src/other.ts](src/main.ts)')).toBe(`[src/other.ts](${MAIN})`)
  })

  test('programs and unconfirmed scripts link to their folder only', () => {
    expect(draw('C:/work/setup.bat')).toBe('[C:/work/](file:///C:/work/)setup.bat')
    expect(draw('`C:/work/setup.bat`')).toBe('[`C:/work/`](file:///C:/work/)`setup.bat`')
    expect(draw('[click](file:///C:/work/setup.bat)')).toBe('[click](file:///C:/work/)')
    expect(draw('C:/work/script.js')).toBe('[C:/work/](file:///C:/work/)script.js')
    expect(draw('C:/work/LICENSE')).toBe('[C:/work/](file:///C:/work/)LICENSE')
    expect(draw('C:/work/script.js', WIN, ['js'])).toBe(split('C:/work/', 'script.js', 'file:///C:/work/script.js'))
  })

  test('a table keeps its columns', () => {
    expect(draw('| C:/work/ | text |')).toBe('| [C:/work/](file:///C:/work/) | text |')
  })

  test('macOS', () => {
    expect(draw('src/main.ts:3 and ~/.zshrc', MAC)).toBe(
      `${split('src/', 'main.ts', 'file:///Users/me/app/src/main.ts')}:3 and [\\~/](file:///Users/me/).zshrc`,
    )
    expect(draw('./src', MAC)).toBe('[./src](file:///Users/me/app/src/)')
    expect(draw('/Applications/Game.app', MAC)).toBe('[/Applications/](file:///Applications/)Game.app')
  })
})

describe('opensSafely', () => {
  const none = new Set<string>()

  test('only known harmless types open, on every system', () => {
    for (const os of ['windows', 'macos', 'linux'] as const) {
      for (const name of ['notes.txt', 'README.md', 'main.ts', 'a.b.JSON', 'photo.png', 'report.pdf']) expect(opensSafely(`/x/${name}`, 'file', os, none)).toBe(true)
      for (const name of ['a.exe', 'a.EXE', 'a.bat', 'a.txt.lnk', 'a.msi', 'a.hta', 'a.command', 'a.desktop', 'a.docm', 'a.csproj', 'a.sln', 'a.zip', 'a.pyz', 'a.unknown', 'a.b c', 'a.md\u200b']) {
        expect(opensSafely(`/x/${name}`, 'file', os, none)).toBe(false)
      }
    }
  })

  test('a file without an extension never opens: LICENSE would run LICENSE.exe', () => {
    for (const os of ['windows', 'macos', 'linux'] as const) for (const name of ['LICENSE', 'Makefile', 'configure']) expect(opensSafely(`/x/${name}`, 'file', os, none)).toBe(false)
    expect(opensSafely('C:/x/.gitignore', 'file', 'windows', none)).toBe(true)
    expect(opensSafely('/x/.zshrc', 'file', 'macos', none)).toBe(false)
    expect(opensSafely('C:/x/.exe', 'file', 'windows', none)).toBe(false)
  })

  test('scripts: by the system\'s answer on Windows, never Terminal\'s or Python\'s on macOS', () => {
    expect(opensSafely('C:/x/a.py', 'file', 'windows', none)).toBe(false)
    expect(opensSafely('C:/x/a.py', 'file', 'windows', new Set(['py']))).toBe(true)
    expect(opensSafely('/x/a.py', 'file', 'macos', none)).toBe(false)
    expect(opensSafely('/x/a.js', 'file', 'macos', none)).toBe(true)
  })

  test('folders open, except macOS bundles', () => {
    for (const name of ['src', 'highlight.js', 'v1.2.3', '.github']) expect(opensSafely(`/x/${name}`, 'dir', 'macos', none)).toBe(true)
    for (const name of ['Game.app', 'x.prefPane', 'x.workflow']) expect(opensSafely(`/x/${name}`, 'dir', 'macos', none)).toBe(false)
    expect(opensSafely('C:/x/Game.app', 'dir', 'windows', none)).toBe(true)
  })
})

describe('line numbers', () => {
  const env = {
    ctx: WIN,
    look: (abs: string) => FILES[abs],
    opens: (abs: string, kind: Kind) => opensSafely(abs, kind, 'windows', new Set<string>()),
    lineHref: (abs: string, at: Place) => (isEditable(abs) ? editorUrl('vscode', abs, at) : undefined),
  }

  test('the number is a link of its own, to that line', () => {
    expect(rewrite('src/main.ts:42', env)).toBe(split('src/', 'main.ts', MAIN) + '[:42](vscode://file/C:/code/app/src/main.ts:42)')
    expect(rewrite('`src/main.ts:42:7`, then', env)).toBe(split('`src/`', '`main.ts`', MAIN) + '[`:42:7`](vscode://file/C:/code/app/src/main.ts:42:7), then')
    expect(rewrite('src/main.ts#L42', env).endsWith('[#L42](vscode://file/C:/code/app/src/main.ts:42)')).toBe(true)
    expect(codeLine('src/main.ts:3 x', env).slice(2)).toEqual([{ text: ':3', url: 'vscode://file/C:/code/app/src/main.ts:3' }, { text: ' x' }])
  })

  test('a file no click may open still opens at a line: an editor runs nothing', () => {
    expect(rewrite('C:/work/script.js:3', env)).toBe('[C:/work/](file:///C:/work/)script.js[:3](vscode://file/C:/work/script.js:3)')
  })

  test('a link labelled with a line gets the number as well', () => {
    expect(rewrite('[main.ts:42](src/main.ts#L42)', env)).toBe(`[main.ts](${MAIN})[:42](vscode://file/C:/code/app/src/main.ts:42)`)
    expect(rewrite('[main.ts:42](src/main.ts)', env)).toBe(`[main.ts:42](${MAIN})`)
    expect(rewrite('[the parser](src/main.ts#L42)', env)).toBe(`[the parser](${MAIN})`)
  })

  test('a folder has no lines, and spaces are encoded', () => {
    expect(rewrite('C:/work:3', env)).toBe('[C:/work](file:///C:/work/):3')
    expect(editorUrl('vscode', 'C:/my files/a(1).ts', { line: 2, column: undefined })).toBe('vscode://file/C:/my%20files/a%281%29.ts:2')
  })
})

describe('codeLine', () => {
  const line = (s: string) => codeLine(s, { ctx: WIN, look: abs => FILES[abs], opens: (abs, kind) => opensSafely(abs, kind, 'windows', new Set()) })

  test('splits a line of code into text and links, changing no character', () => {
    expect(line('  cat "C:/work/notes.txt" > src/main.ts  # x')).toEqual([
      { text: '  cat "' },
      { text: 'C:/work/', url: 'file:///C:/work/' },
      { text: 'notes.txt', url: NOTES },
      { text: '" > ' },
      { text: 'src/', url: 'file:///C:/code/app/src/' },
      { text: 'main.ts', url: MAIN },
      { text: '  # x' },
    ])
    expect(line('C:\\work\\setup.bat:3')).toEqual([{ text: 'C:\\work\\', url: 'file:///C:/work/' }, { text: 'setup.bat' }, { text: ':3' }])
  })

  test('a web address is not a path', () => {
    for (const s of ['const x = a / b', '', 'curl https://example.com/src/main.ts']) expect(line(s).some(p => p.url !== undefined)).toBe(false)
  })
})

describe('sections', () => {
  test('code blocks at column 0, everything else together', () => {
    const text = 'a\n\n```sh\nls\n\n# x\n```\nb\n~~~\n```\n~~~\n- l\n  ```\n  code\n  ```\n```\nunclosed'
    const parts = sections(text)
    expect(parts.map(p => p.code?.source)).toEqual([undefined, 'ls\n\n# x', undefined, '```', undefined])
    expect(parts.map(p => p.text).join('\n')).toBe(text)
  })
})

test('crafted text stays cheap: long words and lines are skipped', () => {
  const env = { ctx: WIN, look: () => undefined, opens: () => true }
  for (const s of [')'.repeat(20_000), '('.repeat(10_000) + ')'.repeat(20_000), '.)'.repeat(10_000)]) {
    expect(candidates(`C:/${s}`, WIN)).toEqual([])
    expect(codeLine(`C:/${s}`, env).length).toBe(1)
  }
  expect(candidates(`C:/work/${'a'.repeat(1_100)} C:/work/notes.txt`, WIN)).toEqual(['C:/work/notes.txt'])
  expect(sections('```x\n'.repeat(5_000)).length).toBe(1)
  // Backtick runs of growing length made the inline code pattern cubic.
  const runs = Array.from({ length: 130 }, (_, i) => '`'.repeat(i + 1)).join(' a/b ')
  expect(rewrite(runs, env)).toBe(runs)
})

test('candidates lists what rewrite will ask about', () => {
  expect(candidates('`C:/work/notes.txt` and src/main.ts:4', WIN)).toEqual(['C:/work/notes.txt', 'C:/code/app/src/main.ts'])
})

describe('WSL', () => {
  // As /proc/mounts has it: a backslash is `\134`, a space `\040`.
  const TABLE = [
    '/dev/sdd / ext4 rw,relatime 0 0',
    'drivers /usr/lib/wsl/drivers 9p ro,aname=drivers 0 0',
    'C:\\134 /mnt/c 9p rw,aname=drvfs;path=C:\\134;uid=1000 0 0',
    'D:\\134my\\040files /media/d drvfs rw 0 0',
    '\\134\\134server\\134share /mnt/z 9p rw 0 0',
    '/dev/sde /mnt/e ext4 rw 0 0',
    '/dev/sdf /mnt/c/linux ext4 rw 0 0',
    '',
  ].join('\n')
  const wsl = { distro: 'Ubuntu', mounts: mountsOf(TABLE, 'Ubuntu') }
  const ctx: Ctx = { os: 'linux', cwd: '/home/me/app', home: '/home/me', wsl }

  test('a path as Windows spells it, by what is really mounted there', () => {
    for (const [abs, windows] of [
      ['/mnt/c/work/a b.txt', 'C:/work/a b.txt'],
      ['/mnt/c', 'C:/'],
      ['/media/d/x.txt', 'D:/my files/x.txt'],
      ['/home/me/a.txt', '//wsl.localhost/Ubuntu/home/me/a.txt'],
      ['/', '//wsl.localhost/Ubuntu/'],
      ['/mnt/cd/a.txt', '//wsl.localhost/Ubuntu/mnt/cd/a.txt'],
      // A Linux disk, though its name looks like a drive's.
      ['/mnt/e/a.txt', '//wsl.localhost/Ubuntu/mnt/e/a.txt'],
      ['/mnt/c/linux/a.txt', '//wsl.localhost/Ubuntu/mnt/c/linux/a.txt'],
      ['/mnt/z/a.txt', undefined],
      ['/usr/lib/wsl/drivers/a.txt', undefined],
    ] as const) {
      expect(windowsPath(abs, wsl)).toBe(windows)
    }
  })

  test('Linux and Windows spellings land on the same file', () => {
    for (const s of ['/mnt/c/work/a.txt', 'C:\\work\\a.txt', 'c:/work/a.txt', 'C:\\work\\x\\..\\a.txt']) expect(resolvePath(s, ctx)).toBe('/mnt/c/work/a.txt')
    for (const s of ['a.txt', '~/app/a.txt', '\\\\wsl.localhost\\Ubuntu\\home\\me\\app\\a.txt', '\\\\wsl$\\ubuntu\\home\\me\\app\\a.txt', '//wsl.localhost/Ubuntu/home/me/app/a.txt']) {
      expect(resolvePath(s, ctx)).toBe('/home/me/app/a.txt')
    }
  })

  test('servers, other distributions and drives that are not mounted are refused', () => {
    for (const s of ['\\\\server\\share\\a.txt', '//server/share/a.txt', '\\\\wsl.localhost\\Debian\\home\\a.txt', 'X:\\a.txt', '/mnt/z/a.txt']) expect(resolvePath(s, ctx)).toBe(undefined)
  })

  test('names Windows would read as another one are refused, in WSL only', () => {
    for (const s of ['/home/me/a.txt /b.txt', '/home/me/a./b.txt', '/home/me/x\\..\\evil.txt', '/home/me/a.txt:hidden', '/home/me/a"b.txt', '/home/me/x.{ED7BA470-8E54-465E-825C-99712043E01C}']) {
      expect(resolvePath(s, ctx)).toBe(undefined)
      expect(resolvePath(s, { os: 'linux' })).toBe(s)
    }
  })

  test('addresses, there and back', () => {
    expect(wslUrl('/mnt/c/work/a b.txt', 'file', wsl)).toBe('file:///C:/work/a%20b.txt')
    expect(wslUrl('/mnt/c', 'dir', wsl)).toBe('file:///C:/')
    expect(wslUrl('/home/me/x(1).txt', 'file', wsl)).toBe('file://wsl.localhost/Ubuntu/home/me/x%281%29.txt')
    expect(wslUrl('/home/me/docs', 'dir', wsl)).toBe('file://wsl.localhost/Ubuntu/home/me/docs/')
    expect(wslUrl('/mnt/z/a.txt', 'file', wsl)).toBe(undefined)
    for (const abs of ['/mnt/c/work/a b.txt', '/home/me/x(1).txt']) expect(pathOfUrl(wslUrl(abs, 'file', wsl)!, ctx)).toBe(abs)
    expect(pathOfUrl('file:///home/me/a.txt', ctx)).toBe('/home/me/a.txt')
    expect(pathOfUrl('file://server/share/a.txt', ctx)).toBe(undefined)
  })

  test('the editor opens a Linux file through its WSL connection', () => {
    const at = { line: 42, column: 7 }
    expect(editorUrl('vscode', '/mnt/c/work/a.ts', at, wsl)).toBe('vscode://file/C:/work/a.ts:42:7')
    expect(editorUrl('vscode', '/home/me/a b.ts', at, wsl)).toBe('vscode://vscode-remote/wsl+Ubuntu/home/me/a%20b.ts:42:7')
  })

  const files: Record<string, Kind> = { '/mnt/c/work/notes.txt': 'file', '/mnt/c/work': 'dir', '/home/me/app/src/main.ts': 'file', '/home/me/app/src': 'dir' }
  const env = {
    ctx,
    look: (abs: string) => files[abs],
    opens: (abs: string, kind: Kind) => opensSafely(abs, kind, 'windows', new Set<string>()),
    lineHref: (abs: string, at: Place) => editorUrl('vscode', abs, at, wsl),
  }

  test('Windows spellings in a reply, in backticks and in code', () => {
    const urlOf = (abs: string, kind: Kind) => wslUrl(abs, kind, wsl)
    expect(rewrite('see `C:\\work\\notes.txt`', { ...env, urlOf })).toBe('see [`C:\\work\\`](file:///C:/work/)[`notes.txt`](file:///C:/work/notes.txt)')
    expect(codeLine('cat \\\\wsl.localhost\\Ubuntu\\home\\me\\app\\src\\main.ts', { ...env, urlOf })).toEqual([
      { text: 'cat ' },
      { text: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app\\src\\', url: 'file://wsl.localhost/Ubuntu/home/me/app/src/' },
      { text: 'main.ts', url: 'file://wsl.localhost/Ubuntu/home/me/app/src/main.ts' },
    ])
  })

  test('without an address the name stays text, the line number does not', () => {
    const none = { ...env, urlOf: () => undefined }
    const line = 'vscode://vscode-remote/wsl+Ubuntu/home/me/app/src/main.ts:42'
    expect(rewrite('src/main.ts:42 in src/', none)).toBe(`src/main.ts[:42](${line}) in src/`)
    expect(rewrite('[main.ts:42](src/main.ts#L42)', none)).toBe(`main.ts[:42](${line})`)
    expect(rewrite('[the parser](src/main.ts)', none)).toBe('the parser')
    expect(rewrite('`src/main.ts:42`', none)).toBe(`\`src/main.ts\`[\`:42\`](${line})`)
    expect(rewrite('`cat src/main.ts:42 x`', none)).toBe(`\`cat src/main.ts\`[\`:42\`](${line})\` x\``)
    for (const s of ['`src/main.ts`', '`cat src/main.ts`', '` src/main.ts `']) expect(rewrite(s, none)).toBe(s)
  })
})
