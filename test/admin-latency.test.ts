import {test} from 'node:test'
import assert from 'node:assert/strict'
import { clients } from '../src/site-auth/clients.ts'

const now=Date.UTC(2026,11,1)
const request={
  kind:'request' as const,at:now,source:'private-source',model:'model',provider:'provider',
  inputTokens:10,outputTokens:4,userId:'private-user',latencyMs:10_000,
}

test('latency stats regroup across UTC days and count slow completions at ten seconds',()=>{
  const {activity}=clients([],[],[
    request,{...request,latencyMs:9_999},{...request,at:now-1,latencyMs:0},
    {...request,at:now+1},{kind:'error',at:now,source:'private-source',error:'private-error'},
  ],now)
  assert.equal(activity.length,2)
  const today=activity.find(row=>row.day==='2026-12-01')!
  assert.equal(today.latencySamples,2)
  assert.equal(today.latencyTotalMs,19_999)
  assert.equal(today.slowRequests,1)
  assert.equal(activity.reduce((n,row)=>n+row.latencySamples,0),3)
  assert.doesNotMatch(JSON.stringify(activity),/private-|"latencyMs"/)
})

test('missing and invalid latencies leave usage intact without claiming a measurement',()=>{
  const {activity:[row]}=clients([],[],[NaN,-1,Infinity].map(latencyMs=>({...request,latencyMs})),now)
  assert.equal(row.requests,3)
  assert.equal(row.tokens,42)
  assert.equal(row.latencySamples,0)
  assert.equal(row.latencyTotalMs,0)
  assert.equal(row.slowRequests,0)
})
