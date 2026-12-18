// The chat's shell is the user's: their rc files (aliases), their prompt with the folder in it (§2.4).
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'pt-shell-')))
mkdirSync(join(home, 'sub'))
writeFileSync(join(home, '.zshrc'), "alias hello='echo hi from alias'\nPROMPT='%F{green}%1~%f %# '\nprecmd() { LAST=$? }\n")
writeFileSync(join(home, '.bash_profile'), "alias hello='echo hi from alias'\nPS1='\\W \\$ '\n")
process.env.HOME = home; process.env.ZDOTDIR = home

for (const sh of ['/bin/zsh', '/bin/bash']) test(`${sh}: rc files, aliases and the prompt, which follows cd`, async () => {
  process.env.SHELL = sh
  const { runIn, promptAt } = await import('../src/shell.ts')
  const key = `t-${sh}`
  assert.match(await promptAt(key, home) ?? '', sh.endsWith('zsh') ? /^\x1b\[32m~\x1b\[39m % $/ : /^~ \$ $/)
  const a = await runIn(key, 'hello', home)
  assert.equal(a.out.trim(), 'hi from alias')
  const b = await runIn(key, 'cd sub && false', home)
  assert.equal(b.code, 1); assert.equal(b.pwd, join(home, 'sub'))
  assert.ok(b.before?.includes('~'))
  assert.match(b.prompt!.replace(/\x1b\[[0-9;]*m/g, ''), /^sub /)
  if (sh.endsWith('zsh')) assert.match(b.prompt!, /\x1b\[32m/)             // (its colours kept)
  const c = await runIn(key, 'echo $LAST; printf "x\\ny"', join(home, 'sub'))
  assert.equal(c.out, sh.endsWith('zsh') ? '1\nx\ny' : '\nx\ny')            // (precmd saw the last exit code)
})

after(async () => (await import('../src/shell.ts')).closeAll())
