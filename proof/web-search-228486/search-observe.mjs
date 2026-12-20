// Process-local observer. Never record prompts, paths from requests, tokens, or provider data.
import { isMainThread } from 'node:worker_threads';
import { appendFileSync } from 'node:fs';
import { channel } from 'node:diagnostics_channel';
import path from 'node:path';
import { registerHooks } from 'node:module';
const p=new URL(import.meta.url).searchParams;
const out=p.get('out'),variant=p.get('variant');
if (isMainThread&&out) {
  const write=o=>appendFileSync(path.join(out,'activity.jsonl'),JSON.stringify({ts:Date.now(),pid:process.pid,...o})+'\n');
  write({node:process.version,variant});
  channel('openclaw.worker.task').subscribe(x=>{const job=String(x.worker??x.task??'unknown');if(/plugin|unknown/i.test(job))write({job:job.slice(0,100),runMs:x.runMs,outcome:x.outcome})});
  let last=performance.now();
  setInterval(()=>{let now=performance.now();if(now-last>150)write({gap:Math.round(now-last)});last=now},25).unref();
}

// Same-build control for the search execution call only. Keep the existing guard and all other callers.
if(isMainThread && variant==='sync-control') {
  const {createHash}=await import('node:crypto');
  const hash=s=>createHash('sha256').update(s).digest('hex');
  registerHooks({load(url,ctx,next){
    const r=next(url,ctx);
    if(!url.endsWith('/runtime-f1iqYraS.mjs'))return r;
    const source=Buffer.from(r.source).toString('utf8');
    const before=hash(source);
    if(before!=='f0d2c44a57359d15ab64b2ae4c5ae775c98f142e92c996f02cfc78ab01ea13cc')throw Error('Search module hash mismatch');
    const from='const i=await resolvePluginWebSearchProvidersAsync(webSearchProviderOptions({...t,providerId:e?.providerId}));';
    const to='const i=resolvePluginWebSearchProviders(webSearchProviderOptions({...t,providerId:e?.providerId}));';
    if(source.split(from).length!==2)throw Error('Expected one provider lookup');
    const s=source.replace(from,to);
    appendFileSync(path.join(out,'activity.jsonl'),JSON.stringify({ts:Date.now(),key:'runtime-f1iqYraS.mjs',before,after:hash(s)})+'\n');
    return {...r,source:s};
  }});
}
