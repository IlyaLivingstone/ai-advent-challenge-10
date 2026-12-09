// Spike injection: minimal OpenAI-compatible SSE server to reproduce failure modes
// that the real Ollama will not produce on demand.
//   MODE=midstream   -> 3 deltas, then destroy the socket mid-answer
//   MODE=hang        -> headers + one delta, then never finish (tests timeouts/cancel)
//   MODE=404         -> model not found
import http from 'node:http'
const mode = process.env.MODE ?? 'midstream'
const port = Number(process.env.PORT ?? 11500)
const server = http.createServer((req, res) => {
  if (req.url?.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model', object: 'model' }] }))
    return
  }
  if (mode === '404') {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'model "fake-model" not found', type: 'not_found' } }))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const chunk = (text) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake-model', choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\n`
  res.write(chunk('Первая часть. '))
  res.write(chunk('Вторая часть. '))
  if (mode === 'midstream') {
    setTimeout(() => { res.write(chunk('Третья ча')); setTimeout(() => res.destroy(), 150) }, 150)
    return
  }
  if (mode === 'hang') {
    res.write(chunk('Начало ответа, дальше тишина.'))
    return
  }
  res.write(chunk('Конец.'))
  res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'fake-model', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
  res.end('data: [DONE]\n\n')
})
server.listen(port, '127.0.0.1', () => console.log(`fake-openai ${mode} on ${port}`))
