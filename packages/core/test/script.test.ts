import { test } from 'node:test'
import assert from 'node:assert/strict'
import { units } from '../src/adapters/script.ts'

const keys = (t: string, f: string) => units(t, f).map(u => `${u.kind}:${u.name}|${u.text.split('\n')[0]}`)

test('python: functions and classes with their decorators and comments; the code between them', () => {
  const py = `import os\nX = 1\n\n# helper\n@cache\ndef f(a):\n    """Doc."""\n    s = """\nnot top\n"""\n    return a\n\n\nclass C:\n    def m(self):\n        pass\n\nif __name__ == "__main__":\n    f(1)\n`
  assert.deepEqual(keys(py, 'a.py'), ['code:|import os', 'def:f|# helper', 'def:C|class C:', 'code:|if __name__ == "__main__":'])
  const us = units(py, 'a.py')
  assert.equal(us.map(u => u.text).join('\n'), py.replace(/\n$/, ''))      // every line, once, in order
})

test('brace languages: a block is where its braces close; comments above go with it', () => {
  const c = `#include <stdio.h>\n\n/* adds */\nstatic int add(int a,\n               int b) {\n  if (a) { return a + b; }\n  return b; // "}"\n}\n\nint x = 3;\n\nint main() {\n  return add(1, 2);\n}\n`
  assert.deepEqual(keys(c, 'm.cpp'), ['code:|#include <stdio.h>', 'def:add|/* adds */', 'code:|int x = 3;', 'def:main|int main() {'])
  const rs = `use std::io;\n\nfn longest<'a>(x: &'a str) -> &'a str {\n    x\n}\n\nimpl Foo {\n    fn f(&self) {}\n}\n`
  assert.deepEqual(keys(rs, 'l.rs'), ['code:|use std::io;', 'def:longest|fn longest<\'a>(x: &\'a str) -> &\'a str {', 'def:Foo|impl Foo {'])
})

test('julia: a definition ends at its end', () => {
  const jl = `using LinearAlgebra\n\nfunction f(x)\n    for i in 1:3\n        x += i\n    end\n    x\nend\n\nstruct P\n    a::Int\nend\n\nprintln(f(1))\n`
  assert.deepEqual(keys(jl, 'a.jl'), ['code:|using LinearAlgebra', 'def:f|function f(x)', 'def:P|struct P', 'code:|println(f(1))'])
})

test('other text: one node', () => {
  assert.equal(units('a = 1\nb = 2\n', 'c.toml').length, 1)
})
