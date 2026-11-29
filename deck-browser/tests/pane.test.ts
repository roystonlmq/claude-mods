import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'deck-browser',
  surface: 'terminal',
  component: 'Pane',
  requestId: 'files',
  props: {
    title: 'Files',
    isFocused: true,
    bodyColumns: 90,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const CWD = '/work/project'

const FOLDERS: Record<string, { name: string; kind: 'file' | 'dir' }[]> = {
  [CWD]: [
    { name: 'report.html', kind: 'file' },
    { name: 'notes', kind: 'dir' },
  ],
  '/work': [{ name: 'project', kind: 'dir' }],
  '/': [{ name: 'work', kind: 'dir' }],
}

test('the tree lists the working folder and the up button climbs one level', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  on('session.cwd', async () => ({ value: CWD }))
  on('command.list', async () => ({ value: [] }))
  on('fs.stat', async (_$, e) => {
    if (e.path in FOLDERS) return { value: { kind: 'dir', size: 0, mtimeMs: 0 } }
    return { value: { kind: 'file', size: 1, mtimeMs: 0 } }
  })
  on('fs.list', async (_$, e) => ({
    value: (FOLDERS[e.path] ?? []).map(entry => ({ ...entry, size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.exists', async () => ({ value: false }))
  on('env.get', async () => ({ value: '/home' }))

  const ui = await $.ui.mount(PANE as never)

  expect(await ui.find({ type: 'Button', key: `crumb:${CWD}` })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: `row:${CWD}/report.html` })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: `row:${CWD}/notes` })).toBeDefined()

  await ui.press({ key: 'up' })
  expect(await ui.find({ type: 'Button', key: 'crumb:/work' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'row:/work/project' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: `row:${CWD}/report.html` })).toBeUndefined()
})
