// Supply requests (chaincode version 3): the compiled contract with an in-memory stand-in for the Fabric stub.
import { beforeEach, describe, expect, it } from 'vitest';
import { ShipmentContract } from '../dist/contract';

class FakeStub {
  state = new Map<string, Buffer>();
  events: { name: string; payload: string }[] = [];
  private n = 0; txId = ''; time = Date.UTC(2026, 11, 7, 9) / 1000;
  begin() { this.n += 1; this.txId = this.n.toString(16).padStart(64, '0'); this.time += 1; }
  getTxID() { return this.txId; }
  getTxTimestamp() { return { seconds: { toNumber: () => this.time }, nanos: 0 }; }
  async getState(key: string) { return this.state.get(key) ?? Buffer.alloc(0); }
  async putState(key: string, value: Buffer) { this.state.set(key, value); }
  createCompositeKey(type: string, attrs: string[]) { return `\u0000${type}\u0000${attrs.map(a => `${a}\u0000`).join('')}`; }
  async getStateByPartialCompositeKey(type: string, attrs: string[]) {
    const prefix = this.createCompositeKey(type, attrs);
    const items = [...this.state.entries()].filter(([k]) => k.startsWith(prefix));
    let i = 0;
    return { next: async () => i < items.length ? { done: false, value: { key: items[i][0], value: items[i++][1] } } : { done: true, value: undefined }, close: async () => undefined };
  }
  setEvent(name: string, payload: Buffer) { this.events.push({ name, payload: payload.toString() }); }
}

let stub: FakeStub; const contract = new ShipmentContract();
const ctx = (msp: string) => { stub.begin(); return { stub, clientIdentity: { getMSPID: () => msp } } as never; };
const run = async (p: Promise<string>) => JSON.parse(await p);
const HASH = 'a'.repeat(64);
const ID = 'REQ-2026-0001';

beforeEach(async () => {
  stub = new FakeStub();
  expect((await run(contract.SubmitSupplyRequest(ctx('Org2MSP'), ID, 'SP-001', '12', HASH))).passed).toBe(true);
});

describe('Supply requests', () => {
  it('runs request -> approval -> fulfilment', async () => {
    expect(await run(contract.ApproveSupplyRequest(ctx('Org1MSP'), ID, '10'))).toMatchObject({ passed: true, request: { status: 'Approved', requestedQty: 12, approvedQty: 10 } });
    expect(await run(contract.FulfilSupplyRequest(ctx('Org1MSP'), ID, 'SHP-2026-0049'))).toMatchObject({ passed: true, request: { status: 'In Fulfilment', linkedShipmentId: 'SHP-2026-0049' } });
    const history = JSON.parse(await contract.GetSupplyRequestHistory(ctx('Org1MSP'), ID));
    expect(history.map((r: { operation: string }) => r.operation)).toEqual(['submit', 'approve', 'fulfil']);
    expect(stub.events.at(-1)?.name).toBe('SupplyRequestUpdated');
  });

  it('only management (Org1) can decide, and a request cannot ask for itself to be approved', async () => {
    const attempt = await run(contract.ApproveSupplyRequest(ctx('Org2MSP'), ID, '12'));
    expect(attempt).toMatchObject({ passed: false, failedRule: 'authorizedOrg', record: { status: 'Rejected' } });
    expect(JSON.parse(await contract.ReadSupplyRequest(ctx('Org1MSP'), ID)).status).toBe('Submitted');
    expect(stub.events.at(-1)?.name).toBe('SupplyRequestRejected');
  });

  it('cannot approve more than requested, or decide twice', async () => {
    expect(await run(contract.ApproveSupplyRequest(ctx('Org1MSP'), ID, '13'))).toMatchObject({ passed: false, failedRule: 'validQuantity' });
    expect((await run(contract.RejectSupplyRequest(ctx('Org1MSP'), ID, HASH))).passed).toBe(true);
    expect(await run(contract.ApproveSupplyRequest(ctx('Org1MSP'), ID, '5'))).toMatchObject({ passed: false, failedRule: 'validTransition' });
  });

  it('needs a written reason to reject, and a shipment to fulfil', async () => {
    expect(await run(contract.RejectSupplyRequest(ctx('Org1MSP'), ID, ''))).toMatchObject({ passed: false, failedRule: 'reasonGiven' });
    await run(contract.ApproveSupplyRequest(ctx('Org1MSP'), ID, '12'));
    expect(await run(contract.FulfilSupplyRequest(ctx('Org1MSP'), ID, ''))).toMatchObject({ passed: false, failedRule: 'validQuantity' });
    expect(await run(contract.RaisePurchaseNeed(ctx('Org1MSP'), ID))).toMatchObject({ passed: true, request: { status: 'Awaiting Procurement' } });
    expect(await run(contract.FulfilSupplyRequest(ctx('Org1MSP'), ID, 'SHP-2026-0050'))).toMatchObject({ passed: true, request: { status: 'In Fulfilment' } });
  });

  it('finds a request record by its transaction id', async () => {
    const first = '1'.padStart(64, '0');
    expect(JSON.parse(await contract.ReadTransactionRecord(ctx('Org1MSP'), first))).toMatchObject({ docType: 'requestRecord', requestId: ID, operation: 'submit' });
  });
});
