'use strict';
// Phase 00A spike chaincode (throwaway, not Wethaq code). Tests MSP + attribute authorization,
// a business rule recorded on chain, and PUT/DELETE write sets.
const { Contract } = require('fabric-contract-api');
class Spike extends Contract {
  constructor() { super('spike'); }
  who(ctx) {
    const ci = ctx.clientIdentity;
    return JSON.stringify({ msp: ci.getMSPID(), role: ci.getAttributeValue('wq.role'), org: ci.getAttributeValue('wq.org'),
      supplier: ci.getAttributeValue('wq.supplier'), carrier: ci.getAttributeValue('wq.carrier'), txTs: ctx.stub.getTxTimestamp().seconds.toString() });
  }
  // Only Org3MSP with wq.role=supplier may write supplier keys; only Org4MSP with wq.role=carrier carrier keys.
  // Alternative mode (one CA): Org1MSP with wq.org=Supplier / Delivery.
  async put(ctx, kind, key, value) {
    const ci = ctx.clientIdentity, msp = ci.getMSPID(), role = ci.getAttributeValue('wq.role'), wqorg = ci.getAttributeValue('wq.org');
    const ok = (kind === 'supplier' && ((msp === 'Org3MSP' && role === 'supplier') || (msp === 'Org1MSP' && wqorg === 'Supplier')))
            || (kind === 'carrier' && ((msp === 'Org4MSP' && role === 'carrier') || (msp === 'Org1MSP' && wqorg === 'Delivery')))
            || (kind === 'ops' && msp === 'Org1MSP' && !wqorg);
    if (!ok) throw new Error(`ACCESS_DENIED kind=${kind} msp=${msp} role=${role} wq.org=${wqorg}`);
    await ctx.stub.putState(`${kind}~${key}`, Buffer.from(value));
    ctx.stub.setEvent('LedgerChange', Buffer.from(JSON.stringify({ kind, key })));
    return `ok ${kind}~${key} by ${msp}`;
  }
  async del(ctx, kind, key) { await ctx.stub.deleteState(`${kind}~${key}`); return 'deleted'; }
  async get(ctx, kind, key) { const b = await ctx.stub.getState(`${kind}~${key}`); return b && b.length ? b.toString() : ''; }
}
module.exports.contracts = [Spike];
