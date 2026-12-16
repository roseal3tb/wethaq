const S = require('./spike.cjs'); const fs = require('node:fs');
(async () => {
  const c = S.client();
  const o1 = S.gw(1, 'User1', c), s3 = S.gw(3, 'wq-supplier', c), c4 = S.gw(4, 'wq-carrier', c);
  // S2 + S3: identity, attributes and authorization through peer0.org1's gateway
  for (const [id, g] of [['Org1/User1', o1], ['Org3/wq-supplier', s3], ['Org4/wq-carrier', c4]]) {
    try { const r = await g.getNetwork(S.CH).getContract(S.CC).evaluateTransaction('who'); S.rec('S2', `evaluate who() as ${id} via peer0.org1`, 'PASS', S.td.decode(r)); }
    catch (e) { S.rec('S2', `evaluate who() as ${id}`, 'FAIL', S.errText(e)); }
  }
  let sup, car;
  try { sup = await S.submit(s3, 'put', ['supplier', 'PO-1', 'accepted']); S.rec('S2', 'Org3 supplier submits put(supplier) via peer0.org1', sup.status.successful ? 'PASS' : 'FAIL', { txId: sup.txId, block: sup.status.blockNumber.toString(), code: sup.status.code, result: sup.result }); } catch (e) { S.rec('S2', 'Org3 submit', 'FAIL', S.errText(e)); }
  try { car = await S.submit(c4, 'put', ['carrier', 'SHP-1', 'picked-up']); S.rec('S2', 'Org4 carrier submits put(carrier) via peer0.org1', car.status.successful ? 'PASS' : 'FAIL', { txId: car.txId, block: car.status.blockNumber.toString(), code: car.status.code }); } catch (e) { S.rec('S2', 'Org4 submit', 'FAIL', S.errText(e)); }
  for (const [id, g, kind] of [['Org3 supplier writes carrier key', s3, 'carrier'], ['Org4 carrier writes supplier key', c4, 'supplier'], ['Org1 User1 (no wq.org) writes supplier key', o1, 'supplier']]) {
    try { await S.submit(g, 'put', [kind, 'X', 'y']); S.rec('S3', id, 'FAIL', 'was accepted'); } catch (e) { S.rec('S3', id + ' -> refused', /ACCESS_DENIED/.test(S.errText(e)) ? 'PASS' : 'FAIL', S.errText(e).slice(0, 220)); }
  }
  // commit status fields (Sara's point: no txIndex)
  if (sup) S.rec('S8', 'Commit Status fields from Gateway', 'INFO', Object.keys(sup.status).join(','));
  // DELETE write for S7
  const del = await S.submit(s3, 'del', ['supplier', 'PO-1']); S.rec('S7', 'delete supplier~PO-1 (for DELETE in write set)', 'INFO', { txId: del.txId, block: del.status.blockNumber.toString() });
  // S8: qscc GetTransactionByID / GetBlockByTxID, as Org1 and as Org3
  for (const [id, g] of [['Org1', o1], ['Org3', s3]]) {
    try {
      const q = g.getNetwork(S.CH).getContract('qscc');
      const pt = S.peer.ProcessedTransaction.deserializeBinary(await q.evaluateTransaction('GetTransactionByID', S.CH, sup.txId));
      const blk = S.common.Block.deserializeBinary(await q.evaluateTransaction('GetBlockByTxID', S.CH, sup.txId));
      const idx = S.parseBlock(blk).find(t => t.txId === sup.txId);
      S.rec('S8', `qscc GetTransactionByID + GetBlockByTxID as ${id}`, 'PASS', { validationCode: pt.getValidationcode(), block: blk.getHeader().getNumber(), txIndex: idx.txIndex });
    } catch (e) { S.rec('S8', `qscc as ${id}`, 'FAIL', S.errText(e).slice(0, 220)); }
  }
  try { await o1.getNetwork(S.CH).getContract('qscc').evaluateTransaction('GetTransactionByID', S.CH, 'f'.repeat(64)); S.rec('S8', 'unknown txId', 'FAIL', 'found?'); }
  catch (e) { S.rec('S8', 'qscc GetTransactionByID for a txId never submitted -> error (not found)', 'PASS', S.errText(e).slice(0, 200)); }
  // S7: full blocks with write sets from peer0.org1, as Org1 and as Org3
  for (const [id, g] of [['Org1', o1], ['Org3', s3]]) {
    try {
      const it = await g.getNetwork(S.CH).getBlockEvents({ startBlock: BigInt(0) }); const rows = []; let n = 0;
      for await (const b of it) { const num = b.getHeader().getNumber(); for (const t of S.parseBlock(b)) if (t.writes.length) rows.push({ block: num, ...t }); if (++n > 40 || BigInt(num) >= del.status.blockNumber) break; }
      it.close();
      const spikeRows = rows.filter(r => r.writes.some(w => w.ns === 'spike'));
      S.rec('S7', `full block events from block 0 as ${id}: ${n} blocks, write sets parsed`, spikeRows.length >= 3 ? 'PASS' : 'FAIL', spikeRows.map(r => ({ b: r.block, i: r.txIndex, code: r.code, w: r.writes.filter(w=>w.ns==='spike').map(w => `${w.isDelete ? 'DELETE' : 'PUT'} ${w.key}`) })));
      if (id === 'Org1') fs.writeFileSync('/mnt/project-files/wethaq-phase00a/logs/spike/07-blocks-parsed.json', JSON.stringify(rows, (k, v) => typeof v === 'bigint' ? v.toString() : v, 2));
    } catch (e) { S.rec('S7', `block events as ${id}`, 'FAIL', S.errText(e).slice(0, 220)); }
  }
  // S9: submit the SAME signed transaction (same txId) a second time
  const t = await S.submit(s3, 'put', ['supplier', 'PO-9', 'v1']);
  try {
    const again = s3.newTransaction(t.bytes); const sub = await again.submit(); const st = await sub.getStatus();
    S.rec('S9', 'resubmit identical signed tx (same txId) after commit', 'INFO', { firstBlock: t.status.blockNumber.toString(), secondStatus: { code: st.code, codeName: Object.keys(S.peer.TxValidationCode).find(k => S.peer.TxValidationCode[k] === st.code), successful: st.successful, block: st.blockNumber.toString() } });
  } catch (e) { S.rec('S9', 'resubmit identical signed tx (same txId) after commit', 'INFO', 'refused: ' + S.errText(e).slice(0, 300)); }
  // S9b: same txId submitted twice concurrently before commit
  const ct3 = s3.getNetwork(S.CH).getContract(S.CC);
  const p = await ct3.newProposal('put', { arguments: ['supplier', 'PO-10', 'v'] }).endorse();
  const results = await Promise.allSettled([p.submit(), s3.newTransaction(p.getBytes()).submit()].map(async x => { const s = await (await x).getStatus(); return { code: s.code, block: s.blockNumber.toString() }; }));
  S.rec('S9', 'same signed tx submitted twice concurrently (before commit)', 'INFO', results.map(r => r.status === 'fulfilled' ? r.value : 'rejected: ' + S.errText(r.reason).slice(0, 200)));
  fs.writeFileSync('/mnt/project-files/wethaq-phase00a/logs/spike/run1-results.json', JSON.stringify(S.out, null, 2));
  o1.close(); s3.close(); c4.close(); c.close();
})().catch(e => { console.error('FATAL', S.errText(e)); process.exit(1); });
