import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

const CWD = '/work'
const PAGE = `${CWD}/docs/results-2026-10-10.html`
const SCRATCH = '/tmp/x.json'
const EXISTING = new Set([PAGE, SCRATCH])

type Harness = Parameters<TestBody>
type Surface = 'terminal' | 'desktop'

type Drawing = (text: string) => unknown

const engineMarkdown: Drawing = text => ({ type: 'Box', props: {}, children: [{ type: 'Markdown', props: { text } }] })

const otherModsRow: Drawing = text => ({
  type: 'Box',
  props: { flexDirection: 'column' },
  children: [
    { type: 'Text', props: { color: 'magenta' }, children: [text] },
    { type: 'Box', props: { key: 'ask-card', borderStyle: 'round' }, children: [{ type: 'Text', props: {}, children: ['card'] }] },
    { type: 'Box', props: { key: 'reply' }, children: [{ type: 'Text', props: {}, children: ['Reply'] }] },
  ],
})

async function mountReply(
  [$, on]: Harness,
  surface: Surface,
  text: string,
  opened: string[] = [],
  beneath: Drawing = engineMarkdown,
) {
  mock.env(on, { HOME: '/home' })
  on('session.cwd', async () => ({ value: CWD }))
  on('fs.exists', async (_$, e) => ({ value: EXISTING.has(e.path) }))
  on('fs.stat', async (_$, e) => ({ value: { kind: EXISTING.has(e.path) ? 'file' : 'dir', size: 1, mtimeMs: 1, isLink: false } }))
  on('ui.open', async (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('process.run', async () => ({ value: { exitCode: 1, stdout: '', stderr: 'no renderer in tests', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('ui.render', { component: 'AssistantMessage' }, async (_$, e) => beneath(e.props.text) as never)

  return $.ui.mount({
    plugin: 'deck-browser',
    surface,
    component: 'AssistantMessage',
    props: { text, isFirstOfReply: true },
  } as never)
}

async function drawnText(ui: Awaited<ReturnType<typeof mountReply>>) {
  const linked = await ui.find({ key: 'reply-links' } as never).catch(() => null)
  return JSON.stringify(linked ?? (await ui.find({ type: 'Markdown' } as never)))
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a file path in a reply opens in the Files pane on a click (${surface})`, async (...harness) => {
    const opened: string[] = []
    const ui = await mountReply(
      harness,
      surface,
      'Results page: docs/results-2026-10-10.html and `notes/missing.md`.',
      opened,
    )

    const link = await ui.find({ key: 'reply-links' } as never)
    expect(JSON.stringify(link)).toContain('[docs/results-2026-10-10.html](file:///work/docs/results-2026-10-10.html)')
    expect(JSON.stringify(link)).not.toContain('missing.md](')

    await ui.press({ key: 'reply-links', link: { href: `file://${PAGE}` } })
    expect(opened).toEqual(['files'])
  })

  test(`a backticked single path still links (${surface})`, async (...harness) => {
    const ui = await mountReply(harness, surface, 'Wrote `/tmp/x.json` for you.')
    expect(await drawnText(ui)).toContain('[/tmp/x.json](file:///tmp/x.json)')
  })

  test(`a path inside a fenced command stays plain (${surface})`, async (...harness) => {
    const text = 'Clean up with:\n\n```bash\nrm -rf /tmp/x.json\n```\n\nand ~~~ fences too:\n~~~\ncat /tmp/x.json\n~~~\n'
    const drawn = await drawnText(await mountReply(harness, surface, text))
    expect(drawn).not.toContain('file:///tmp/x.json')
    expect(drawn).toContain('rm -rf /tmp/x.json')
  })

  test(`a path inside an inline command stays plain (${surface})`, async (...harness) => {
    const text = 'Run `rm -rf /tmp/x.json`, or `$EDITOR /tmp/x.json`, or `cat /tmp/x.json`.'
    const drawn = await drawnText(await mountReply(harness, surface, text))
    expect(drawn).not.toContain('file:///tmp/x.json')
    expect(drawn).toContain('`rm -rf /tmp/x.json`')
  })

  test(`a path on a "! " or "$ " line stays plain (${surface})`, async (...harness) => {
    const text = 'Type this:\n! rm -rf /tmp/x.json\n$ ls /tmp/x.json\nThe page is docs/results-2026-10-10.html.'
    const drawn = await drawnText(await mountReply(harness, surface, text))
    expect(drawn).toContain('! rm -rf /tmp/x.json')
    expect(drawn).toContain('$ ls /tmp/x.json')
    expect(drawn).not.toContain('file:///tmp/x.json')
    expect(drawn).toContain('[docs/results-2026-10-10.html](file:///work/docs/results-2026-10-10.html)')
  })

  test(`a prose path links even when the same path sits in a command (${surface})`, async (...harness) => {
    const text = 'The scratch file is /tmp/x.json.\n\n```\nrm /tmp/x.json\n```'
    const drawn = await drawnText(await mountReply(harness, surface, text))
    expect(drawn).toContain('[/tmp/x.json](file:///tmp/x.json)')
    expect(drawn).toContain('rm /tmp/x.json\\n')
  })

  test(`a reply other mods drew keeps their drawing when it names a file (${surface})`, async (...harness) => {
    const ui = await mountReply(harness, surface, 'The page is docs/results-2026-10-10.html.', [], otherModsRow)
    expect(JSON.stringify(await ui.find({ key: 'ask-card' } as never))).toContain('card')
    expect(JSON.stringify(await ui.find({ key: 'reply' } as never))).toContain('Reply')
    expect(await ui.find({ key: 'reply-links' } as never).catch(() => undefined)).toBeUndefined()
  })
}
