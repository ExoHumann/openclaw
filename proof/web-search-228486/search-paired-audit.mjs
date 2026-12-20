// A changes only the search execution resolver in memory. B runs the unmodified package.
// Run without --measure to re-audit the ten raw records without starting any Gateways.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? 'p228486final');
const paired = path.join(root, 'paired');
const host = path.join(root, 'host/node_modules/openclaw');
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
const json = file => JSON.parse(read(file));
const lines = file => read(file).trim().split(/\r?\n/).map(x => JSON.parse(x));
const hash = data => createHash('sha256').update(data).digest('hex');
const order = ['01-a','01-b','02-b','02-a','03-a','03-b','04-b','04-a','05-a','05-b'];
const variant = id => id.endsWith('-a') ? 'sync-control' : 'stock';
const commit = 'e8682dc8c25861692fb5869e2ac2334e0f0f3069';
const key = 'runtime-f1iqYraS.mjs';
const source = read(path.join(host, 'dist', key));
const before = hash(source);
assert.equal(before, 'f0d2c44a57359d15ab64b2ae4c5ae775c98f142e92c996f02cfc78ab01ea13cc');
const from = 'const i=await resolvePluginWebSearchProvidersAsync(webSearchProviderOptions({...t,providerId:e?.providerId}));';
assert.equal(source.split(from).length, 2);
const after = hash(source.replace(from, from.replace('await resolvePluginWebSearchProvidersAsync', 'resolvePluginWebSearchProviders')));
const round = x => Math.round(x * 10) / 10;

async function measure(id) {
  assert.ok(order.includes(id));
  assert.equal(process.version, 'v24.24.0');
  const output = path.join(paired, id);
  assert.ok(!fs.existsSync(output), 'Preserve previous measurements');
  const profile = path.join(paired, id + '-home');
  fs.mkdirSync(profile);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/^(OPENCLAW_|CODEX_|GH_|GITHUB_|GIT_|ANTHROPIC_|OPENAI_|GOOGLE_|GCP_|AWS_|AZURE_|VERTEX_|WHATSAPP_|XAI_|GROQ_|MISTRAL_|DEEPSEEK_|HF_|OLLAMA_|PI_|NODE_|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|PATH$|HOME$|USERPROFILE$|APPDATA$|LOCALAPPDATA$)|API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET|CREDENTIAL/i.test(name)));
  Object.assign(env, {
    PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
    HOME: profile, USERPROFILE: profile, APPDATA: path.join(profile,'roaming'),
    LOCALAPPDATA: path.join(profile,'local'), NO_PROXY: 'localhost,127.0.0.1',
  });
  const samples = [];
  function sample() {
    const cpus = os.cpus();
    const sum = name => cpus.reduce((n, c) => n + c.times[name], 0);
    const idle = sum('idle'), total = idle + sum('sys') + sum('user') + sum('irq') + sum('nice');
    const prev = samples.at(-1);
    const busyPct = prev && total > prev.total ? round(100 * (1 - (idle - prev.idle) / (total - prev.total))) : null;
    samples.push({at: Date.now(), idle, total, busyPct, freeMiB: Math.round(os.freemem()/1048576)});
  }
  sample();
  const timer = setInterval(sample, 500);
  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [
        '--import', './scripts/tsx.mjs', path.join(import.meta.dirname,'search-proof.mjs'),
        '.', host, output, 'legacy', variant(id), path.join(root,'..','plugin/node_modules/zod')
      ], { env, stdio: 'inherit', windowsHide: true });
      child.once('error', reject);
      child.once('close', resolve);
    });
    assert.equal(code, 0, id + ' fixture failed');
  } finally {
    clearInterval(timer);
    sample();
    fs.writeFileSync(path.join(paired, id + '-load.json'), JSON.stringify(samples), {flag: 'wx'});
  }
  const row = auditRun(id);
  console.log(JSON.stringify({id, ...row.metrics}));
}

