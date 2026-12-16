const S = require('./spike.cjs');
(async () => { const c = S.client(); const g = S.gw(1, 'wq-supplier-alt', c);
  S.rec('ALT', 'who() as Org1 identity with wq.org=Supplier', 'PASS', S.td.decode(await g.getNetwork(S.CH).getContract(S.CC).evaluateTransaction('who')));
  const r = await S.submit(g, 'put', ['supplier', 'PO-ALT', 'x']); S.rec('ALT', 'Org1/wq.org=Supplier writes supplier key', r.status.successful ? 'PASS' : 'FAIL', { block: r.status.blockNumber.toString() });
  try { await S.submit(g, 'put', ['carrier', 'X', 'y']); S.rec('ALT', 'same identity writes carrier key', 'FAIL', 'accepted'); } catch (e) { S.rec('ALT', 'same identity writes carrier key -> refused', 'PASS', S.errText(e).slice(-90)); }
  g.close(); c.close(); })();
