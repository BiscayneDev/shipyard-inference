import { utcDay } from '../gateway/project-caps.js'

type ProjectSettings = { name: string|null; dailyCapUsd: number|null; spentUsd: number }
type Row = { project_id:string; name:string|null; daily_cap_usd:number|string|null; spent_usd:number|string }

function settings(row:Row): ProjectSettings {
  const spentUsd=Number(row.spent_usd)
  const dailyCapUsd=row.daily_cap_usd===null ? null : Number(row.daily_cap_usd)
  if (row.spent_usd==null || !Number.isFinite(spentUsd) || spentUsd<0 ||
      (dailyCapUsd!==null && (!Number.isFinite(dailyCapUsd) || dailyCapUsd<0))) throw Error('Invalid project budget')
  return {name:row.name, dailyCapUsd, spentUsd}
}

export function ownerProjects(env:NodeJS.ProcessEnv=process.env, send:typeof fetch=fetch){
  const url=env.SUPABASE_URL?.replace(/\/$/,'')
  const key=env.SUPABASE_SERVICE_KEY??''
  if(!url||!key)return undefined
  async function rpc(name:string, body:object){
    const r=await send(url+'/rest/v1/rpc/'+name,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{apikey:key, authorization:'Bearer '+key, 'content-type':'application/json'},
      body:JSON.stringify(body)
    })
    if(!r.ok)throw Error('Project settings unavailable')
    return r
  }
  return {
    async lookup(projectId:string,day:string){
      const rows=await (await rpc('inference_project_limits',{p_project:projectId,p_day:day})).json() as Row[]
      if(rows.length!==1 || rows[0]?.project_id!==projectId)throw Error('Project budget unavailable')
      return settings(rows[0])
    },
    async list(){
      const limits=new Map<string,ProjectSettings>()
      const p_day=utcDay(Date.now())
      for(;;){
        const rows=await (await rpc('inference_project_limits',{p_day,p_offset:limits.size})).json() as Row[]
        for(const row of rows)limits.set(row.project_id,settings(row))
        if(rows.length<250)return limits
      }
    },
    async update(projectId:string, input:unknown, actor:string){
      if(!input||typeof input!=='object'||Array.isArray(input)||!Object.keys(input).length||
        Object.keys(input).some(k=>k!=='name'&&k!=='dailyCapUsd')) throw new RangeError('Provide a project name or daily budget.')
      const patch:{name?:string|null;dailyCapUsd?:number|null}={}
      if('name' in input){
        const name=typeof input.name==='string'?input.name.trim():input.name
        if(name!==null&&(typeof name!=='string'||!name||name.length>64||/[\x00-\x1f\x7f]/.test(name))) throw new RangeError('Use a project name of 1–64 characters.')
        patch.name=name
      }
      if('dailyCapUsd' in input){
        const cap=input.dailyCapUsd
        if(cap!==null&&(typeof cap!=='number'||!Number.isFinite(cap)||cap<0||cap>1e6||Number(cap.toFixed(6))!==cap))
          throw new RangeError('Enter a daily USD budget from 0 to 1,000,000 with up to six decimal places.')
        patch.dailyCapUsd=cap
      }
      await rpc('inference_project_update',{p_project:projectId,p_patch:patch,p_actor:actor})
    }
  }
}
