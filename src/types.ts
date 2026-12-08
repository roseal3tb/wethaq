/** Requester = a unit that asks the depot for items; Approver = depot management (GP2, the request-to-receipt loop). */
export type Role = 'Planner' | 'Dispatcher' | 'Receiver' | 'Admin' | 'Requester' | 'Approver';
export type DemandClass = 'Smooth' | 'Erratic' | 'Intermittent' | 'Lumpy';
export type Location = 'Central Warehouse' | 'Distribution Center' | 'Deployment Site';
/** Partially Received, Cancelled and Returned exist in live mode only (chaincode version 2); demo mode never produces them. */
export type ShipmentStatus = 'Requested' | 'Dispatched' | 'In Transit' | 'Received' | 'Partially Received' | 'Cancelled' | 'Returned';
export type TxType = 'DISPATCH' | 'STATUS_CHANGE' | 'RECEIPT' | 'ATTEMPT' | 'PARTIAL_RECEIPT' | 'CANCELLATION' | 'RETURN'
  | 'SUPPLY_REQUEST' | 'REQUEST_APPROVAL' | 'REQUEST_REJECTION' | 'PURCHASE_NEED' | 'REQUEST_FULFILMENT';
export type TxStatus = 'Committed' | 'Rejected';
/** receivePartial, cancel and return are live-mode operations (chaincode version 2). */
export type Operation = 'dispatch' | 'transit' | 'receive' | 'receivePartial' | 'cancel' | 'return';
export interface Part { id: string; name: string; demandClass: DemandClass; criticality: 'Critical' | 'Standard'; unit: string; }
export interface Inventory { id: string; partId: string; location: Location; onHand: number; inTransit: number; monthlyDemand: number; leadDays: number; safetyStock: number; reorderPoint: number; leadDemand: number; daysCover: number; status: 'Healthy' | 'Watch' | 'Below reorder point' | 'Stockout risk'; recommended: number; }
export interface Event { status: ShipmentStatus; time: string; actor: string; org: string; txId?: string; note?: string; }
export interface Shipment { id: string; partId: string; quantity: number; dispatchedQty?: number; receivedQty?: number; returnedQty?: number; from: Location | 'Supplier'; to: Location; status: ShipmentStatus; requestedBy: string; requestedAt: string; forecastMonth: string; note: string; expectedAt: string; recommendationId?: string; createdInSession?: boolean; events: Event[]; /** Live mode: whether the ledger has confirmed the request */ ledgerState?: 'pending' | 'confirmed' | 'failed'; lastTxId?: string; }
export interface Transaction { id: string; type: TxType; shipmentId: string; partId: string; quantity: number; org: string; user: string; timestamp: string; block?: number; hash: string; status: TxStatus; reason?: string; failedRule?: string; fromStatus?: ShipmentStatus; toStatus?: ShipmentStatus; }
export interface Alert { id: string; severity: 'Critical' | 'High' | 'Medium' | 'Low'; type: 'Shortage' | 'Discrepancy' | 'Delay' | 'Rejected attempt' | 'Ledger sync' | 'Pending transaction'; title: string; detail: string; partId?: string; shipmentId?: string; at: string; acknowledged: boolean; resolutionNote?: string; resolvedBy?: string; }
export interface DemoUser { id: string; name: string; email: string; role: Role; org: string; active: boolean; lastSeen: string; /** Live mode only: the account still has a temporary password */ mustChangePassword?: boolean; passwordExpiresAt?: string | null; /** Requesters: where the unit receives its items */ location?: Location; }
export interface AppData { shipments: Shipment[]; transactions: Transaction[]; alerts: Alert[]; users: DemoUser[]; /** Live mode only: inventory positions computed by the API */ inventory?: Inventory[]; /** Supply requests (GP2); older saved demo sessions have none */ requests?: SupplyRequest[]; }

/** GP2 — the request-to-receipt loop. A unit requests, management approves or rejects, the warehouse fulfils. */
export type RequestStatus = 'Submitted' | 'Approved' | 'Rejected' | 'Awaiting Procurement' | 'In Fulfilment';
export interface PolicyRule { key: string; label: string; passed: boolean; detail: string; severity: 'blocking' | 'warning'; }
export interface RequestEvent { status: RequestStatus; time: string; actor: string; txId?: string; note?: string; }
export interface SupplyRequest {
  id: string; partId: string; quantity: number; approvedQty?: number; location: Location; priority: 'Routine' | 'Urgent'; reason: string;
  status: RequestStatus; requestedBy: string; requestedAt: string; decidedBy?: string; decidedAt?: string; decisionNote?: string;
  /** The shipment that fulfils the request, and its status */
  shipmentId?: string; shipmentStatus?: ShipmentStatus; lastTxId?: string;
  /** Management's approval rules (not sent to the requesting unit) */
  policy?: { passed: boolean; rules: PolicyRule[] };
  /** The most the unit may request of this part (null: not authorized); sent to management only */
  maxQuantity?: number | null;
  /** Units of the part in the Central Warehouse (not sent to the requesting unit) */
  centralStock?: number;
  events: RequestEvent[];
}
export type Rule = { key: string; label: string; passed: boolean; detail: string; };
export interface CheckResult { passed: boolean; rules: Rule[]; failure?: string; /** Live mode: submitted, but the ledger has not confirmed it yet */ pending?: boolean; }
