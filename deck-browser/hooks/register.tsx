import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderNode } from 'claude-code'

import type { Loc, PageView, Preview } from '../types'

const PANE = 'files'

const stackAtom = atom({ plugin: 'deck-browser', key: 'stack' } as const, [] as Loc[])
const pageAtom = atom({ plugin: 'deck-browser', key: 'page' } as const, null as PageView | null)
const previewAtom = atom({ plugin: 'deck-browser', key: 'preview' } as const, null as Preview | null)
const touchedAtom = atom({ plugin: 'deck-browser', key: 'touched' } as const, [] as string[])
const tickAtom = atom({ plugin: 'deck-browser', key: 'tick' } as const, 0)
const isOpenAtom = atom({ plugin: 'deck-browser', key: 'isOpen' } as const, false)
const openCountAtom = atom({ plugin: 'deck-browser', key: 'openCount' } as const, 0)
const followAtom = atom({ plugin: 'deck-browser', key: 'follow' } as const, true)

const HIDDEN = new Set(['node_modules', '__pycache__', '.git', '.DS_Store', '.venv'])
const TEXT_EXT = /\.(md|txt|json|jsonl|py|ts|tsx|js|mjs|cjs|sh|yaml|yml|toml|csv|sql)$/i
const HTML_EXT = /\.html?$/i
const MAX_ROWS = 300
const MAX_PREVIEW_BYTES = 200_000
const WIDE = 130
const LIST_WIDTH = 36
const MAX_IMAGES = 25
const CRUMBS = 6

// Terminal cells are about 2.2 times taller than wide.
const CELL_RATIO = 2.2


type Engine = EngineInterface

const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`)
const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/'
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const clip = (text: string, room: number) => (text.length > room ? text.slice(0, room - 1) + '…' : text)
const kindOf = (path: string): Loc['kind'] => (HTML_EXT.test(path) ? 'html' : 'text')

const pad = (n: number) => String(n).padStart(2, '0')

// Today's files show the time; older ones show DD/MM.
const stamp = (now: number, mtimeMs: number) => {
  const d = new Date(mtimeMs)
  const isToday = d.toDateString() === new Date(now).toDateString()
  return isToday ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`
}

// Names that differ only by a date, version or draft marker count as versions of one file.
const versionKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/\d{4}-\d{2}-\d{2}(t\d{2}-?\d{2})?/g, '')
    .replace(/\d{2}-\d{2}-\d{4}/g, '')
    .replace(/[-_ ]?v\d+(\.\d+)*(?=[-_ .]|$)/g, '')
    .replace(/[-_ ]r\d+(?=[-_ .]|$)/g, '')
    .replace(/[-_ ]?(final|draft|copy|old|new|latest)(?=[-_ .]|$)/g, '')
    .replace(/\s*\(\d+\)/g, '')
    .replace(/[-_ ]+/g, '-')
    .replace(/-(?=\.)|^-/g, '')

const iconOf = (name: string, isDir: boolean) => {
  if (isDir) return '📁'
  if (HTML_EXT.test(name)) return '🌐'
  if (/\.md$/i.test(name)) return '📝'
  return '📄'
}

async function resolvePath($: Engine, input: string) {
  const text = input.trim()
  if (text === '') return $.session.cwd()
  if (text.startsWith('~/')) return join((await $.env.get('HOME')) ?? '', text.slice(2))
  if (text.startsWith('/')) return text
  return join(await $.session.cwd(), text)
}

async function current($: Engine): Promise<Loc> {
  const stack = await read($, stackAtom)
  return stack[stack.length - 1] ?? { kind: 'dir', path: await $.session.cwd() }
}

