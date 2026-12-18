import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCheaperInferenceProvider } from '../src/providers/cheaper-inference.js'

const prompt = {
  system: 'Answer briefly.',
  messages: [{ role: 'user' as const, content: 'Hello' }],
  tools: [],
}

function captureRequest(requests: Request[]): typeof fetch {
  return async (input, init) => {
    requests.push(new Request(input, init))
    return Response.json({
      choices: [{ message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
    })
  }
}

test('Cheaper Inference uses the dedicated key and bare model ID', async () => {
  const requests: Request[] = []
  const provider = createCheaperInferenceProvider({
    apiKey: ' test-key\n',
    fetch: captureRequest(requests),
  })
  const reply = await provider.chat(prompt)
  assert.equal(reply.content, 'Hi')
  assert.equal(requests.length, 1)
  const [request] = requests
  assert.equal(request.method, 'POST')
  assert.equal(request.url, 'https://api.cheaperinference.com/v1/chat/completions')
  assert.equal(request.headers.get('authorization'), 'Bearer test-key')
  assert.equal(JSON.parse(await request.text()).model, 'gpt-5.4-mini')
})

test('Cheaper Inference accepts an environment key and preserves overrides', async (t) => {
  const original = process.env.CHEAPER_INFERENCE_API_KEY
  t.after(() => {
    if (original === undefined) delete process.env.CHEAPER_INFERENCE_API_KEY
    else process.env.CHEAPER_INFERENCE_API_KEY = original
  })

  delete process.env.CHEAPER_INFERENCE_API_KEY
  assert.throws(() => createCheaperInferenceProvider(), /CHEAPER_INFERENCE_API_KEY/)
  process.env.CHEAPER_INFERENCE_API_KEY = 'env-key'
  assert.throws(() => createCheaperInferenceProvider({ apiKey: '  ' }), /CHEAPER_INFERENCE_API_KEY/)

  const requests: Request[] = []
  const provider = createCheaperInferenceProvider({
    baseURL: 'https://proxy.example/v1',
    defaultModel: 'gpt-5.4',
    defaultMaxTokens: 100,
    fetch: captureRequest(requests),
  })
  await provider.chat(prompt)
  await provider.chat({ ...prompt, model: 'gemini-4-neon' })
  assert.equal(requests[0].url, 'https://proxy.example/v1/chat/completions')
  assert.equal(requests[0].headers.get('authorization'), 'Bearer env-key')
  const body = JSON.parse(await requests[0].text())
  assert.equal(body.model, 'gpt-5.4')
  assert.equal(body.max_tokens, 100)
  assert.equal(JSON.parse(await requests[1].text()).model, 'gemini-4-neon')
})
