// Sends n new GP1 shipments, GP1 supply requests, GP2 unit requests and GP2 purchase needs; prints what the API answered.
import { randomUUID } from 'node:crypto';
const [N = '1', label = ''] = process.argv.slice(2); const API = 'http://127.0.0.1:4000/api'; const PASS = process.env.DEMO_PASSWORD;
const post = async (path, token, body, headers = {}) => { const r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
const login = async (path, email, portal) => { for (let i = 0; i < 10; i++) { const r = await post(path, null, { email, password: PASS, portal }); if (r.body.token) return r.body.token; if (r.status !== 429) throw new Error(JSON.stringify(r)); await new Promise(x => setTimeout(x, 10000)); } };
const planner = await login('/auth/login', 'planner@wethaq.demo'); const unit = await login('/auth/login', 'unit@wethaq.demo');
const unit2 = await login('/v1/auth/login', 'unit@wethaq.demo', 'unit'); const wh = await login('/v1/auth/login', 'dispatcher@wethaq.demo', 'ops');
const k = () => ({ 'Idempotency-Key': randomUUID() });
const say = (what, i, r) => console.log(`${label} ${what} #${i}: HTTP ${r.status} ${r.body.id ?? r.body.result?.requestId ?? r.body.result?.needId ?? ''} ${r.body.passed === false ? `refused by ${r.body.failedRule}: ${r.body.reason}` : ''}${r.body.error ? JSON.stringify(r.body.error.message ?? r.body.error).slice(0, 220) : ''}`.trim());
for (let i = 1; i <= Number(N); i++) say('GP1 shipment', i, await post('/shipments', planner, { partId: 'SP-020', location: 'Distribution Center', qty: 5, month: '2026-12', note: 'Restore drill' }, k()));
for (let i = 1; i <= Number(N); i++) say('GP1 supply request', i, await post('/requests', unit, { partId: 'SP-010', qty: 2, priority: 'Routine', reason: 'PERIODIC_INSPECTION: Restore drill' }));
for (let i = 1; i <= Number(N); i++) say('GP2 unit request', i, await post('/v1/unit/requests', unit2, { partId: 'SP-004', quantity: 1, priority: 'Routine', reasonCode: 'OPERATIONAL_NEED', reason: 'Restore drill for the identifier check' }, k()));
for (let i = 1; i <= Number(N); i++) say('GP2 purchase need', i, await post('/v1/ops/purchase-needs', wh, { partId: 'SP-004', qty: 1, reason: 'Restore drill for the identifier check' }, k()));
