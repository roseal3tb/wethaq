// WA-69: the projector's retry against its own lock. Run from wethaq-api with tsx: DBURL=postgres://user:pass@host:5432 REC=30000 RES=10000 (creates and drops databases lk_*).
import { postgres } from './src/db.js'; import { startProjector } from './src/gp2/projector.js'; import { watchProjector } from './src/gp2/projectorHealth.js';
const base = process.env.DBURL!; const N = 20; const admin = postgres(base + '/postgres');
async function trial(v: string, i: number) {
  const name = `lk_${v}_${i}`; await admin.query(`CREATE DATABASE ${name}`); const db = postgres(`${base}/${name}`);
  await db.query('CREATE TABLE event_checkpoints (name text primary key, block bigint, last_tx_index int, block_complete boolean, updated_at timestamptz default now())');
  await db.query("INSERT INTO event_checkpoints VALUES ('gp2-projector', 5, 0, true)");
  await new Promise(r => setTimeout(r, Math.random() * 10000));
  let broken = true; let done = 0; let calls = 0;
  const ledger: any = { lastBlock: async () => 9, blocks(_f: number, _b: any, onErr: any) { calls++; let off = false; void (async () => {
    await db.query('SELECT 1'); await db.transaction(async q => { await q.query('SELECT 1'); if (broken) throw new Error('unknown part'); }).then(() => { if (!done) done = Date.now(); }, e => { if (!off) onErr(e); }); })(); return () => { off = true; }; } };
  // the API's own timers, started together with the projector: reconcile and resumer, a few queries per pass
  const every = (ms: number, n: number) => { const f = async () => { for (let k = 0; k < n; k++) await db.query('SELECT 1').catch(() => 0); }; void f(); return setInterval(() => { void f(); }, ms); };
  const timers = [every(Number(process.env.REC), 3), every(Number(process.env.RES), 2)];
  const p = startProjector(db, ledger); const w = v === 'watch' ? watchProjector(db, ledger, p.state) : null;
  await new Promise(r => setTimeout(r, 25000)); broken = false; const t0 = Date.now(); const c0 = calls;
  while (!done && Date.now() - t0 < 60000) await new Promise(r => setTimeout(r, 200));
  timers.forEach(clearInterval); p.stop(); w?.stop(); await db.close(); await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  return { s: done ? Math.round((done - t0) / 1000) : null };
}
const r = await Promise.all(['none', 'watch'].map(async v => [v, (await Promise.all(Array.from({ length: N }, (_, i) => trial(v, i)))).map(x => x.s ?? '>60')]));
for (const [v, x] of r) console.log(v === 'watch' ? 'with the 10 s health watcher (2010bf5):' : 'without it (b7d1fb6 behaviour):      ', (x as any[]).sort((a, b) => (a === '>60' ? 99 : a) - (b === '>60' ? 99 : b)).join(' '), 's');
await admin.close(); process.exit(0);
