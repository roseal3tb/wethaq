const S = require('./spike.cjs');
(async () => { const c = S.client(); const g = S.gw(3, 'wq-supplier', c);
  const names = Object.fromEntries(Object.entries(S.peer.TxValidationCode).map(([k, v]) => [v, k]));
  try { const r = await S.submit(g, 'put', ['supplier', 'PO-ONEORG', 'x'], ['Org1MSP']);
    S.rec('S4', 'tx endorsed by Org1 only (policy AND(Org1,Org2))', r.status.successful ? 'FAIL' : 'PASS', { code: names[r.status.code], block: r.status.blockNumber.toString() }); }
  catch (e) { S.rec('S4', 'tx endorsed by Org1 only', 'PASS', 'refused: ' + S.errText(e).slice(0, 200)); }
  const r2 = await S.submit(g, 'put', ['supplier', 'PO-AFTER', process.argv[2] || 'x']);
  S.rec(process.argv[3] || 'S4', 'tx endorsed by Org1+Org2 (gateway default)', r2.status.successful ? 'PASS' : 'FAIL', { code: names[r2.status.code], block: r2.status.blockNumber.toString() });
  g.close(); c.close(); })();
