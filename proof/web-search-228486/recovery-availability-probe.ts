import { Worker } from "node:worker_threads";

export type RecoveryProbeRow = {
  kind: string;
  at: number;
  ms: number;
  ok: boolean;
  error?: string;
};

/** Independent event loop: a blocked Gateway cannot delay scheduling its own probes. */
export async function startRecoveryAvailabilityProbe(
  port: number,
  token: string,
  protocol: number,
) {
  const worker = new Worker(
    `
    const { parentPort, workerData } = require('node:worker_threads');
    const { port, token, protocol } = workerData;
    const pending = new Map();
    const rows = [];
    const socket = new WebSocket('ws://127.0.0.1:' + port);
    let serial = 0, timer, stopping = false;
    function request(method, params) {
      return new Promise((resolve, reject) => {
        const id = String(++serial);
        const timeout = setTimeout(() => { pending.delete(id); reject(new Error('15000ms deadline')); }, 15000);
        pending.set(id, { resolve, reject, timeout });
        socket.send(JSON.stringify({ type: 'req', id, method, params }));
      });
    }
    const tasks = new Set();
    function sample(kind) {
      const at = Date.now(), start = performance.now();
      const task = (async () => {
        const row = { kind, at };
        try {
          if (kind === 'http') {
            const response = await fetch('http://127.0.0.1:' + port + '/healthz', { signal: AbortSignal.timeout(15000) });
            await response.text();
            if (response.status !== 200) throw new Error('HTTP ' + response.status);
          } else await request('health', {});
          row.ok = true;
        } catch (error) { row.ok = false; row.error = String(error); }
        row.ms = performance.now() - start;
        rows.push(row);
      })();
      tasks.add(task);
      task.finally(() => tasks.delete(task));
    }
    socket.addEventListener('message', async event => {
      const message = JSON.parse(event.data);
      if (message.type === 'res') {
        const item = pending.get(message.id);
        if (item) { clearTimeout(item.timeout); pending.delete(message.id); message.ok ? item.resolve(message.payload) : item.reject(new Error(JSON.stringify(message.error))); }
      } else if (message.event === 'connect.challenge') {
        try {
          await request('connect', { minProtocol: protocol, maxProtocol: protocol, client: { id: 'gateway-client', version: 'recovery-proof', platform: process.platform, mode: 'backend' }, role: 'operator', scopes: ['operator.admin'], auth: { token } });
          await request('health', {});
          timer = setInterval(() => { sample('http'); sample('ws'); }, 25);
          sample('http'); sample('ws');
          parentPort.postMessage({ ready: true });
        } catch(error) { parentPort.postMessage({ error: String(error) }); }
      }
    });
    socket.addEventListener('error', () => { if (!stopping) parentPort.postMessage({ error: 'probe websocket error' }); });
    parentPort.on('message', async () => {
      stopping = true;
      clearInterval(timer);
      await Promise.all(tasks);
      socket.close();
      parentPort.postMessage({ rows });
    });
  `,
    { eval: true, workerData: { port, token, protocol }, execArgv: [] },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Independent probe handshake timed out")),
      30_000,
    );
    worker.once("error", reject);
    worker.once("message", (message: { ready?: boolean; error?: string }) => {
      clearTimeout(timer);
      if (message.ready) {
        resolve();
      } else {
        reject(new Error(message.error));
      }
    });
  }).catch(async (error: unknown) => {
    await worker.terminate();
    throw error;
  });
  return {
    async stop(): Promise<RecoveryProbeRow[]> {
      try {
        return await new Promise((resolve, reject) => {
          worker.once("error", reject);
          worker.once("message", (message: { rows?: RecoveryProbeRow[]; error?: string }) => {
            if (message.rows) {
              resolve(message.rows);
            } else {
              reject(new Error(message.error));
            }
          });
          worker.postMessage("stop", []);
        });
      } finally {
        await worker.terminate();
      }
    },
  };
}