async function renderPage($: Engine, file: string, options: { mode?: 'slides' | 'pages'; force?: boolean } = {}) {
  await update($, pageAtom, (old): PageView | null =>
    old?.file === file
      ? { ...old, status: 'rendering', message: '' }
      : {
          file,
          title: baseName(file),
          shots: [],
          sizes: [],
          index: 0,
          status: 'rendering',
          message: '',
          mode: 'pages',
          hasSlides: false,
        },
  )

  const home = (await $.env.get('HOME')) ?? ''
  const uv = (await $.fs.exists(`${home}/.local/bin/uv`)) ? `${home}/.local/bin/uv` : 'uv'
  const argv = [uv, 'run', '-q', '--with', 'playwright', 'python', '-I', `${$.plugin.root}/scripts/render_deck.py`, file]
  argv.push('--mode', options.mode ?? 'auto')
  if (options.force) argv.push('--force')

  const ran = await $.process
    .run(argv, { timeoutMs: 180_000 })
    .catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: String(error) }))
  const start = ran.stdout.indexOf('{')

  if (ran.exitCode !== 0 || start < 0) {
    const lines = ran.stderr.trim().split('\n')
    const message = lines[lines.length - 1] || 'render failed'
    await update($, pageAtom, (old): PageView | null =>
      old?.file === file ? { ...old, status: 'error', message } : old,
    )
    return { isOk: false, pages: 0, message }
  }

  const out = JSON.parse(ran.stdout.slice(start)) as {
    title: string
    shots: string[]
    mode: 'slides' | 'pages'
    has_slides: boolean
    sizes: number[][]
  }
  await update($, pageAtom, (old): PageView | null => ({
    file,
    title: out.title || baseName(file),
    shots: out.shots,
    sizes: out.sizes,
    index: old?.file === file && old.mode === out.mode ? Math.min(old.index, Math.max(0, out.shots.length - 1)) : 0,
    status: 'ready',
    message: '',
    mode: out.mode,
    hasSlides: out.has_slides,
  }))
  return { isOk: true, pages: out.shots.length, message: '' }
}

async function loadPreview($: Engine, file: string) {
  const stat = await $.fs.stat(file).catch(() => null)
  if (!stat || stat.size > MAX_PREVIEW_BYTES) {
    await update($, previewAtom, () => ({ file, text: '_Too big to preview here. Use Open in browser._', isMarkdown: true }))
    return
  }
  const text = await $.fs.read(file)
  await update($, previewAtom, () => ({ file, text, isMarkdown: /\.md$/i.test(file) }))
}

async function load($: Engine, loc: Loc) {
  if (loc.kind === 'html') {
    const page = await read($, pageAtom)
    if (page?.file !== loc.path || page.status === 'error') await renderPage($, loc.path)
  }
  if (loc.kind === 'text') await loadPreview($, loc.path)
}

async function go($: Engine, loc: Loc) {
  await update($, stackAtom, stack => {
    const top = stack[stack.length - 1]
    return top?.kind === loc.kind && top.path === loc.path ? stack : [...stack, loc].slice(-100)
  })
  await load($, loc)
}

async function back($: Engine) {
  const stack = await read($, stackAtom)
  if (stack.length < 2) return
  await update($, stackAtom, list => list.slice(0, -1))
  await load($, await current($))
}

async function openPane($: Engine, focus: boolean) {
  const opened = await $.ui.open(focus ? { id: PANE, title: 'Files', focus: true } : { id: PANE, title: 'Files' })
  if (opened.isPlaced) await update($, isOpenAtom, () => true)
  await update($, openCountAtom, n => n + 1)
  return opened
}

// Follow mode opens each HTML file Claude writes and keeps it fresh.
async function followFile($: Engine, path: string) {
  await update($, touchedAtom, list => (list.includes(path) ? list : [...list, path]))
  const page = await read($, pageAtom)

  if (HTML_EXT.test(path) && (await read($, followAtom))) {
    const top = await current($)
    if (top.path !== path) await update($, stackAtom, stack => [...stack, { kind: 'html' as const, path }].slice(-100))
    await openPane($, false)
    void renderPage($, path, { mode: page?.file === path ? page.mode : undefined, force: true })
    return
  }
  if (page?.file === path) void renderPage($, path, { mode: page.mode, force: true })
  const preview = await read($, previewAtom)
  if (preview?.file === path) void loadPreview($, path)
}

const MAX_SCAN_DIRS = 12

// Allows for coarse file timestamps.
const MTIME_SLACK_MS = 2_000

