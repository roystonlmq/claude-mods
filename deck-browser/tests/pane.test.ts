import { expect, test } from 'claude-code/testing'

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
    view: { bodyRows: 40, top: 0, rows: 40 },
  },
} as const

test('the tree lists the working folder and the up button climbs one level', async $ => {
  const cwd = await $.session.cwd()
  const ui = await $.ui.mount(PANE as never)

  const header = await ui.find({ type: 'Text', text: cwd })
  expect(header).toBeDefined()
  const rows = await ui.findAll({ type: 'Button' })
  expect(rows.length).toBeGreaterThan(1)

  await ui.press({ key: 'u up' } as never)
  const parent = cwd.slice(0, cwd.lastIndexOf('/')) || '/'
  expect(await ui.find({ type: 'Text', text: parent })).toBeDefined()
})
