'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WebSocket } = require('ws');

async function start(t, port, scoreFile) {
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], { env: { ...process.env, PORT: port, HIGHSCORE_FILE: scoreFile, SERVER: '', PAUSE_SECONDS: '0', RACE_SECONDS: '0' } });
  t.after(() => child.kill());
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', reject); });
}
const tmp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'skyhopper-')); t.after(() => fs.rmSync(d, { recursive: true })); return d; };

// Ein Rennen fliegen, bei dem sofort Punkte gemeldet werden
async function race(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise((resolve, reject) => {
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', name: 'Tester' })));
    ws.on('message', raw => {
      const m = JSON.parse(raw);
      if (m.t === 'start') setTimeout(() => ws.send(JSON.stringify({ t: 'dead', s: 5 })), m.delay);
      if (m.t === 'end') resolve();
    });
  });
  ws.close();
}

test('unchanged files are answered with 304', async t => {
  await start(t, 18081, path.join(tmp(t), 'scores.txt'));
  const url = 'http://127.0.0.1:18081/lib/three.min.js', etag = (await fetch(url)).headers.get('etag');
  assert.ok(etag);
  assert.equal((await fetch(url, { headers: { 'If-None-Match': 'W/' + etag } })).status, 304);
  assert.equal((await fetch(url, { headers: { 'If-None-Match': '"old"' } })).status, 200);
});

test('scores are saved', async t => {
  const file = path.join(tmp(t), 'scores.txt');
  await start(t, 18082, file);
  await race(18082);
  assert.match(fs.readFileSync(file, 'utf8'), /^5\tTester\t/);
});

test('an unreadable score file is never overwritten', { skip: process.getuid?.() === 0 && 'root can read everything' }, async t => {
  const file = path.join(tmp(t), 'scores.txt'), old = '99\tAnna\tsky\t2026-01-01\n';
  fs.writeFileSync(file, old); fs.chmodSync(file, 0);
  await start(t, 18083, file);
  await race(18083);
  fs.chmodSync(file, 0o600);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
});
