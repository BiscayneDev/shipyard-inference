import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EVAL_TASKS } from '../eval/tasks.js'
import { runEvalSuite } from '../eval/run.mts'

const ROOT = resolve(import.meta.dirname, '..')

describe('Item 8: 36-task eval harness + published claim verification', () => {
  it('defines 36 deterministic tasks (12 coding, 12 tool-use, 12 reasoning)', () => {
    assert.equal(EVAL_TASKS.length, 36)
    assert.equal(EVAL_TASKS.filter((t) => t.category === 'coding').length, 12)
    assert.equal(EVAL_TASKS.filter((t) => t.category === 'tool-use').length, 12)
    assert.equal(EVAL_TASKS.filter((t) => t.category === 'reasoning').length, 12)
  })

  it('executes both model: auto and pinned claude-sonnet-4-5 suites cleanly end-to-end', async () => {
    const autoRun = await runEvalSuite({
      mode: 'offline',
      requestedModel: 'auto',
      label: 'auto-test',
    })
    const refRun = await runEvalSuite({
      mode: 'offline',
      requestedModel: 'claude-sonnet-4-5',
      label: 'ref-test',
    })
    assert.equal(autoRun.n, 36)
    assert.equal(autoRun.passed, 36)
    assert.equal(refRun.n, 36)
    assert.equal(refRun.passed, 36)
    assert.ok(autoRun.totalCostUsd < refRun.totalCostUsd)
  })

  it('committed eval report records real live run date, sample size n=36, pass rates, latency, and cost', () => {
    const report = readFileSync(resolve(ROOT, 'docs/2026-11-28-eval-results.md'), 'utf8')
    assert.match(report, /mode: `live`, n = 36/)
    assert.match(report, /`model: "auto"` \| 36 \| \*\*35\/36 \(97\.2%\)\*\*/)
    assert.match(report, /Pinned `claude-sonnet-4-5` \| 36 \| \*\*36\/36 \(100\.0%\)\*\*/)
  })
})