function distribution(values) {
  const x = [...values].sort((a,b) => a-b);
  assert.ok(x.length && x.every(Number.isFinite));
  const mid = Math.floor(x.length/2);
  return {n:x.length, min:x[0], median:round((x[mid]+x[x.length-1-mid])/2), p95:x[Math.ceil(x.length*.95)-1], max:x.at(-1)};
}

function auditRun(id) {
  const file = name => path.join(paired, id, name);
  const summary = json(file('summary.json'));
  const rows = json(file('probes.json'));
  const activity = lines(file('activity.jsonl'));
  const samples = json(path.join(paired,id + '-load.json'));
  const [cold, warm] = summary.phases;
  assert.deepEqual([summary.build.commit,summary.mode,summary.withDep,summary.depVersion,summary.variant],
    [commit,'legacy',true,'4.6.7',variant(id)]);
  assert.deepEqual([summary.shutdown,summary.cleaned],['joined',true]);
  assert.deepEqual(summary.phases.map(p => [p.name,p.responses.length]), [['cold',2],['warm',1]]);
  for (const phase of summary.phases) {
    assert.ok(phase.responses.every(r => r.ok && r.status === 200), id + ' incorrect receipt');
    assert.ok(phase.ms > 0);
  }
  assert.ok(cold.responses[1].start < cold.responses[0].start + cold.responses[0].ms);
  const marks = lines(file('registered.jsonl')).filter(m => m.ts >= cold.start);
  assert.ok(marks.every(m => m.tid === 0), id + ' plugin executed outside host');
  assert.deepEqual(marks.map(m => m.kind), ['register','execute','execute','execute']);
  assert.ok(marks[2].ts <= cold.start+cold.ms && marks[3].ts >= warm.start);
  assert.deepEqual(activity.filter(x => x.node).map(x => [x.node,x.variant]), [['v24.24.0',variant(id)]]);
  const edits = activity.filter(x => x.before || x.after).map(x => [x.key,x.before,x.after]);
  const control = variant(id) === 'sync-control';
  assert.deepEqual(edits, control ? [[key,before,after]] : []);
  const tasks = activity.filter(x => x.job?.includes('plugin-generation-preparation') &&
    x.ts >= cold.start && x.ts <= warm.start+warm.ms);
  assert.equal(tasks.length, control ? 0 : 1, id + ' unexpected search worker activity');
  const [task] = tasks;
  if (task) assert.ok(task.outcome === 'ok' && task.runMs > 0 && task.ts <= cold.start+cold.ms);
  const worker = {count:tasks.length, runMs:task ? round(task.runMs) : null};
  const probes = {};
  for (const [label, part, expected] of [['all',rows,summary.all], ...summary.phases.map(p =>
    [p.name,rows.filter(r => r.at >= p.start && r.at < p.start+p.ms),p.probes])]) {
    const stats = {};
    for (const kind of ['http','ws']) {
      const channel = part.filter(r => r.kind === kind);
      assert.ok(label === 'warm' || channel.length, id + ' missing ' + kind + ' traffic');
      const ms = channel.map(r => r.ms).sort((a,b) => a-b);
      assert.ok(ms.every(x => Number.isFinite(x) && x >= 0));
      const fail = channel.filter(r => !r.ok).length, miss = ms.filter(x => x >= 15000).length;
      assert.ok(!fail && !miss, id + ' ' + kind + ' failures=' + fail + ' deadline misses=' + miss);
      stats[kind] = {count:ms.length,fail,miss,p95:ms.length ? round(ms[Math.ceil(.95*ms.length)-1]) : null,
        max:ms.length ? round(ms.at(-1)) : null};
      if (label === 'all' && task) {
        const inside = channel.filter(r => r.at >= task.ts-task.runMs+10 && r.at+r.ms <= task.ts-10);
        assert.ok(inside.length, id + ' missing in-worker ' + kind + ' probes');
        worker[kind+'Inside'] = inside.length;
      }
    }
    assert.equal(part.length,stats.http.count+stats.ws.count);
    assert.deepEqual(stats, expected);
    probes[label] = stats;
  }
  assert.ok(summary.ok && !summary.probeError);
  const load = samples.filter(s => s.at >= cold.start && s.at <= cold.start+cold.ms && s.busyPct !== null);
  const metrics = {coldMs:cold.ms, warmMs:warm.ms,
    httpPeakMs:probes.cold.http.max, wsPeakMs:probes.cold.ws.max,
    httpP95Ms:probes.cold.http.p95, wsP95Ms:probes.cold.ws.p95};
  return {id,variant:variant(id),start:samples[0].at,end:samples.at(-1).at,metrics,worker,probes,
    coldHostCpuPct:distribution(load.map(s => s.busyPct)),coldFreeMiB:distribution(load.map(s => s.freeMiB)),
    raw:id+'/', hostSamples:id+'-load.json'};
}

