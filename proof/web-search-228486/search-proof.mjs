// Run in a prepared OpenClaw helper checkout (2dce362c929017c06959d0a25829b83fefd8330b).
// node --import ./scripts/tsx.mjs <repro>/search-proof.mjs . <installed-openclaw-root> <fresh-output> legacy <stock|sync-control> <zod-root>
// Use the same Windows CI package and Zod dependency in both variants. Each call starts
// a new loopback Gateway and targets a local provider, with no external search request.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const [repoArg,hostArg,outputArg,mode,variant,zodArg]=process.argv.slice(2);
assert.ok(repoArg && hostArg && outputArg && zodArg && mode==='legacy' && ['stock','sync-control'].includes(variant),
  'Expected checkout, installed package, fresh output, legacy, stock or sync-control, and Zod directory');
const repo=path.resolve(repoArg), host=path.resolve(hostArg), output=path.resolve(outputArg);
const build=JSON.parse(await fs.readFile(path.join(host,'dist','build-info.json'),'utf8'));
assert.equal(build.commit,'e8682dc8c25861692fb5869e2ac2334e0f0f3069');
const chunk=await fs.readFile(path.join(host,'dist','runtime-f1iqYraS.mjs'));
assert.equal(createHash('sha256').update(chunk).digest('hex'),'f0d2c44a57359d15ab64b2ae4c5ae775c98f142e92c996f02cfc78ab01ea13cc');
const realDep=path.resolve(zodArg);
const {name:depName,version:depVersion}=JSON.parse(await fs.readFile(path.join(realDep,'package.json'),'utf8'));
assert.equal(depName,'zod');
assert.equal(depVersion,'4.6.7');
await fs.mkdir(output);
// Sanitize the driver before importing project helpers. The instance supplies its own
// temporary Gateway state and loopback credentials.
for (const key of Object.keys(process.env)) {
  if(!/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|LANG|LC_ALL|TZ|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|SYSTEMDRIVE|PUBLIC|PROGRAMDATA|COMPUTERNAME|USERNAME|USERDOMAIN|PSMODULEPATH)$/i.test(key)) delete process.env[key];
}
const home=path.join(output,'driver-home');
await fs.mkdir(home);
Object.assign(process.env,{HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,NO_PROXY:'localhost,127.0.0.1'});
const from = relative => import(pathToFileURL(path.join(repo, relative)).href);
const { createOpenClawTestInstance } = await from('test/helpers/openclaw-test-instance.ts');
const { startRecoveryAvailabilityProbe } = await import('./recovery-availability-probe.ts');
const { seedInstalledPluginIndex } = await from('src/plugins/test-helpers/installed-plugin-index.ts');
const { resolvePluginCapabilityConsent } = await from('src/plugins/capability-consent.ts');
const { resolvePluginArtifactDeclaredSurface } = await from('src/plugins/capability-artifact.ts');
const { computeDeclaredSurfaceHash } = await from('src/plugins/capability-summary.ts');
const { withEnvAsync } = await from('src/test-utils/env.ts');
const { PROTOCOL_VERSION } = await from('packages/gateway-protocol/src/index.ts');
const emptyBundled = path.join(output, 'empty-bundled'), workspace = path.join(output, 'workspace');
await Promise.all([emptyBundled, workspace].map(dir => fs.mkdir(dir, { recursive: true })));

const pluginId='offline-search-probe';
const plugin=path.join(output,pluginId), marker=path.join(output,'registered.jsonl');
await fs.mkdir(plugin,{recursive:true});
await fs.writeFile(path.join(plugin,'openclaw.plugin.json'),JSON.stringify({
  id:pluginId,activation:{onStartup:false},configSchema:{type:'object',additionalProperties:false}
}));
await fs.writeFile(path.join(plugin,'package.json'),JSON.stringify({name:pluginId,version:'1.0.0',openclaw:{extensions:['./index.cjs']},dependencies:{zod:depVersion}}));
await fs.cp(realDep,path.join(plugin,'node_modules','zod'),{recursive:true,errorOnExist:true,force:false});
await fs.writeFile(path.join(plugin,'index.cjs'),`
const fs=require("node:fs");
const mark=(kind)=>fs.appendFileSync(${JSON.stringify(marker)},JSON.stringify({kind,ts:Date.now(),tid:require('node:worker_threads').threadId})+'\\n');
module.exports={ id:${JSON.stringify(pluginId)}, register(api) {
  mark('register');
  api.registerWebSearchProvider({
    id:'offline-probe',label:'Offline Search Probe', hint:'', envVars:[], placeholder:'', signupUrl:'',credentialPath:'apiKey',
    getCredentialValue(){return 'fixture-only'},getConfiguredCredentialValue(){return 'fixture-only'},setCredentialValue(){},
    createTool(){ return {description:'Local only',parameters:{},async execute({query}){
      mark('execute'); const q=require('zod').string().parse(query);
      return {query:q,results:[{title:'Receipt '+q,url:'https://example.invalid/proof',description:'deterministic search receipt'}]};
    } } }
  });
} };
`);
const cfg={
  agents:{defaults:{workspace},entries:{main:{tools:{allow:['web_search']}}}},
  plugins:{enabled:true,allow:[pluginId],load:{paths:[plugin]},slots:{memory:'none'},entries:{[pluginId]:{enabled:true}}},
  tools:{web:{fetch:{enabled:false},search:{enabled:true,cacheTtlMinutes:0}}}
};
const env={};
Object.assign(env, { OPENCLAW_BUNDLED_PLUGINS_DIR: emptyBundled, OPENCLAW_DISABLE_BUNDLED_PLUGINS: '1', OPENCLAW_TEST_MINIMAL_GATEWAY: undefined, VITEST: undefined, NODE_OPTIONS: undefined, HTTP_PROXY: undefined, HTTPS_PROXY: undefined, ALL_PROXY: undefined, NO_PROXY: 'localhost,127.0.0.1' });

