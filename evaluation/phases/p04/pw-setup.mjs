// Sets a LOC-DS policy (and optional opening stock at LOC-CW) for Playwright parts on the running API.
// Usage: node pw-setup.mjs PART[:STOCK] ...
import { randomUUID } from 'node:crypto';
const API = (process.env.API ?? 'http://127.0.0.1:4000') + '/api/v1'; const PASS = process.env.PASS ?? (() => { throw new Error('set PASS to the demo password') })();
const login = async (email, portal) => (await (await fetch(API + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: PASS, portal }) })).json()).token;
const mgt = await login('management@wethaq.demo', 'ops'); const wh = await login('dispatcher@wethaq.demo', 'ops');
async function write(tok, method, path, body) {
  const r = await (await fetch(API + path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, 'Idempotency-Key': randomUUID() }, body: JSON.stringify(body) })).json();
  for (let i = 0; i < 300; i++) { const o = await (await fetch(`${API}/ops/operations/${r.operationId}`, { headers: { Authorization: `Bearer ${tok}` } })).json(); if (o.state !== 'pending' && o.state !== 'in_flight' && (o.state !== 'committed' || o.projectionStatus === 'applied')) return o; await new Promise(res => setTimeout(res, 200)); }
}
for (const arg of process.argv.slice(2)) {
  const [part, stock] = arg.split(':');
  console.log(part, 'policy', (await write(mgt, 'PUT', `/ops/policies/LOC-DS/${part}`, { authorized: true, monthlyQuota: 200, validFrom: new Date().toISOString().slice(0, 10) })).state);
  if (stock) console.log(part, 'stock', (await write(wh, 'POST', '/ops/inventory/opening-stock', { partId: part, locationId: 'LOC-CW', onHand: Number(stock), source: 'Playwright set-up (synthetic)' })).state);
}
