/**
 * Supply Requests — the start of the request-to-receipt loop (GP2).
 *
 * One page, four views, depending on the signed-in role:
 *   Requester (requesting unit)  submits requests and follows their status, up to the receipt of the items
 *   Approver (depot management)  checks the approval rules and approves or rejects
 *   Planner (warehouse)          fulfils approved requests from stock, or records that a purchase is needed
 *   Admin                        sees everything, read-only
 *
 * The data comes from the store (src/context/Store.tsx): in live mode from the API, where every step is a ledger
 * transaction (wethaq-api/src/services/requests.ts); in demo mode from the browser's copy.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Check, CheckCircle2, ClipboardList, Factory, Inbox, PackageCheck, Plus, Send, ShieldCheck, Truck, X, XCircle } from 'lucide-react';import { useStore } from '../context/Store';
import { PARTS, allowanceFor, computeInventory } from '../data/mock';
import { checkRequestPolicy, formatReason, MIN_REASON_LENGTH, REASON_CODES, REQUEST_INTERVAL_DAYS, type ReasonCode } from '../domain/requestPolicy';
import { allowed, date, nf, roleLabel } from '../utils/core';
import type { RequestStatus, SupplyRequest } from '../types';
import type { RequestVerifyResult } from '../api/live';
import { Badge, Button, DataGrid, Drawer, Field, InfoBanner, MiniStat, Modal, Panel, Status, Tabs, type Column } from '../components/UI';
import { NiceSelect } from '../components/NiceSelect';

const partName = (id: string) => PARTS.find(p => p.id === id)?.name ?? id;

/** The five steps of the loop, and the role that does each one. Shown at the top of the page. */
const LOOP = [
  { title: 'Unit requests', who: 'Requester', icon: Send },
  { title: 'Management decides', who: 'Approver', icon: ShieldCheck },
  { title: 'Warehouse fulfils', who: 'Planner', icon: Factory },
  { title: 'Dispatch & transit', who: 'Dispatcher', icon: Truck },
  { title: 'Unit receives', who: 'Receiver', icon: PackageCheck }
] as const;

/** Which step of the loop a request has reached (0-based index into LOOP). */
function loopStep(r: SupplyRequest, shipmentStatus?: string) {
  if (r.status === 'Submitted') return 1;
  if (r.status === 'Approved' || r.status === 'Awaiting Procurement') return 2;
  if (r.status === 'In Fulfilment') return shipmentStatus === 'Received' ? 5 : shipmentStatus && shipmentStatus !== 'Requested' ? 4 : 3;
  return 1; // Rejected: stopped at management
}

/** What the requesting unit reads as the status: the request's own status, or the shipment's once there is one. */
function unitStatus(r: SupplyRequest, shipmentStatus?: string) {
  if (r.status !== 'In Fulfilment') return r.status === 'Submitted' ? 'Waiting for management' : r.status === 'Awaiting Procurement' ? 'Approved · being purchased' : r.status;
  return shipmentStatus === 'Received' ? 'Delivered' : shipmentStatus && shipmentStatus !== 'Requested' ? `Shipment ${shipmentStatus.toLowerCase()}` : 'Being prepared';
}

const FILTERS: { id: string; label: string; statuses: RequestStatus[] }[] = [
  { id: 'all', label: 'All', statuses: [] },
  { id: 'Submitted', label: 'Waiting for management', statuses: ['Submitted'] },
  { id: 'Approved', label: 'Approved', statuses: ['Approved', 'Awaiting Procurement'] },
  { id: 'In Fulfilment', label: 'In fulfilment', statuses: ['In Fulfilment'] },
  { id: 'Rejected', label: 'Rejected', statuses: ['Rejected'] }
];