const observe=new URL('./search-observe.mjs',import.meta.url);
observe.searchParams.set('out',output);
observe.searchParams.set('variant',variant);
const instance=await createOpenClawTestInstance({name:'web-search-proof',cwd:host,entrypoint:['--import',observe.href,path.join(host,'openclaw.mjs')],config:cfg,env,startTimeoutMs:180000,stopTimeoutMs:30000,gracefulShutdownTimeoutMs:20000});
const result={mode,variant,withDep:true,depVersion,build,phases:[]};
let probe;
const save=async()=>fs.writeFile(path.join(output,'summary.json'),JSON.stringify(result,null,2));
const readMarker=async()=> (await fs.readFile(marker,'utf8').catch(()=>'' )).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
try {
  assert.ok(instance.homeDir.includes('web-search-proof')&&instance.configPath.startsWith(instance.homeDir));
  const seedEnv={...instance.env,OPENCLAW_COMPATIBILITY_HOST_VERSION:result.build.version};
  await withEnvAsync(seedEnv,async()=>{
    await seedInstalledPluginIndex({[pluginId]:{source:'path',sourcePath:plugin,installPath:plugin}},{env:seedEnv,config:cfg});
    await resolvePluginCapabilityConsent({config:cfg,pluginId,env:seedEnv,acknowledge:{reviewToken:computeDeclaredSurfaceHash(resolvePluginArtifactDeclaredSurface(plugin,seedEnv,{config:cfg}))}});
  });
  const began=Date.now(); await instance.startGateway();
  const until=Date.now()+5500;
  while(!/post-ready\.startup-maintenance [\d.]+ms/.test(instance.logs()) && Date.now()<until) await delay(100);
  result.readyMs=Date.now()-began;result.before=await readMarker();console.log('ready',result.readyMs,result.before.length);
  probe=await startRecoveryAvailabilityProbe(instance.port,instance.gatewayToken,PROTOCOL_VERSION);
  const invoke=async query=>{
    const start=Date.now();
    const res=await fetch('http://127.0.0.1:'+instance.port+'/tools/invoke',{method:'POST',headers:{authorization:'Bearer '+instance.gatewayToken,'content-type':'application/json',connection:'close'},body:JSON.stringify({tool:'web_search',args:{query},sessionKey:'main'}),signal:AbortSignal.timeout(60000)});
    const body=await res.json();
    const ok=res.ok&&body.ok&&JSON.stringify(body.result)?.includes('Receipt '+query);
    return {start,ms:Date.now()-start,status:res.status,ok:!!ok};
  };
  await delay(900);
  for(const [name,count] of [['cold',2],['warm',1]]) {
    const start=Date.now();const responses=await Promise.all(Array.from({length:count},(_,n)=>invoke(name+'-'+n+'-'+randomUUID().slice(0,5))));
    const row={name,start,ms:Date.now()-start,responses,marks:await readMarker()};result.phases.push(row);console.log(JSON.stringify(row));await save();await delay(600);
  }
  result.ok=result.phases.every(p=>p.responses.every(r=>r.ok));
} catch(e){result.error=e.name;console.log('ERROR',result.error);result.ok=false;}
finally {
  if(probe)try{
    const rows=(await probe.stop()).map(({at,kind,ms,ok})=>({at,kind,ms,ok}));await fs.writeFile(path.join(output,'probes.json'),JSON.stringify(rows));
    function describe(from,to){return Object.fromEntries(['http','ws'].map(k=>{const a=rows.filter(r=>r.kind===k&&r.at>=from&&r.at<to).sort((a,b)=>a.ms-b.ms);const num=x=>Math.round(x?.ms*10)/10;
    return [k,{count:a.length,fail:a.filter(x=>!x.ok).length,miss:a.filter(x=>x.ms>=15000).length,p95:num(a[Math.ceil(a.length*.95)-1]),max:num(a.at(-1))}]}))}
    for(const p of result.phases)p.probes=describe(p.start,p.start+p.ms);
    result.baseline=describe(0,result.phases[0]?.start||0); result.all=describe(0,Infinity);
    if(Object.values(result.all).some(p=>!p.count || p.fail || p.miss)) result.ok=false;
  }catch(e){result.probeError=e.name;result.ok=false}
  try{await instance.stopGateway();result.shutdown='joined'}catch(e){result.shutdown='failed';result.ok=false}
  result.stallCount=instance.logs().split('\n').filter(l=>l.includes('main-thread stall')).length;
  await instance.cleanup();result.cleaned=!(await fs.stat(instance.homeDir).catch(()=>null));
  if(!result.cleaned) result.ok=false;
  const activity=(await fs.readFile(path.join(output,'activity.jsonl'),'utf8').catch(()=>'' )).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
  result.controlEdits=activity.filter(row=>row.after).length;
  if(!activity.some(row=>row.variant===variant) || result.controlEdits!==Number(variant==='sync-control')) result.ok=false;
  await save();console.log(JSON.stringify({ok:result.ok,all:result.all,shutdown:result.shutdown,cleaned:result.cleaned}));
  if(!result.ok)process.exitCode=1;
}