// Folders a shell command points at: the working folder, any `cd` target,
// and the folder of every path-like word (a build script, an --out file).
async function foldersIn($: Engine, command: string) {
  let base = await $.session.cwd()
  const home = (await $.env.get('HOME')) ?? ''
  const folders = new Set<string>([base])
  const words = command.split(/[\s;&|()<>=]+/).map(word => word.replace(/^['"]|['"]$/g, '')).filter(Boolean)
  const absolute = (word: string) =>
    word.startsWith('/') ? word : word.startsWith('~/') ? join(home, word.slice(2)) : join(base, word.replace(/^\.\//, ''))

  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? ''
    const target = words[i + 1]
    if (word === 'cd' && target) {
      base = absolute(target)
      folders.add(base)
      i++
      continue
    }
    if (word.startsWith('-') || !(word.includes('/') || /\.\w{1,5}$/.test(word))) continue
    const path = absolute(word)
    const stat = await $.fs.stat(path).catch(() => null)
    if (stat?.kind === 'dir') folders.add(path)
    else folders.add(parentOf(path))
  }
  return [...folders].slice(0, MAX_SCAN_DIRS)
}

// The newest HTML file in those folders that changed while the command ran.
async function htmlWrittenBy($: Engine, command: string, startedAt: number) {
  let newest: { path: string; mtimeMs: number } | null = null
  for (const folder of await foldersIn($, command)) {
    const entries = await $.fs.list(folder).catch(() => [])
    for (const one of entries) {
      if (one.kind !== 'file' || !HTML_EXT.test(one.name) || one.mtimeMs < startedAt - MTIME_SLACK_MS) continue
      if (!newest || one.mtimeMs > newest.mtimeMs) newest = { path: join(folder, one.name), mtimeMs: one.mtimeMs }
    }
  }
  return newest?.path ?? null
}

const PATH_IN_TEXT = /(`?)((?:~\/|\/|\.{0,2}\/)?[\w.@+-]+(?:\/[\w.@+ -]*[\w.@+-])*\.[A-Za-z0-9]{1,6})\1(?![\w/(\]])/g
const MAX_PATH_CHECKS = 40
const existsCache = new Map<string, boolean>()

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const SHELL_PROMPT_LINE = /^\s*[!$] /
const INLINE_CODE = /`([^`\n]+)`/g
const SHELL_VERB = /^(?:rm|cp|mv|ln|cat|less|head|tail|ls|cd|open|touch|mkdir|rmdir|chmod|chown|find|grep|rg|sed|awk|echo|printf|git|gh|python3?|node|npm|npx|bun|uv|pip3?|bash|sh|zsh|source|curl|wget|tar|unzip|zip|claude|tsc|code|vim|nano|sudo|env|export|diff|xargs|jq|kill|adacli|ntn)(?:\s|$)/

type Range = readonly [number, number]

function isCommandSpan(body: string) {
  const trimmed = body.trim()
  return /\s/.test(trimmed) || /^[!$]/.test(trimmed) || SHELL_VERB.test(trimmed)
}

function codeRanges(text: string): Range[] {
  const ranges: Range[] = []
  let offset = 0
  let fence: { marker: string; start: number } | null = null
  for (const line of text.split('\n')) {
    const end = offset + line.length
    if (fence) {
      const close = line.match(FENCE_OPEN)?.[1]
      if (close && close[0] === fence.marker[0] && close.length >= fence.marker.length && line.trim() === close) {
        ranges.push([fence.start, end])
        fence = null
      }
    } else {
      const open = line.match(FENCE_OPEN)?.[1]
      if (open) fence = { marker: open, start: offset }
      else if (SHELL_PROMPT_LINE.test(line)) ranges.push([offset, end])
    }
    offset = end + 1
  }
  if (fence) ranges.push([fence.start, text.length])
  for (const span of text.matchAll(INLINE_CODE)) {
    const start = span.index ?? 0
    if (isCommandSpan(span[1] ?? '')) ranges.push([start, start + span[0].length])
  }
  return ranges
}

async function linkPaths($: Engine, text: string) {
  const protectedRanges = codeRanges(text)
  const isProtected = (at: number) => protectedRanges.some(([start, end]) => at >= start && at < end)
  const hrefs = new Map<string, string>()
  const edits: { start: number; end: number; replacement: string }[] = []
  const found = [...text.matchAll(PATH_IN_TEXT)].filter(match => !isProtected(match.index ?? 0)).slice(0, MAX_PATH_CHECKS)
  for (const match of found) {
    const start = match.index ?? 0
    const word = match[2] ?? ''
    const before = text[start - 1] ?? ''
    if (!word.includes('/') || before === '(' || before === '[' || /^https?:/.test(word)) continue
    const path = await resolvePath($, word)
    if (!existsCache.has(path)) existsCache.set(path, await $.fs.exists(path).catch(() => false))
    if (!existsCache.get(path)) continue
    const href = 'file://' + encodeURI(path)
    hrefs.set(href, path)
    edits.push({ start, end: start + match[0].length, replacement: `[${word}](${href})` })
  }
  if (edits.length === 0) return null

  let linked = ''
  let cursor = 0
  for (const edit of edits) {
    linked += text.slice(cursor, edit.start) + edit.replacement
    cursor = edit.end
  }
  linked += text.slice(cursor)
  return { linked, hrefs }
}

// Opens a file in the pane; one the pane can't draw opens its folder instead.
async function openInPane($: Engine, path: string) {
  const stat = await $.fs.stat(path).catch(() => null)
  if (!stat) {
    existsCache.delete(path)
    $.ui.toast(`Nothing at ${path}`)
    return
  }
  await openPane($, true)
  if (stat.kind === 'dir') await go($, { kind: 'dir', path })
  else if (HTML_EXT.test(path) || TEXT_EXT.test(path)) await go($, { kind: kindOf(path), path })
  else await go($, { kind: 'dir', path: parentOf(path) })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'files', description: 'Open the Files pane, optionally at a folder or file' })
    await $.command.register({ name: 'view', description: 'Show an HTML file in the Files pane' })
    await $.tool.register({
      name: 'show_html',
      description:
        "Show an HTML file (a deck, report or any page) as images in the person's terminal Files pane. " +
        'Use after building or editing an HTML file when the person wants to see it.',
      inputSchema: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Path to the .html file' } },
        required: ['path'],
      },
    })

    // Refreshes file ages and new files while the pane is open.
    $.clock.every(15_000, () => void update($, tickAtom, n => n + 1))

    return next(e)
  })

  on('command.run', { command: 'files' }, async ($, e) => {
    const path = await resolvePath($, e.args)
    const stat = await $.fs.stat(path).catch(() => null)
    if (!stat) return { text: `Nothing at ${path}.` }
    await openPane($, true)
    void go($, stat.kind === 'dir' ? { kind: 'dir', path } : { kind: kindOf(path), path })

    return { text: `Files pane opened at ${path}.` }
  })

  on('command.run', { command: 'view' }, async ($, e) => {
    if (e.args.trim() === '') return { text: 'Usage: /view <path to .html>' }
    const path = await resolvePath($, e.args)
    if (!(await $.fs.exists(path))) return { text: `No file at ${path}.` }
    await openPane($, true)
    void go($, { kind: kindOf(path), path })

    return { text: `Showing ${baseName(path)} in the Files pane.` }
  })

  on('tool.call', { tool: 'mcp__deck-browser__show_html' }, async ($, e) => {
    const input = e as unknown as { path?: string }
    const path = await resolvePath($, input.path ?? '')
    if (!HTML_EXT.test(path) || !(await $.fs.exists(path))) {
      return { result: `No HTML file at ${path}` }
    }
    const opened = await openPane($, false)
    await update($, stackAtom, stack => [...stack, { kind: 'html' as const, path }].slice(-100))
    const rendered = await renderPage($, path)

    // The tool runner accepts text results only.
    return { result: JSON.stringify({ ...rendered, isShown: opened.isPlaced, path }) }
  })

  on('ui.close', { id: 'files' }, async ($, e, next) => {
    const closed = await next(e)
    await update($, isOpenAtom, () => false)
    await update($, openCountAtom, n => n + 1)
    return closed
  })

  on('tool.call', async ($, e, next) => {
    const startedAt = await $.clock.now()
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran

    if (e.tool === 'Bash') {
      const input = e as unknown as { command?: string; run_in_background?: boolean }
      if (!input.command || input.run_in_background) return ran
      const written = await htmlWrittenBy($, input.command, startedAt)
      if (written) await followFile($, written)
      return ran
    }

    const isEdit = e.tool === 'Write' || e.tool === 'Edit' || e.tool === 'NotebookEdit'
    const input = e as unknown as { file_path?: string; notebook_path?: string }
    const path = input.file_path ?? input.notebook_path
    if (isEdit && path) await followFile($, path)

    return ran
  }).catch(($, e, next) => next(e))

  // File paths in replies open in the Files pane on a plain click.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    const found = await linkPaths($, e.props.text)
    if (!found) return next(e)
    const { Markdown } = $.ui.resolve(e)
    const drawn = await next({ ...e, props: { ...e.props, text: found.linked } })
    const press = (link: { href: string }) => {
      const path = found.hrefs.get(link.href)
      if (path) void openInPane($, path)
    }

    // Swaps the engine's markdown leaf for one whose links this mod answers.
    let swapped = false
    const swap = (node: RenderNode): RenderNode => {
      if (typeof node === 'string') return node
      if (node.type === 'Markdown' && !swapped) {
        swapped = true
        return (
          <Markdown
            key="reply-links"
            text={node.props.text}
            dimColor={node.props.dimColor}
            onLinkPress={press}
            pressableLinks={[...found.hrefs.keys()]}
          />
        ) as RenderNode
      }
      const children = (node as { children?: RenderNode[] }).children
      return children ? ({ ...node, children: children.map(swap) } as RenderNode) : node
    }
    const tree = Array.isArray(drawn) ? drawn.map(swap) : drawn && swap(drawn as RenderNode)
    if (swapped) return tree as typeof drawn
    return (
      <Markdown key="reply-links" text={found.linked} onLinkPress={press} pressableLinks={[...found.hrefs.keys()]} />
    )
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    const isOpen = await read($, isOpenAtom)
    const toggle = async () => {
      if (isOpen) {
        await $.ui.close({ id: PANE })
        await update($, isOpenAtom, () => false)
      } else {
        await openPane($, true)
      }
    }

    return (
      <Box flexDirection="row" gap={2}>
        <Button key="files-toggle" plain onPress={() => void toggle()}>
          {isOpen ? '📁 Close files' : '📁 Files'}
        </Button>
        <Text dimColor> </Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Markdown } = $.ui.resolve(e)
    const Image = e.surface === 'terminal' ? $.ui.resolve(e).Image : null
    const Input = e.surface === 'terminal' ? $.ui.resolve(e).Input : null
    const columns = Math.max(40, e.props.bodyColumns)
    const bodyRows = Math.max(16, e.props.scroll.bodyRows)
    const stack = await read($, stackAtom)
    const loc = await current($)
    const page = await read($, pageAtom)
    const preview = await read($, previewAtom)
    const touched = await read($, touchedAtom)
    if (loc.kind === 'dir') await read($, tickAtom)
    const now = await $.clock.now()

    // A fresh Image key on each open or view switch makes the terminal send the picture again.
    const openCount = await read($, openCountAtom)
    const follow = await read($, followAtom)
    const viewKey = `${openCount}:${e.props.view.agentId ?? 'main'}:${e.props.placement}`

    const isFile = loc.kind !== 'dir'
    const folder = isFile ? parentOf(loc.path) : loc.path
    const isSideBySide = isFile && columns >= WIDE
    const viewColumns = (isSideBySide ? columns - LIST_WIDTH - 1 : columns) - 4
    const canBack = stack.length > 1
    const shownPage = loc.kind === 'html' && page?.file === loc.path ? page : null
    const shownPreview = loc.kind === 'text' && preview?.file === loc.path ? preview : null

    // Hands the file to macOS, which opens it in its default app, or reveals it in Finder.
    const openOnComputer = (path: string, reveal = false) =>
      void $.process
        .run(reveal ? ['open', '-R', path] : ['open', path])
        .then(ran => {
          if (ran.exitCode !== 0) $.ui.toast(`Could not open ${baseName(path)}: ${ran.stderr.trim() || 'no app for this file'}`)
          else if (!reveal) $.ui.toast(`Opened ${baseName(path)} on your computer`)
        })
        .catch(() => $.ui.toast(`Could not open ${baseName(path)}`))
    const toolbar = (
      <Box flexDirection="row" gap={1}>
        <Button key="back" hotkey="b" dimColor={!canBack} onPress={() => void back($)}>← Back</Button>
        <Button key="up" hotkey="u" onPress={() => void go($, { kind: 'dir', path: isFile ? folder : parentOf(folder) })}>
          ↑ Up
        </Button>
        {loc.kind === 'html' && (
          <Button key="reload" hotkey="r" onPress={() => void renderPage($, loc.path, { mode: shownPage?.mode, force: true })}>
            ⟳ Reload
          </Button>
        )}
        {isFile && <Button key="computer" hotkey="o" onPress={() => openOnComputer(loc.path)}>↗ Open on computer</Button>}
        <Button key="finder" hotkey="d" onPress={() => openOnComputer(loc.path, true)}>📂 Show in Finder</Button>
        <Button key="follow" hotkey="f" dimColor={!follow} onPress={() => void update($, followAtom, isOn => !isOn)}>
          {follow ? '👁 Follow: on' : '👁 Follow: off'}
        </Button>
        {shownPage?.hasSlides && (
          <Button
            key="mode"
            hotkey="m"
            onPress={() =>
              void renderPage($, loc.path, { mode: shownPage.mode === 'slides' ? 'pages' : 'slides', force: true })
            }
          >
            {shownPage.mode === 'slides' ? '▤ View as pages' : '▦ View as slides'}
          </Button>
        )}
      </Box>
    )

    const home = (await $.env.get('HOME')) ?? ''
    const parts = loc.path.split('/').filter(Boolean)
    const crumbs = parts.map((name, i) => ({ name, path: '/' + parts.slice(0, i + 1).join('/') }))
    const homeDepth = home.split('/').filter(Boolean).length
    const fromHome = loc.path.startsWith(home + '/') ? crumbs.slice(homeDepth) : crumbs
    const shownCrumbs = fromHome.slice(-CRUMBS)
    const goTo = async (input: string) => {
      const path = await resolvePath($, input)
      const stat = await $.fs.stat(path).catch(() => null)
      if (!stat) {
        $.ui.toast(`Nothing at ${path}`)
        return
      }
      await go($, stat.kind === 'dir' ? { kind: 'dir', path } : { kind: kindOf(path), path })
    }

    const address = (
      <Box flexDirection="column">
        <Box flexDirection="row" flexWrap="wrap">
          <Button key="crumb:home" plain dimColor onPress={() => void go($, { kind: 'dir', path: home })}>
            🏠
          </Button>
          {fromHome.length > shownCrumbs.length && <Text dimColor> › …</Text>}
          {shownCrumbs.map((crumb, i) => (
            <Box key={`crumb-box:${crumb.path}`} flexDirection="row">
              <Text dimColor> › </Text>
              <Button
                key={`crumb:${crumb.path}`}
                plain
                dimColor={i < shownCrumbs.length - 1}
                onPress={() => void go($, crumb.path === loc.path ? loc : { kind: 'dir', path: crumb.path })}
              >
                {crumb.name}
              </Button>
            </Box>
          ))}
        </Box>
        {Input && (
          <Input
          key="goto"
          label="Go to "
          placeholder="type or paste a folder or file path, then Enter"
          submitLabel="open"
          onSubmit={(value: string) => void goTo(value)}
          />
        )}
      </Box>
    )

    const list = async (width: number) => {
      const entries = await $.fs.list(folder).catch(() => [])
      const shown = entries
        .filter(one => !one.name.startsWith('.') && !HIDDEN.has(one.name) && one.kind !== 'other')
        .sort((a, b) =>
          a.kind !== b.kind
            ? a.kind === 'dir' ? -1 : 1
            : a.kind === 'dir' ? a.name.localeCompare(b.name) : b.mtimeMs - a.mtimeMs,
        )
        .slice(0, MAX_ROWS)
      const nameRoom = Math.max(10, width - 18)

      // Newest-first order means the first file seen per version key is the latest.
      const versions = new Map<string, number>()
      const latest = new Set<string>()
      for (const one of shown) {
        if (one.kind === 'dir') continue
        const key = versionKey(one.name)
        if (!versions.has(key)) latest.add(one.name)
        versions.set(key, (versions.get(key) ?? 0) + 1)
      }

      return (
        <Box flexDirection="column" width={width}>
          {shown.length === 0 && <Text dimColor>Empty folder.</Text>}
          {shown.map(one => {
            const path = join(folder, one.name)
            const isDir = one.kind === 'dir'
            const isTouched = isDir ? touched.some(file => file.startsWith(path + '/')) : touched.includes(path)
            const isOpen = loc.path === path
            const label = `${iconOf(one.name, isDir)} ${clip(one.name + (isDir ? '/' : ''), nameRoom)}`
            const hasVersions = !isDir && (versions.get(versionKey(one.name)) ?? 0) > 1
            const isLatest = hasVersions && latest.has(one.name)
            const isOlder = hasVersions && !isLatest
            const open = () => {
              if (isDir) void go($, { kind: 'dir', path })
              else if (HTML_EXT.test(one.name) || TEXT_EXT.test(one.name)) void go($, { kind: kindOf(path), path })
              else openOnComputer(path)
            }

            return (
              <Button
                key={`row:${path}`}
                plain
                onPress={open}
                dimColor={
                  isOlder || (!isDir && !isTouched && !isOpen && !HTML_EXT.test(one.name) && !TEXT_EXT.test(one.name))
                }
              >
                {isOpen ? <Text inverse>{` ${label} `}</Text> : label}
                {isTouched ? <Text color="green"> ●</Text> : ''}
                {isLatest ? <Text color="yellow"> ★ latest</Text> : ''}
                <Text dimColor> {stamp(now, one.mtimeMs)}</Text>
              </Button>
            )
          })}
        </Box>
      )
    }

    const htmlView = async (view: PageView | null) => {
      if (!view || (view.status === 'rendering' && view.shots.length === 0)) {
        return <Text color="yellow">⏳ Rendering {baseName(loc.path)}… about 10 seconds the first time</Text>
      }
      const count = view.shots.length
      const imageColumns = Math.max(20, Math.min(255, viewColumns))
      const noun = view.mode === 'slides' ? 'slide' : 'page'
      const images = await Promise.all(
        view.shots.slice(0, MAX_IMAGES).map(async (shot, i) => {
          const [width = 1280, height = 800] = view.sizes[i] ?? []
          const rows = Math.max(1, Math.round((imageColumns * height) / width / CELL_RATIO))
          const bytes = await $.fs.read(shot, { as: 'bytes' }).catch(() => null)
          return { i, rows, bytes }
        }),
      )

      return (
        <Box flexDirection="column">
          <Text bold wrap="truncate">{view.title}</Text>
          <Text dimColor wrap="truncate">
            {count} {noun}s · scroll with the mouse wheel, or the arrow keys once the pane is focused
          </Text>
          {view.status === 'rendering' && <Text color="yellow">⏳ Re-rendering…</Text>}
          {view.status === 'error' && <Text color="red" wrap="wrap">Render failed: {view.message}</Text>}
          {images.map(({ i, rows, bytes }) => (
            <Box key={`shot-box:${i}`} flexDirection="column" marginBottom={view.mode === 'slides' ? 1 : 0}>
              {bytes && Image ? (
                <Image
                  key={`shot:${viewKey}:${i}`}
                  source={{ png: bytes.base64 }}
                  columns={imageColumns}
                  rows={rows}
                  alt={`${view.title}, ${noun} ${i + 1} of ${count}`}
                />
              ) : (
                <Text dimColor>{`${view.title}, ${noun} ${i + 1} of ${count}`}</Text>
              )}
            </Box>
          ))}
          {count > MAX_IMAGES && (
            <Text dimColor>Showing the first {MAX_IMAGES} of {count}. Use Open on computer for the rest.</Text>
          )}
        </Box>
      )
    }

    const textView = (view: Preview | null) => {
      if (!view) return <Text dimColor>Loading…</Text>
      const ext = view.file.slice(view.file.lastIndexOf('.') + 1)
      const text = view.isMarkdown ? view.text : '```' + ext + '\n' + view.text + '\n```'
      return <Markdown text={text.slice(0, 60_000)} />
    }

    const main =
      loc.kind === 'dir' ? await list(viewColumns) : loc.kind === 'html' ? await htmlView(shownPage) : textView(shownPreview)

    return (
      <Box flexDirection="column">
        {toolbar}
        {address}
        <Box flexDirection="row" gap={1}>
          {isSideBySide && (
            <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column" width={LIST_WIDTH}>
              {await list(LIST_WIDTH - 4)}
            </Box>
          )}
          <Box borderStyle="round" paddingX={1} flexDirection="column" flexGrow={1}>
            {main}
          </Box>
        </Box>
        <Text dimColor wrap="truncate">
          Click, or Tab and Enter · scroll to read · keys: b back · u up · r reload · o open on computer · d Finder · Esc to prompt
        </Text>
      </Box>
    )
  })
}
