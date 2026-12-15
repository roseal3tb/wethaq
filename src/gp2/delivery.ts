/**
 * Phase 04 data for the portals: carriers and assignment (W-04), the unit's shipments, receipts and discrepancies
 * (U-05..U-07), the carrier's assignments (D-01, D-02) and settlement (M-08). API Design V1.1 §3.1, §3.2, §3.4.
 * The chaincode decides; these helpers only say what the forms may offer now.
 */
import { call } from './api';
import type { Portal } from './operation';
import type { DiscrepancyRow, SerialTrace } from './procurement';

export interface TransportEvent { event: string; at: string; effect: boolean; note?: boolean }
export interface UnitShipment {
  shipmentId: string; requestId: string; partId: string; partName: string; serialized: boolean; from: string; to: string; toName: string | null;
  shipped: number; accepted: number; rejected: number; shortDeclared: number; awaiting: number; status: string; carrierId: string | null; carrierName: string | null;
  carrierAccepted: boolean; deliveryConfirmedByCarrier: boolean; transport: TransportEvent[]; dispatchedAt: string;
}
export interface UnitShipmentDetail extends UnitShipment {
  serials: SerialTrace[]; nextReceiptNo: number; receivable: boolean;
  receipts: { receiptNo: number; accepted: number; damaged: number; shortage: number; mismatch: number; final: boolean; discrepancyIds: string[]; receivedBy: string | null; receivedAt: string }[];
}
export interface Assignment {
  shipmentId: string; partId: string; partName: string; from: string; to: string; toName: string | null; qty: number; status: string; accepted: boolean;
  deliveryConfirmed: boolean; received: boolean; events: TransportEvent[]; dispatchedAt: string; next: string | null;
}
export interface Carrier { carrierId: string; name: string; active: boolean }

const get = <T,>(portal: Portal, path: string) => call<T>(portal, path).then(r => r.body);
const e = encodeURIComponent;
export const deliveryApi = {
  carriers: () => get<{ items: Carrier[] }>('ops', '/ops/carriers').then(r => r.items),
  unitShipments: () => get<{ items: UnitShipment[] }>('unit', '/unit/shipments').then(r => r.items),
  unitShipment: (id: string) => get<UnitShipmentDetail>('unit', `/unit/shipments/${e(id)}`),
  unitDiscrepancies: () => get<{ items: DiscrepancyRow[] }>('unit', '/unit/discrepancies').then(r => r.items),
  assignments: () => get<{ items: Assignment[] }>('delivery', '/delivery/assignments').then(r => r.items),
  assignment: (id: string) => get<Assignment>('delivery', `/delivery/assignments/${e(id)}`)
};

export const TRANSPORT_LABEL: Record<string, string> = { PickedUp: 'Picked up', InTransit: 'In transit', Delivered: 'Delivered', Issue: 'Issue reported' };

/** W-04: the warehouse may (re)assign a carrier while the shipment is Created, or Assigned and not yet accepted (CC-19). */
export const canAssign = (s: { status: string; carrierAccepted?: boolean; direction?: string }) =>
  s.direction !== 'inbound' && (s.status === 'Created' || (s.status === 'Assigned' && !s.carrierAccepted));

/** M-08: what Management may settle now (CC-25): only what is still waiting for stock. */
export function settleProblems(input: { qty: number; unallocated: number; reason: string; minChars: number }) {
  const p: string[] = [];
  if (!Number.isInteger(input.qty) || input.qty < 1) p.push('Enter a whole quantity of at least 1.');
  else if (input.qty > input.unallocated) p.push(`Only ${input.unallocated} is still waiting for stock on this request.`);
  if (input.reason.trim().length < input.minChars) p.push(`Write a reason of at least ${input.minChars} characters.`);
  return p;
}
