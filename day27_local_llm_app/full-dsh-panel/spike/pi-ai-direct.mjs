// Spike: prove @earendil-works/pi-ai (the engine behind @deepseek-ai/dsh-llm-pi-ai)
// streams token chunks from Ollama's OpenAI-compatible API, and survives a cold
// model load (multi-second first-token delay).
// Run: node spike/pi-ai-direct.mjs [model]
const { stream } = await import(
  '/usr/local/lib/node_modules/@deepseek-ai/dsh/node_modules/@earendil-works/pi-ai/dist/api/openai-completions.js'
)

const modelId = process.argv[2] ?? 'qwen2.5-coder:3b'
const model = {
  id: modelId,
  name: modelId,
  provider: 'ollama',
  api: 'openai-completions',
  baseUrl: 'http://127.0.0.1:11434/v1',
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32768,
  maxTokens: 256,
  reasoning: false,
}

const t0 = Date.now()
let firstDeltaAt = null
const deltas = []
let text = ''
const usage = {}

const result = stream(
  model,
  { messages: [{ role: 'user', content: [{ type: 'text', text: 'Считай от 1 до 12 через запятую. Только числа.' }] }] },
  { apiKey: 'ollama-local', maxTokens: 120, temperature: 0, onResponse: () => { console.log('HTTP response headers at', Date.now() - t0, 'ms') } },
)

for await (const event of result) {
  const at = Date.now() - t0
  if (event.type === 'text_start' && firstDeltaAt === null) firstDeltaAt = at
  if (event.type === 'text_delta') {
    if (firstDeltaAt === null) firstDeltaAt = at
    deltas.push([at, event.delta])
    text += event.delta
  }
  if (event.type === 'usage') Object.assign(usage, event)
  if (event.type === 'done' || event.type === 'error') {
    console.log('terminal event:', JSON.stringify(event).slice(0, 400))
  }
}
console.log('first chunk at', firstDeltaAt, 'ms; deltas:', deltas.length, 'total', Date.now() - t0, 'ms')
console.log('text:', JSON.stringify(text).slice(0, 300))
console.log('usage:', JSON.stringify(usage))
