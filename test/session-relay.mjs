// A stand-in for a session's claude process in tests of the real server (SessionRelays in test/helpers.ts):
// a real process of its own, so the server's proof of the sender (src/sessionProof.ts) finds it. It sends
// the requests it is given, and runs the programs it is given as its children, the way a session's own
// shell and hooks do, and answers each by its id over IPC.
import { Agent, request } from 'node:http';
import { spawn } from 'node:child_process';

// One kept-alive connection, as a CLI process that makes several calls has: the server checks it once.
const kept = new Agent({ keepAlive: true, maxSockets: 1 });

function send(m) {
  return new Promise((resolve) => {
    const req = request({ host: '127.0.0.1', port: m.port, method: m.method, path: m.path, headers: m.headers, agent: m.fresh ? false : kept }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', (e) => resolve({ status: 0, body: JSON.stringify({ error: e.message }) }));
    req.end(m.body);
  });
}

process.on('message', async (m) => {
  if (m.kind === 'http') return process.send({ id: m.id, ...(await send(m)) });
  if (m.kind === 'flood') {
    // `count` requests at once, each on a new connection: what a process looping over forged requests sends.
    const answers = await Promise.all(Array.from({ length: m.count }, () => send({ ...m, fresh: true })));
    return process.send({ id: m.id, statuses: answers.map((a) => a.status) });
  }
  const child = spawn(m.command, m.args, { env: m.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (c) => (stdout += c));
  child.stderr.on('data', (c) => (stderr += c));
  child.on('close', (code) => process.send({ id: m.id, code, stdout, stderr }));
  child.stdin.end(m.stdin ?? '');
});