export default function Requests() {
  const { data, role, live, user, submitSupplyRequest } = useStore();
  const requests = data.requests ?? [];
  const [filter, setFilter] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);

  // The linked shipment's status: from the shipments list (demo mode) or as the API sent it (live mode).
  const shipmentStatus = (r: SupplyRequest) => data.shipments.find(s => s.id === r.shipmentId)?.status ?? r.shipmentStatus;
  const shown = useMemo(() => {
    const f = FILTERS.find(x => x.id === filter)!;
    return f.statuses.length ? requests.filter(r => f.statuses.includes(r.status)) : requests;
  }, [requests, filter]);
  const selected = requests.find(r => r.id === selectedId) ?? null;
  const count = (...s: RequestStatus[]) => requests.filter(r => s.includes(r.status)).length;
  const isUnit = role === 'Requester';

  const columns: Column<SupplyRequest>[] = [
    { key: 'id', label: 'REQUEST', render: r => <div className="record-name"><strong>{r.id}</strong><small>{r.priority === 'Urgent' ? 'Urgent' : 'Routine'}</small></div>, sort: r => r.id },
    { key: 'part', label: 'PART', render: r => <div className="record-name"><strong>{partName(r.partId)}</strong><small>{r.partId}</small></div>, sort: r => r.partId },
    { key: 'qty', label: 'QUANTITY', render: r => <span className="num">{r.approvedQty !== undefined && r.approvedQty !== r.quantity ? `${r.approvedQty} of ${r.quantity}` : r.quantity}</span>, sort: r => r.quantity },
    { key: 'unit', label: 'UNIT', render: r => r.location, sort: r => r.location },
    { key: 'status', label: 'STATUS', render: r => isUnit ? <Status value={unitStatus(r, shipmentStatus(r))} /> : <Status value={r.status} />, sort: r => r.status },
    { key: 'shipment', label: 'SHIPMENT', render: r => r.shipmentId ? <div className="record-name"><strong>{r.shipmentId}</strong><small>{shipmentStatus(r)}</small></div> : '—', sort: r => r.shipmentId ?? '' },
    { key: 'at', label: 'REQUESTED', render: r => date(r.requestedAt), sort: r => r.requestedAt }
  ];

  const subtitle: Record<string, string> = {
    Requester: `Request items for ${user?.location ?? 'your unit'} and follow each request until it is delivered`,
    Approver: 'Check each request against the approval rules, then approve or reject it',
    Planner: 'Fulfil approved requests from the Central Warehouse, or record that the items must be purchased',
    Admin: 'Every supply request and where it is in the loop'
  };

  return <div className="page">
    <div className="page-title-row">
      <div><span className="eyebrow">REQUEST TO RECEIPT / GP2</span><h1>Supply <em>requests</em></h1><p>{subtitle[role] ?? subtitle.Admin}</p></div>
      <div className="page-title-side">
        <Badge tone="olive">{roleLabel(role)}</Badge>
        {allowed(role, 'submitRequest') && <Button onClick={() => setNewOpen(true)}><Plus size={16} /> New request</Button>}
      </div>
    </div>

    {/* P1-14: GP2 requests (quota, FIFO, seven states) live in the Unit and Operations portals; this page keeps the earlier loop's records. */}
    <InfoBanner variant="info">New GP2 requests are made in the <Link to="/portal/unit/login">Unit portal</Link> and decided in the <Link to="/portal/ops/login">Operations portal</Link>. This page shows the earlier request loop.</InfoBanner>

    {/* The loop, with the signed-in role's step highlighted. */}
    <Panel title="The request-to-receipt loop" subtitle="Every step is a transaction on the ledger: nobody can change a request's history afterwards">
      <div className="request-loop">
        {LOOP.map((step, i) => <div key={step.title} className={`request-loop-step ${step.who === role ? 'mine' : ''}`}>
          <span className="request-loop-icon"><step.icon size={18} /></span>
          <strong>{i + 1}. {step.title}</strong>
          <small>{roleLabel(step.who)}</small>
        </div>)}
      </div>
    </Panel>

    <div className="kpi-grid requests-kpis">
      <MiniStat label="Waiting for management" value={count('Submitted')} note="Submitted" icon={<Inbox size={18} />} />
      <MiniStat label="Approved, to fulfil" value={count('Approved', 'Awaiting Procurement')} note={`${count('Awaiting Procurement')} awaiting procurement`} icon={<CheckCircle2 size={18} />} />
      <MiniStat label="In fulfilment" value={count('In Fulfilment')} note="Shipment created" icon={<Truck size={18} />} />
      <MiniStat label="Rejected" value={count('Rejected')} note="With a written reason" icon={<XCircle size={18} />} />
    </div>

    <Tabs value={filter} onChange={setFilter} items={FILTERS.map(f => ({ id: f.id, label: f.label, count: f.statuses.length ? count(...f.statuses) : requests.length }))} />
    <Panel className="no-padding">
      <DataGrid rows={shown} columns={columns} keyOf={r => r.id} onRow={r => setSelectedId(r.id)} exportName="wethaq-supply-requests" />
    </Panel>

    <NewRequest open={newOpen} onClose={() => setNewOpen(false)} submit={submitSupplyRequest} location={user?.location ?? 'Deployment Site'} live={live} />
    <Drawer open={!!selected} onClose={() => setSelectedId(null)} title={selected?.id ?? ''} eyebrow="SUPPLY REQUEST">
      {selected && <RequestDetail request={selected} shipmentStatus={shipmentStatus(selected)} all={requests} />}
    </Drawer>
  </div>;
}

