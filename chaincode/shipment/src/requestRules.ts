/**
 * Supply request rules (chaincode version 3, GP2).
 *
 * A supply request is the start of the loop: a requesting unit asks the depot for items, depot management
 * approves or rejects it, and the warehouse either fulfils it from stock (a shipment is created and linked to
 * the request) or records that the items must be purchased first.
 *
 *   submit        Org2 (the requesting side)  new request                      -> Submitted
 *   approve       Org1 (depot management)     from Submitted                   -> Approved
 *   reject        Org1 (depot management)     from Submitted                   -> Rejected
 *   needPurchase  Org1 (warehouse)            from Approved                    -> Awaiting Procurement
 *   fulfil        Org1 (warehouse)            from Approved or Awaiting Procurement -> In Fulfilment
 *
 * Like rules.ts, this module has no Fabric dependency: the same checks run in the chaincode, in the API's local
 * development ledger and in the unit tests. Every attempt is written to the ledger, accepted or rejected, so a
 * request's history can never be changed afterwards.
 *
 * Only limited data goes on the ledger: identifiers, quantities, status and the SHA-256 hash of the written
 * reason. The reason itself stays in PostgreSQL; the hash proves later that nobody changed it.
 */
export type RequestOperation = 'submit' | 'approve' | 'reject' | 'needPurchase' | 'fulfil';
export type RequestStatus = 'Submitted' | 'Approved' | 'Rejected' | 'Awaiting Procurement' | 'In Fulfilment';
export const REQUEST_OPERATIONS: RequestOperation[] = ['submit', 'approve', 'reject', 'needPurchase', 'fulfil'];
export const REQUEST_STATUSES: RequestStatus[] = ['Submitted', 'Approved', 'Rejected', 'Awaiting Procurement', 'In Fulfilment'];

/** Which organization may submit each operation. */
export const REQUEST_MSP: Record<RequestOperation, 'Org1MSP' | 'Org2MSP'> = {
  submit: 'Org2MSP', approve: 'Org1MSP', reject: 'Org1MSP', needPurchase: 'Org1MSP', fulfil: 'Org1MSP'
};

/** The status each operation leads to. */
export const REQUEST_NEXT: Record<RequestOperation, RequestStatus> = {
  submit: 'Submitted', approve: 'Approved', reject: 'Rejected', needPurchase: 'Awaiting Procurement', fulfil: 'In Fulfilment'
};

/** The statuses each operation is allowed from (submit creates the request, so it has none). */
export const REQUEST_ALLOWED_FROM: Record<RequestOperation, RequestStatus[]> = {
  submit: [], approve: ['Submitted'], reject: ['Submitted'], needPurchase: ['Approved'], fulfil: ['Approved', 'Awaiting Procurement']
};

/** The request state kept on the ledger. */
export interface LedgerRequest {
  docType: 'supplyRequest';
  requestId: string;
  partId: string;
  requestedQty: number;
  approvedQty?: number;
  /** SHA-256 of the requester's written reason. */
  reasonHash: string;
  /** SHA-256 of management's rejection reason. */
  decisionHash?: string;
  /** The shipment that fulfils the request. */
  linkedShipmentId?: string;
  status: RequestStatus;
  updatedAt: string;
  lastTxId: string;
}

/** What one operation carries. */
export interface RequestInput {
  /** submit: the part; ignored otherwise. */
  partId?: string;
  /** submit: the requested quantity; approve: the approved quantity; 0 for the others. */
  qty: number;
  /** submit: hash of the reason; reject: hash of the rejection reason. */
  textHash?: string;
  /** fulfil: the shipment created for the request. */
  shipmentId?: string;
}

export type RequestRuleKey = 'authorizedOrg' | 'validReference' | 'validQuantity' | 'validTransition' | 'reasonGiven';
export interface RequestRuleResult { key: RequestRuleKey; label: string; passed: boolean; detail: string; }
export interface RequestRuleCheck { passed: boolean; rules: RequestRuleResult[]; failedRule?: RequestRuleKey; failure?: string; reason?: string; }

export const REQUEST_RULE_LABELS: Record<RequestRuleKey, string> = {
  authorizedOrg: 'Authorized organization', validReference: 'Valid request reference', validQuantity: 'Valid quantity',
  validTransition: 'Valid status transition', reasonGiven: 'Written reason recorded'
};
/** The first failing rule in this order is the one reported. */
export const REQUEST_RULE_PRIORITY: RequestRuleKey[] = ['authorizedOrg', 'validReference', 'validTransition', 'validQuantity', 'reasonGiven'];

