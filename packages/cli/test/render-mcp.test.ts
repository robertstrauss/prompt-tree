import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

test('pt-render: initialize, list the tools, draw (answer "shown"), run code', async () => {
  const pt = join(import.meta.dirname, '../src/pt.ts')
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', pt, 'render-mcp'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const got: any[] = []
  let buf = ''
  child.stdout.setEncoding('utf8').on('data', (d: string) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1) } })
  const ask = (id: number, method: string, params?: unknown) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  ask(2, 'tools/list')
  ask(3, 'tools/call', { name: 'show_chart', arguments: { vega_lite_spec: { mark: 'bar' } } })
  ask(4, 'tools/call', { name: 'run_and_show', arguments: { runtime: 'js', code: 'console.log(6 * 7)' } })
  ask(5, 'tools/call', { name: 'nope', arguments: {} })
  for (let t = 0; got.length < 5 && t < 100; t++) await new Promise(r => setTimeout(r, 50))
  child.stdin.end()
  const by = (id: number) => got.find(m => m.id === id)
  assert.equal(by(1).result.serverInfo.name, 'pt-render')
  assert.deepEqual(by(2).result.tools.map((x: any) => x.name), ['show_chart', 'show_widget', 'show_table', 'show_math', 'show_diagram', 'run_and_show'])
  assert.match(by(3).result.content[0].text, /Shown/)
  assert.equal(by(4).result.content[0].text.trim(), '42')
  assert.ok(by(5).error)
})
