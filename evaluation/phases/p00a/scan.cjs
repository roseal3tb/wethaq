const S = require('./spike.cjs');
(async () => { const c = S.client(); const g = S.gw(1, 'User1', c);
  const it = await g.getNetwork(S.CH).getBlockEvents({ startBlock: BigInt(process.argv[2] || 0) });
  const names = Object.fromEntries(Object.entries(S.peer.TxValidationCode).map(([k, v]) => [v, k]));
  const t0 = Date.now(); for await (const b of it) { const n = b.getHeader().getNumber();
    for (const t of S.parseBlock(b)) console.log(`block ${n} txIndex ${t.txIndex} ${t.txId.slice(0, 12)} ${names[t.code]} ${t.writes.filter(w=>w.ns==='spike').map(w => (w.isDelete ? 'DELETE ' : 'PUT ') + w.key).join(',')}`);
    if (Date.now() - t0 > 4000) break; }
  it.close(); g.close(); c.close(); })();
