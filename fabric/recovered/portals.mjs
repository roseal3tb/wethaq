// The application as a person reaches it: the dashboard's origin, sign-in on every portal, role and portal separation,
// the original (GP1) screens' data, and the application's own comparison of every shipment with the ledger.
// Reads only (a sign-in and the consistency check each add an audit_log row). Usage: node portals.mjs   (WEB, PASS)
const WEB = process.env.WEB, PASS = process.env.PASS;
let pass = 0, fail = 0; let signIns = 0;
const check = (ok, name, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' ' + JSON.stringify(detail)}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function http(method, path, token, body) {
  const r = await fetch(WEB + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, body: j, text, headers: r.headers };
}
async function signIn(email, portal, password = PASS) {
  if (++signIns % 10 === 0) await sleep(61_000);                    // the API allows ten sign-ins a minute
  for (let i = 0; i < 8; i++) {
    const r = await http('POST', portal ? '/api/v1/auth/login' : '/api/auth/login', null, { email, password, ...(portal ? { portal } : {}) });
    if (r.status !== 429) return r; await sleep(15_000);
  }
  throw new Error(`sign-in ${email}: rate limited`);
}
const page = await http('GET', '/');
check(page.status === 200 && /<div id="root">/.test(page.text), 'the dashboard page is served', page.status);
const script = /src="(\/assets\/[^"]+\.js)"/.exec(page.text)?.[1];
const js = script ? await http('GET', script) : { status: 0 };
check(js.status === 200, 'its script is served', { script, status: js.status });
check(/default-src 'self'/.test(page.headers.get('content-security-policy') ?? ''), 'the content security policy is set');
const deep = await http('GET', '/ops/requests'); check(deep.status === 200 && /<div id="root">/.test(deep.text), 'a deep link opens the dashboard');
const health = await http('GET', '/api/health'); check(health.body?.ledger === 'fabric', 'the API behind the dashboard runs on Fabric', health.body);
check((await http('GET', '/api/health/ready')).status === 200, 'the API reports ready');
check((await http('GET', '/api/v1/ops/requests')).status === 401, 'no sign-in: 401');

const cases = [['management@wethaq.demo', 'ops', 'Management', '/ops/requests'], ['planner@wethaq.demo', 'ops', 'Warehouse', '/ops/inventory'], ['procurement@wethaq.demo', 'ops', 'Procurement', '/ops/purchase-orders'],
  ['auditor1@wethaq.demo', 'ops', 'Auditor', '/ops/audit/ledger-records'], ['unit@wethaq.demo', 'unit', 'Requester', '/unit/requests'], ['receiver.ds@wethaq.demo', 'unit', 'Receiver', '/unit/shipments'],
  ['supplier1@wethaq.demo', 'supplier', 'Supplier', '/supplier/purchase-orders'], ['carrier1@wethaq.demo', 'delivery', 'Delivery', '/delivery/assignments']];
const other = { ops: '/unit/requests', unit: '/ops/requests', supplier: '/ops/purchase-orders', delivery: '/supplier/purchase-orders' };
for (const [email, portal, role, own] of cases) {
  const s = await signIn(email, portal); const t = s.body?.token;
  const mine = await http('GET', `/api/v1${own}`, t); const theirs = await http('GET', `/api/v1${other[portal]}`, t);
  check(s.status === 200 && s.body.user.roles?.includes(role) && mine.status === 200 && theirs.status === 403, `${portal} portal, ${role}: signs in, reads its own page, refused on another portal`, { signIn: s.status, own: mine.status, other: theirs.status });
}
const wrong = await signIn('supplier1@wethaq.demo', 'ops'); check(wrong.status === 401 || wrong.status === 403, 'a supplier account cannot sign in to the operations portal', wrong.status);
const badPw = await signIn('management@wethaq.demo', 'ops', 'not-the-password'); check(badPw.status === 401, 'a wrong password is refused', badPw.status);
const gp2OnGp1 = await signIn('supplier1@wethaq.demo', null); check(gp2OnGp1.status !== 200, 'a portal-only account cannot sign in to the original screens (F-01)', gp2OnGp1.status);
const planner = await signIn('planner@wethaq.demo', null); const pt = planner.body?.token;
const ships = await http('GET', '/api/shipments?limit=1', pt); check(planner.status === 200 && ships.status === 200, 'the original screens: the planner signs in and reads shipments', { total: ships.body?.total });
check((await http('GET', '/api/admin/consistency', pt)).status === 403, 'the planner cannot run the administrator check');
const admin = await signIn('admin@wethaq.demo', null); const c = (await http('GET', '/api/admin/consistency', admin.body?.token)).body;
check(c?.consistent === true && c.summary.verified === c.summary.shipments, 'every shipment in PostgreSQL equals the ledger (administrator consistency check)', { ledgerHeight: c?.ledgerHeight, ...c?.summary });
console.log(`Portals: ${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