function report() {
  const receipt = json(path.join(root,'receipt.json'));
  assert.ok(receipt.installed && receipt.commit === commit);
  assert.equal(json(path.join(host,'dist/build-info.json')).commit,commit);
  assert.equal(receipt.sha256, 'a93382c022c0bcbfeee925f36b961d558313a7508ea97b23e3fe1b36e213cf1f');
  assert.equal(hash(fs.readFileSync(path.join(root,'artifact/openclaw-pr228486-e8682dc8c.tgz'))),receipt.sha256);
  const runs = order.map(auditRun);
  assert.ok(runs.every((r,i) => !i || r.start >= runs[i-1].end), 'Runs overlapped or ran out of order');
  const pairs = [], warnings = [];
  const pct = (a,b) => round(100*(b-a)/a);
  for (let i=0;i<runs.length;i+=2) {
    const [a,b] = runs.slice(i,i+2).sort((x,y) => x.id.localeCompare(y.id));
    pairs.push({pair:a.id.slice(0,2),order:runs[i]===a?'AB':'BA',aCold:a.metrics.coldMs,bCold:b.metrics.coldMs,
      deltaPct:pct(a.metrics.coldMs,b.metrics.coldMs),aWarm:a.metrics.warmMs,bWarm:b.metrics.warmMs,
      aHttp:a.metrics.httpPeakMs,bHttp:b.metrics.httpPeakMs,aWs:a.metrics.wsPeakMs,bWs:b.metrics.wsPeakMs});
  }
  const aggregates = {};
  for (const arm of ['sync-control','stock']) {
    const group = runs.filter(r => r.variant === arm);
    assert.equal(group.length,5);
    const summary = Object.fromEntries(Object.keys(group[0].metrics).map(k => [k,distribution(group.map(r => r.metrics[k]))]));
    summary.probeCount = group.reduce((n,r) => n+r.probes.all.http.count+r.probes.all.ws.count,0);
    summary.workerCount = group.reduce((n,r) => n+r.worker.count,0);
    summary.hostCpuPct = distribution(group.map(r => r.coldHostCpuPct.median));
    aggregates[arm] = summary;
  }
  const comparison = Object.keys(runs[0].metrics).map(metric => {
    const a=aggregates['sync-control'][metric], b=aggregates.stock[metric];
    for (const stat of ['median','p95']) if (b[stat]>a[stat]) {
      const delta = pct(a[stat],b[stat]);
      warnings.push((delta>=20?'20%+ REGRESSION: ':'Slower: ')+metric+' '+stat+' +'+delta+'%');
    }
    return {metric,aMedian:a.median,bMedian:b.median,medianPct:pct(a.median,b.median),
      aP95:a.p95,bP95:b.p95,p95Pct:pct(a.p95,b.p95)};
  });
  return {commit,sha256:receipt.sha256,control:{key,before,after},order,
    scope:'A: same-build sync execution control, B: unchanged package. Five serial runs per arm. Nearest-rank p95 of five is the maximum. Host CPU includes Gateway activity.',
    pairs,comparison,warnings,aggregates,runs};
}

if (process.argv[3] === '--measure') await measure(process.argv[4]);
else console.log(JSON.stringify(report(),null,2));
