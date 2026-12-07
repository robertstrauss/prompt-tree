// Small, hand-made sources with the shapes that matter: split assistant messages, pass-through
// lines in the uuid chain, an edit branch, compaction, tool calls, a half-written last line.

const base = { sessionId: 'sess-1', cwd: '/tmp/proj', gitBranch: 'main', version: '2.1.0', userType: 'external', isSidechain: false }
let t = Date.parse('2026-12-01T10:00:00Z')
const ts = () => new Date((t += 1000)).toISOString()

export function claudeCodeLines(): string[] {
  const L = (o: object) => JSON.stringify({ ...base, ...o })
  return [
    L({ type: 'queue-operation', operation: 'enqueue', timestamp: ts() }),                       // no uuid
    L({ type: 'user', uuid: 'u1', parentUuid: null, timestamp: ts(), message: { role: 'user', content: 'Plot sin(x) please' } }),
    L({ type: 'attachment', uuid: 'a1', parentUuid: 'u1', timestamp: ts(), attachment: { type: 'reminder' } }),  // pass-through
    L({ type: 'assistant', uuid: 'm1', parentUuid: 'a1', timestamp: ts(), message: { id: 'msg_1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'use numpy', signature: 'sig' }] } }),
    L({ type: 'assistant', uuid: 'm2', parentUuid: 'm1', timestamp: ts(), message: { id: 'msg_1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Running it.' }] } }),
    L({ type: 'assistant', uuid: 'm3', parentUuid: 'm2', timestamp: ts(), message: { id: 'msg_1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'python plot.py' } }] } }),
    L({ type: 'user', uuid: 'r1', parentUuid: 'm3', timestamp: ts(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: 'saved plot.png' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] }] } }),
    L({ type: 'system', subtype: 'turn_duration', uuid: 's1', parentUuid: 'r1', timestamp: ts(), content: '' }),               // pass-through
    L({ type: 'assistant', uuid: 'm4', parentUuid: 's1', timestamp: ts(), message: { id: 'msg_2', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done: plot.png' }] } }),
    // edit branch: two different follow-ups to m4
    L({ type: 'user', uuid: 'u2', parentUuid: 'm4', timestamp: ts(), message: { role: 'user', content: 'Now cos(x)' } }),
    L({ type: 'assistant', uuid: 'm5', parentUuid: 'u2', timestamp: ts(), message: { id: 'msg_3', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'cos done' }] } }),
    L({ type: 'user', uuid: 'u3', parentUuid: 'm4', timestamp: ts(), message: { role: 'user', content: 'Now tan(x) instead' } }),
    L({ type: 'assistant', uuid: 'm6', parentUuid: 'u3', timestamp: ts(), message: { id: 'msg_4', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'tan done' }] } }),
    // compaction on the tan branch
    L({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'm6', timestamp: ts(), content: 'Conversation compacted', compactMetadata: { trigger: 'manual' } }),
    L({ type: 'user', uuid: 'cs1', parentUuid: 'c1', timestamp: ts(), isCompactSummary: true, message: { role: 'user', content: 'Summary: plotted sin and tan.' } }),
    L({ type: 'user', uuid: 'u4', parentUuid: 'cs1', timestamp: ts(), message: { role: 'user', content: 'And sec(x)?' } }),
    L({ type: 'ai-title', aiTitle: 'Plot trig functions' }),
  ]
}

export function chatgptConversations(): any[] {
  const msg = (id: string, role: string, parts: any[], ct: number | null, extra: object = {}) =>
    ({ id, author: { role, name: null, metadata: {} }, create_time: ct, update_time: null, content: { content_type: 'text', parts }, status: 'finished_successfully', end_turn: true, weight: 1, metadata: { model_slug: role === 'assistant' ? 'gpt-5' : undefined }, recipient: 'all', ...extra })
  return [{
    title: 'Primes', create_time: 1764000000.5, update_time: 1764000100, conversation_id: 'conv-1', id: 'conv-1', current_node: 'a2',
    mapping: {
      root: { id: 'root', message: null, parent: null, children: ['sys'] },
      sys: { id: 'sys', message: msg('sys', 'system', [''], null, { metadata: { is_visually_hidden_from_conversation: true } }), parent: 'root', children: ['q1', 'q1b'] },
      q1: { id: 'q1', message: msg('q1', 'user', ['Is 91 prime?'], 1764000001), parent: 'sys', children: ['a1'] },
      a1: { id: 'a1', message: msg('a1', 'assistant', ['No: 91 = 7 × 13.'], 1764000002), parent: 'q1', children: [] },
      // edited question
      q1b: { id: 'q1b', message: msg('q1b', 'user', ['Is 97 prime? Check with code.'], 1764000010), parent: 'sys', children: ['c1'] },
      c1: { id: 'c1', message: { ...msg('c1', 'assistant', [], 1764000011), content: { content_type: 'code', language: 'unknown', text: 'sympy.isprime(97)' }, recipient: 'python' }, parent: 'q1b', children: ['o1'] },
      o1: { id: 'o1', message: { ...msg('o1', 'tool', [], null), author: { role: 'tool', name: 'python', metadata: {} }, content: { content_type: 'execution_output', text: 'True' } }, parent: 'c1', children: ['a2'] },
      a2: { id: 'a2', message: msg('a2', 'assistant', ['Yes, 97 is prime.'], 1764000013), parent: 'o1', children: [] },
    },
    moderation_results: [], is_archived: false,
  }]
}