const ORG_LABEL: Record<string, string> = { Org1MSP: 'Org1 (Depot)', Org2MSP: 'Org2 (Requesting units)' };
const HASH = /^[0-9a-f]{64}$/;
const SHIPMENT_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Checks the five rules for one operation on one request (current is null when the request does not exist yet). */
export function checkRequestRules(operation: RequestOperation, current: LedgerRequest | null | undefined, input: RequestInput, submitter: string): RequestRuleCheck {
  const required = REQUEST_MSP[operation];
  const authorized = submitter === required;

  // A new request must not exist yet; every other operation needs an existing request.
  const exists = !!current;
  const validReference = operation === 'submit' ? !exists : exists;

  const validTransition = operation === 'submit' ? !exists : exists && REQUEST_ALLOWED_FROM[operation].includes(current!.status);

  let validQty = true;
  let qtyDetail = 'No quantity for this operation';
  if (operation === 'submit') {
    validQty = Number.isInteger(input.qty) && input.qty > 0 && input.qty <= 100000;
    qtyDetail = 'The requested quantity must be a whole number from 1 to 100,000';
  }
  if (operation === 'approve') {
    const max = current?.requestedQty ?? 0;
    validQty = Number.isInteger(input.qty) && input.qty > 0 && input.qty <= max;
    qtyDetail = `The approved quantity must be a whole number from 1 to the ${max} requested`;
  }
  if (operation === 'fulfil') {
    validQty = !!input.shipmentId && SHIPMENT_ID.test(input.shipmentId);
    qtyDetail = validQty ? 'Linked to a shipment' : 'A fulfilment must name the shipment that carries the items';
  }

  // A request and a rejection must carry a written reason (its hash).
  const needsReason = operation === 'submit' || operation === 'reject';
  const reasonGiven = !needsReason || (!!input.textHash && HASH.test(input.textHash));

  const rules: RequestRuleResult[] = [
    { key: 'authorizedOrg', label: REQUEST_RULE_LABELS.authorizedOrg, passed: authorized, detail: authorized ? `Submitted by ${ORG_LABEL[required]}` : `Requires ${ORG_LABEL[required]}; submitted by ${ORG_LABEL[submitter] ?? submitter}` },
    { key: 'validReference', label: REQUEST_RULE_LABELS.validReference, passed: validReference, detail: validReference ? (operation === 'submit' ? 'New request reference' : 'Request found on the ledger') : (operation === 'submit' ? 'This request reference already exists' : 'Request not found on the ledger') },
    { key: 'validTransition', label: REQUEST_RULE_LABELS.validTransition, passed: validTransition, detail: validTransition ? 'Transition permitted' : `${REQUEST_NEXT[operation]} is not permitted from ${current?.status ?? 'an unknown state'}` },
    { key: 'validQuantity', label: REQUEST_RULE_LABELS.validQuantity, passed: validQty, detail: qtyDetail },
    { key: 'reasonGiven', label: REQUEST_RULE_LABELS.reasonGiven, passed: reasonGiven, detail: needsReason ? (reasonGiven ? 'Reason hash recorded' : 'A written reason is required') : 'No reason needed' }
  ];
  const first = REQUEST_RULE_PRIORITY.map(k => rules.find(r => r.key === k && !r.passed)).find(Boolean);
  return first ? { passed: false, rules, failedRule: first.key, failure: first.label, reason: first.detail } : { passed: true, rules };
}

/** The new ledger state after an accepted operation. */
export function applyRequestOperation(requestId: string, current: LedgerRequest | null | undefined, operation: RequestOperation, input: RequestInput, txId: string, at: string): LedgerRequest {
  if (operation === 'submit') {
    return { docType: 'supplyRequest', requestId, partId: input.partId ?? 'N/A', requestedQty: input.qty, reasonHash: input.textHash ?? '', status: 'Submitted', updatedAt: at, lastTxId: txId };
  }
  const base = current!;
  return {
    ...base,
    status: REQUEST_NEXT[operation],
    approvedQty: operation === 'approve' ? input.qty : base.approvedQty,
    decisionHash: operation === 'reject' ? input.textHash : base.decisionHash,
    linkedShipmentId: operation === 'fulfil' ? input.shipmentId : base.linkedShipmentId,
    updatedAt: at,
    lastTxId: txId
  };
}

/** One record per attempt (accepted or rejected), like the shipment records. */
export interface LedgerRequestRecord {
  docType: 'requestRecord';
  txId: string;
  requestId: string;
  partId: string;
  operation: RequestOperation;
  quantity: number;
  org: string;
  fromStatus?: RequestStatus;
  toStatus?: RequestStatus;
  linkedShipmentId?: string;
  status: 'Committed' | 'Rejected';
  failedRule?: RequestRuleKey;
  reason?: string;
  timestamp: string;
}

/** Builds the record and the new state for one attempt. Used by the chaincode and by the local ledger. */
export function runRequestOperation(requestId: string, current: LedgerRequest | null | undefined, operation: RequestOperation, input: RequestInput, submitter: string, txId: string, at: string) {
  const check = checkRequestRules(operation, current, input, submitter);
  const record: LedgerRequestRecord = {
    docType: 'requestRecord', txId, requestId, partId: current?.partId ?? input.partId ?? 'N/A', operation,
    quantity: operation === 'submit' || operation === 'approve' ? (Number.isFinite(input.qty) ? input.qty : 0) : current?.approvedQty ?? current?.requestedQty ?? 0,
    org: submitter, fromStatus: current?.status, toStatus: check.passed ? REQUEST_NEXT[operation] : undefined,
    linkedShipmentId: operation === 'fulfil' ? input.shipmentId : undefined,
    status: check.passed ? 'Committed' : 'Rejected', failedRule: check.failedRule, reason: check.reason, timestamp: at
  };
  const request = check.passed ? applyRequestOperation(requestId, current, operation, input, txId, at) : current ?? undefined;
  return { check, record, request };
}
