import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const CWD = '/work'

// A folder in memory standing in for the disk, the shell and the pane.
function world(on: On, clock: { now: () => number }) {
  const files = new Map<string, number>()
  on('session.cwd', async () => ({ value: CWD }))
  on('fs.stat', async (_$, e) => {
    const mtimeMs = files.get(e.path)
    if (mtimeMs !== undefined) return { value: { kind: 'file', size: 1, mtimeMs } }
    if ([...files.keys()].some(path => path.startsWith(e.path + '/'))) return { value: { kind: 'dir', size: 0, mtimeMs: 0 } }
    throw new Error(`no file at ${e.path}`)
  })
  on('fs.list', async (_$, e) => ({
    value: [...files]
      .filter(([path]) => path.slice(0, path.lastIndexOf('/')) === e.path)
      .map(([path, mtimeMs]) => ({ name: path.slice(path.lastIndexOf('/') + 1), kind: 'file', size: 1, mtimeMs, isLink: false })),
  }))
  on('fs.exists', async (_$, e) => ({ value: files.has(e.path) }))
  const opened: string[] = []
  on('ui.open', async (_$, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('process.run', async () => ({ value: { exitCode: 1, stdout: '', stderr: 'no renderer in tests' } }))
  return { files, opened }
}

test('follow mode opens an HTML file that a Bash command writes', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/home' })
  const { files, opened } = world(on, clock)
  files.set(`${CWD}/build/old.html`, 1)
  const page = `${CWD}/build/results.html`

  // Stands in for the shell: the build script writes the page.
  on('tool.call', { tool: 'Bash' }, async () => {
    files.set(page, clock.now())
    return { result: { stdout: '', stderr: '' } }
  })

  await $.tool.call({ tool: 'Bash', command: 'python3 build/build_results.py' })
  await clock.settle()
  expect(opened).toEqual(['files'])
})

test('a Bash command that writes no HTML leaves the pane alone', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/home' })
  const { files, opened } = world(on, clock)
  files.set(`${CWD}/build/old.html`, 1)
  on('tool.call', { tool: 'Bash' }, async () => ({ result: { stdout: '', stderr: '' } }))

  await $.tool.call({ tool: 'Bash', command: 'ls build' })
  await clock.settle()
  expect(opened).toEqual([])
})
