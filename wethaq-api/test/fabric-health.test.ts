/**
 * Readiness on Fabric (KB-13): one missing part of the write path is enough for "not ready", and an orderer that does
 * not answer is reported within the time limit. The full check against stopped containers needs a Fabric network:
 * docs/gp2/evidence/readiness-and-transport-20261230/.
 */
import { createServer, type Server } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { rootCertificates } from 'node:tls';
import { checkOrderer, gatewayRouteCheck, healthDetail } from '../src/ledger/fabric.js';

const names = ['peer0.org1', 'peer0.org2', 'orderer'];

describe('healthDetail', () => {
  it('is ready when both peers and the orderer answer', () => {
    expect(healthDetail(names.map(name => ({ name })), 'ready')).toEqual({ ok: true, detail: 'ready' });
  });
  it.each(names)('is not ready when %s does not answer, and names it', down => {
    const h = healthDetail(names.map(name => (name === down ? { name, error: 'UNAVAILABLE' } : { name })), 'ready');
    expect(h.ok).toBe(false);
    expect(h.detail).toBe(`Writes cannot complete. Not available: ${down} (UNAVAILABLE)`);
  });
});

describe('gatewayRouteCheck', () => {
  it('asks the gateway of peer0.org1 for an answer from Org2, the route that writes use', async () => {
    const calls: unknown[][] = [];
    await gatewayRouteCheck({ evaluate: async (...args: unknown[]) => { calls.push(args); return new Uint8Array(); } });
    expect(calls).toEqual([['GetHistory', { arguments: ['SHP-HEALTH-CHECK'], endorsingOrganizations: ['Org2MSP'] }]]);
  });
  it('fails while the gateway does not reach peer0.org2, also when that peer answers directly', async () => {
    await expect(gatewayRouteCheck({ evaluate: async () => { throw new Error('no peers available to evaluate'); } })).rejects.toThrow('no peers available');
  });
});

describe('checkOrderer', () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>(done => (server ? server.close(() => done()) : done())));
  const ca = async () => { const f = path.join(await mkdtemp(path.join(tmpdir(), 'orderer-')), 'ca.crt'); await writeFile(f, rootCertificates[0]); return f; };
  const listen = () => new Promise<number>(resolve => {
    server = createServer(socket => socket.on('error', () => undefined).resume()).listen(0, '127.0.0.1', () => resolve((server!.address() as { port: number }).port));
  });

  it('fails when nothing listens', async () => {
    const port = await listen();
    await new Promise(done => server!.close(done)); server = undefined;
    await expect(checkOrderer(`127.0.0.1:${port}`, await ca(), 400)).rejects.toThrow();
  });
  it('fails within the limit when the port is open but nobody answers', async () => {
    const started = Date.now();
    await expect(checkOrderer(`127.0.0.1:${await listen()}`, await ca(), 400)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(3_000);
  });
  it('leaves no connection open after the limit', async () => {
    const port = await listen();
    await expect(checkOrderer(`127.0.0.1:${port}`, await ca(), 200)).rejects.toThrow(/no answer/);
    await expect.poll(() => new Promise(resolve => server!.getConnections((_e, n) => resolve(n)))).toBe(0);
  });
  it('fails when the TLS certificate of the orderer is missing', async () => {
    await expect(checkOrderer('127.0.0.1:1', '/nonexistent/ca.crt', 400)).rejects.toThrow(/ENOENT/);
  });
});
