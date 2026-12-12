// Which `$` are math. Pure, so it can be tested without the browser.

/** Escape every `$` that does not open or close plausible math. Code (fenced and inline) is left alone. */
export function guardDollars(md: string): string {
  return md.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]+`)/g).map((p, i) => (i % 2 ? p : guardText(p))).join('')
}

function guardText(s: string): string {
  // \( … \) and \[ … \] (as Codex and GPT models write math): the same as $ … $ and $$ … $$
  s = s.replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
    .replace(/\\\(([^\n]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`)
  // a line that is just `$$…$$` is display math (as in Obsidian), not inline: give it lines of its own
  s = s.replace(/^[ \t]*\$\$([^\n]+?)\$\$[ \t]*$/gm, '\n$$$$\n$1\n$$$$\n')
  let out = ''
  for (let i = 0; i < s.length; ) {
    const c = s[i]
    if (c === '\\') { out += s.slice(i, i + 2); i += 2; continue }
    if (c !== '$') { out += c; i++; continue }
    if (s[i + 1] === '$') {                                // display math, through the closing $$
      const j = s.indexOf('$$', i + 2)
      if (j > i + 2) { out += s.slice(i, j + 2); i = j + 2 } else { out += '\\$\\$'; i += 2 }
      continue
    }
    const j = closing(s, i)
    if (j > 0) { out += s.slice(i, j + 1); i = j + 1 } else { out += '\\$'; i++ }
  }
  return out
}

/** Inline math opens before a non-space and not after a word character; closes after a non-space and
 *  not before a word character, digit or `$`; stays on one line. */
function closing(s: string, i: number): number {
  if (/\w/.test(s[i - 1] ?? '') || !/\S/.test(s[i + 1] ?? ' ')) return -1
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j]
    if (c === '\n') return -1
    if (c === '\\') { j++; continue }
    if (c === '$') return /\s/.test(s[j - 1]) || /[\w$]/.test(s[j + 1] ?? '') ? -1 : j
  }
  return -1
}