/** Step 1 — the requesting unit's form. */
function NewRequest({ open, onClose, submit, location, live }: { open: boolean; onClose: () => void; submit: ReturnType<typeof useStore>['submitSupplyRequest']; location: string; live: boolean }) {
  const [partId, setPartId] = useState(PARTS[2].id);
  const [qty, setQty] = useState(5);
  const [priority, setPriority] = useState<'Routine' | 'Urgent'>('Routine');
  const [reasonCode, setReasonCode] = useState<ReasonCode>('DAMAGED');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const part = PARTS.find(p => p.id === partId)!;
  const send = async () => {
    setBusy(true); setError('');
    const problem = await submit({ partId, qty, priority, reason: formatReason(reasonCode, reason) });
    setBusy(false);
    if (problem) { setError(problem); return; }
    setReason(''); onClose();
  };
  return <Modal open={open} onClose={onClose} title="New supply request" description={`Delivered to ${location}. Management checks it against the approval rules.`}
    footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={send}>{live ? 'Submit to ledger' : 'Submit (simulated)'} <Send size={15} /></Button></>}>
    <div className="modal-fields">
      <Field label="Part"><NiceSelect value={partId} onChange={e => setPartId(e.target.value)}>{PARTS.map(p => <option key={p.id} value={p.id}>{p.id} · {p.name}</option>)}</NiceSelect></Field>
      <Field label="Quantity" hint={`${part.criticality} part: at most the unit's allowance for this part`}><input type="number" min={1} step={1} value={qty} onChange={e => setQty(Number(e.target.value))} /></Field>
      <Field label="Priority"><NiceSelect value={priority} onChange={e => setPriority(e.target.value as 'Routine' | 'Urgent')}><option value="Routine">Routine</option><option value="Urgent">Urgent</option></NiceSelect></Field>
      <Field label="Reason"><NiceSelect value={reasonCode} onChange={e => setReasonCode(e.target.value as ReasonCode)}>{(Object.keys(REASON_CODES) as ReasonCode[]).map(code => <option key={code} value={code}>{REASON_CODES[code]}</option>)}</NiceSelect></Field>
      <Field label="Details" hint={`At least ${MIN_REASON_LENGTH} characters. The reason and its details are fingerprinted (SHA-256) on the ledger.`}><textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="Why does the unit need these items?" /></Field>
      {error && <InfoBanner variant="warning">{error}</InfoBanner>}
    </div>
  </Modal>;
}

