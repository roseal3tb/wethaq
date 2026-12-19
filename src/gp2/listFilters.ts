/** Presentation-only classifications: the underlying ledger and FIFO order are unchanged. */
import type { RequestView, ShipmentRow } from './requests';
import type { NeedRow, PoView, InboundShipment, DiscrepancyRow } from './procurement';
import type { Assignment, UnitShipment } from './delivery';

export const requestClosed = (r: Pick<RequestView, 'status'>) => r.status.startsWith('Closed') || ['Rejected', 'Cancelled'].includes(r.status);
export const needClosed = (r: Pick<NeedRow, 'status'>) => r.status.startsWith('Closed') || r.status === 'Rejected';
export const orderClosed = (r: Pick<PoView, 'open'>) => r.open === 0;
export const shipmentClosed = (r: Pick<ShipmentRow | UnitShipment | InboundShipment, 'awaiting' | 'status'>) => r.awaiting === null ? ['Received', 'Cancelled', 'Returned'].includes(r.status) : r.awaiting === 0;
export const discrepancyClosed = (r: Pick<DiscrepancyRow, 'open'>) => r.open === 0;
export const assignmentClosed = (r: Pick<Assignment, 'received' | 'deliveryConfirmed'>) => r.received || r.deliveryConfirmed;

export const openClosed = <T,>(closed: (row: T) => boolean) => ({ Open: (row: T) => !closed(row), Closed: closed, All: () => true });
export const requestFilters = { All: () => true, Open: (r: RequestView) => !requestClosed(r), 'Waiting for decision': (r: RequestView) => r.status === 'Submitted' || !!r.pendingAction, Closed: requestClosed };

export type ListOrder = 'Newest' | 'Oldest' | 'FIFO' | 'A–Z' | 'Z–A';
export interface ListOptions<T> {
  search: (row: T) => (string | null | undefined)[];
  orderBy: (row: T) => string | number | null;
  filters?: Record<string, (row: T) => boolean>;
  initialFilter?: string;
  orders?: ListOrder[];
  initialOrder?: ListOrder;
  include?: (row: T) => boolean;
}
export function filterList<T>(rows: readonly T[], options: ListOptions<T>, query: string, filter: string, order: ListOrder): T[] {
  const q = query.trim().toLowerCase();
  const items = rows.filter(r => (!options.include || options.include(r)) && (!options.filters?.[filter] || options.filters[filter](r)) && (!q || options.search(r).filter(Boolean).join(' ').toLowerCase().includes(q)));
  if (order === 'FIFO') return items;
  const direction = order === 'Newest' || order === 'Z–A' ? -1 : 1;
  return items.sort((a,b) => {
    const x = options.orderBy(a), y = options.orderBy(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return direction * (typeof x === 'number' && typeof y === 'number' ? x-y : String(x).localeCompare(String(y), undefined, { numeric: true }));
  });
}
export const truncationNote = (count: number) => `Showing ${count} loaded records. The search may not include older records.`;
