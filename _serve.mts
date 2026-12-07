import { serve } from '@hono/node-server'
const mod: any = await import('./app.ts')
serve({ fetch: mod.default.fetch, port: 4599 })
console.log('up')