/** The drawer: details, timeline, the rules, and the action for the signed-in role. */
function RequestDetail({ request: r, shipmentStatus, all }: { request: SupplyRequest; shipmentStatus?: string; all: SupplyRequest[] }) {
  const { role, live, data, decideSupplyRequest, fulfilSupplyRequest, verifySupplyRequest } = useStore();
  const [qty, setQty] = useState(r.approvedQty ?? r.quantity);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [verify, setVerify] = useState<RequestVerifyResult | null>(null);

  const part = PARTS.find(p => p.id === r.partId);
  // The API sends the rules and the stock for management and the warehouse; demo mode works them out here.
  const policy = r.policy && qty === (r.approvedQty ?? r.quantity) ? r.policy : checkRequestPolicy(r, part?.criticality ?? 'Standard', all, qty, r.maxQuantity !== undefined ? r.maxQuantity : allowanceFor(r.location, r.partId));
  const warnings = policy.rules.filter(rule => !rule.passed && rule.severity === 'warning').length;
  const stock = r.centralStock ?? (data.inventory ?? computeInventory(data.shipments)).find(i => i.partId === r.partId && i.location === 'Central Warehouse')?.onHand ?? 0;
  const needed = r.approvedQty ?? r.quantity;
  const step = loopStep(r, shipmentStatus);

  const run = async (name: string, action: () => Promise<string | null>) => {
    setBusy(name); setError('');
    const problem = await action();
    setBusy('');
    if (problem) setError(problem);
  };

  return <div className="drawer-body">
    <div className="drawer-intro"><Status value={r.status} /><span>{r.partId} · {partName(r.partId)} · {r.priority}</span></div>
    <div className="detail-kpis">
      <div><span>Requested</span><strong>{r.quantity}</strong></div>
      <div><span>Approved</span><strong>{r.approvedQty ?? '—'}</strong></div>
      {role !== 'Requester' && <div><span>Central stock</span><strong>{nf(stock)}</strong></div>}
    </div>

    <div className="detail-section"><h4>Where it is in the loop</h4>
      <div className="journey">{LOOP.map((s, i) => {
        const done = r.status === 'Rejected' ? i === 0 : i < step;
        const stopped = r.status === 'Rejected' && i === 1;
        return <div key={s.title} className={`journey-step ${done ? 'complete' : 'pending'} ${i === step && r.status !== 'Rejected' ? 'current' : ''}`}>
          <div className="journey-node">{stopped ? <X size={15} /> : done ? <Check size={15} /> : i + 1}</div>
          <div><strong>{stopped ? 'Rejected by management' : s.title}</strong><small>{roleLabel(s.who)}</small></div>
        </div>;
      })}</div>
    </div>

    <div className="detail-section"><h4>Request</h4><div className="detail-grid">
      {[['Unit', r.location], ['Requested by', r.requestedBy], ['Requested at', date(r.requestedAt)], ['Reason', r.reason],
        ['Decided by', r.decidedBy ?? '—'], ['Decision note', r.decisionNote ?? '—']].map(([k, v]) => <div key={k}><span>{k}</span><strong>{v}</strong></div>)}
    </div></div>

    {r.shipmentId && <div className="detail-section"><h4>Shipment <span>{shipmentStatus}</span></h4>
      <p>The items travel as <strong>{r.shipmentId}</strong>, through dispatch, transit and receipt.</p>
      <Link className="text-link" to={`/shipments?search=${r.shipmentId}`}>Open the shipment <ArrowRight size={14} /></Link>
    </div>}

    {/* Management's rules: shown to everyone except the unit. */}
    {role !== 'Requester' && <div className="detail-section"><h4>Approval rules <span>{!policy.passed ? 'Not met' : warnings > 0 ? 'Met, with warnings' : 'All met'}</span></h4>
      <div className="validation-list">{policy.rules.map(rule => <div key={rule.key} className={`validation-item ${rule.passed ? 'passed' : rule.severity === 'warning' ? 'warning' : 'failed'}`}>
        <span className="rule-icon">{rule.passed ? <Check size={16} /> : rule.severity === 'warning' ? <AlertTriangle size={16} /> : <X size={16} />}</span>
        <span><strong>{rule.label}</strong><small>{rule.detail}</small></span>
      </div>)}</div>
      <small className="muted">Rules in src/domain/requestPolicy.ts: a whole quantity within the unit's allowance, one request per part every {REQUEST_INTERVAL_DAYS} days (a warning), an approved reason with details, and a part on the unit's list within its allowance.</small>
    </div>}

    {/* Step 2 — management. */}
    {role === 'Approver' && r.status === 'Submitted' && <div className="detail-section"><h4>Decision</h4>
      <div className="modal-fields">
        <Field label="Approved quantity" hint="You may approve less than was requested"><input type="number" min={1} max={r.quantity} step={1} value={qty} onChange={e => setQty(Number(e.target.value))} /></Field>
        <Field label="Note" hint="Required for a rejection; the unit sees it"><textarea rows={2} value={note} onChange={e => setNote(e.target.value)} /></Field>
      </div>
      {!policy.passed && <InfoBanner variant="warning">This request does not meet the approval rules. It can only be rejected.</InfoBanner>}
      <div className="drawer-actions">
        <Button disabled={!policy.passed} loading={busy === 'approve'} onClick={() => run('approve', () => decideSupplyRequest(r.id, 'approve', qty, note))}>Approve <Check size={15} /></Button>
        <Button variant="danger" loading={busy === 'reject'} onClick={() => run('reject', () => decideSupplyRequest(r.id, 'reject', qty, note))}>Reject <X size={15} /></Button>
      </div>
    </div>}

    {/* Step 3 — the warehouse. */}
    {role === 'Planner' && (r.status === 'Approved' || r.status === 'Awaiting Procurement') && <div className="detail-section"><h4>Fulfilment</h4>
      <InfoBanner variant={stock >= needed ? 'success' : 'warning'}>{stock >= needed ? `The Central Warehouse has ${stock}; ${needed} will be shipped to ${r.location}.` : `The Central Warehouse has ${stock}; ${needed} are needed. The items must be purchased first.`}</InfoBanner>
      <div className="drawer-actions">
        <Button disabled={stock < needed} loading={busy === 'fulfil'} onClick={() => run('fulfil', () => fulfilSupplyRequest(r.id, 'fulfil'))}>Create shipment <Truck size={15} /></Button>
        {r.status === 'Approved' && <Button variant="secondary" loading={busy === 'purchase'} onClick={() => run('purchase', () => fulfilSupplyRequest(r.id, 'needPurchase'))}>Record purchase need <ClipboardList size={15} /></Button>}
      </div>
    </div>}

    {error && <InfoBanner variant="warning">{error}</InfoBanner>}

    <div className="detail-section"><h4>Timeline <span>{live ? 'Ledger transactions' : 'Simulated'}</span></h4>
      <div className="journey">{r.events.map((e, i) => <div key={i} className="journey-step complete">
        <div className="journey-node"><Check size={15} /></div>
        <div><strong>{e.status}</strong><span>{date(e.time)}</span><small>{e.actor}{e.note ? ` · ${e.note}` : ''}</small>{e.txId && <small className="mono">{e.txId}</small>}</div>
      </div>)}</div>
    </div>

    {/* Anyone can check the request against the ledger. */}
    <div className="detail-section"><h4>Ledger verification</h4>
      <Button variant="secondary" size="sm" loading={busy === 'verify'} onClick={async () => { setBusy('verify'); try { setVerify(await verifySupplyRequest(r.id)); } catch (e) { setError(e instanceof Error ? e.message : 'Verification failed'); } setBusy(''); }}><ShieldCheck size={15} /> Verify against ledger</Button>
      {verify && <InfoBanner variant={verify.match ? 'success' : 'warning'}>{verify.match ? `Matches the ledger: status, quantities, shipment and the fingerprint of the written reason (${verify.history?.length ?? 0} transactions).` : verify.differences.join(' · ')}</InfoBanner>}
    </div>
  </div>;
}
