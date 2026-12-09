// A new chat before it is sent: a draft under a key saying where it goes and what it is, so its card can
// be placed under its folder and the chat view opened on it again.
export const newKey = (dir: string, doc: boolean, id = Date.now().toString(36)) => `new:${id}:${doc ? 1 : 0}@${dir}`
export const parseNewKey = (k: string) => {
  const m = /^new:([^:@]+):([01])@(.*)$/.exec(k)
  return m ? { id: m[1], doc: m[2] === '1', dir: m[3] } : null
}
