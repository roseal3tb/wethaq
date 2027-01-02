# Generates openapi.json (OpenAPI 3) for the Wethaq API. Run: python3 scripts/openapi.py
# test/sync.test.ts fails if a route registered by the app is missing from the document.
import json
ref=lambda n:{"$ref":f"#/components/schemas/{n}"}
def resp(desc, schema=None):
    r={"description":desc}
    if schema: r["content"]={"application/json":{"schema":schema}}
    return r
err=resp("Error",ref("Error"))
auth=[{"bearerAuth":[]}]
idem={"name":"Idempotency-Key","in":"header","required":False,"schema":{"type":"string","pattern":"^[A-Za-z0-9._:-]{8,128}$"},"description":"Repeating a request with the same key returns the stored result instead of submitting again."}
sid={"name":"id","in":"path","required":True,"schema":{"type":"string","pattern":"^[A-Za-z0-9-]{1,64}$"}}
ledger_responses={"200":resp("Case A: committed and accepted by the chaincode",ref("LedgerResult")),
 "202":resp("Case C (unknown): submitted, the ledger has not confirmed it yet; applied automatically later",ref("Pending")),
 "409":resp("Conflict: invalidated by the peers (for example MVCC), or the shipment's registration is still pending",ref("Error")),
 "422":resp("Case B: rejected by the chaincode (recorded on the ledger) or by the application role check (off-chain)",ref("LedgerResult")),
 "502":resp("Case C (definite): the peers did not endorse it; nothing was recorded",ref("Error")),
 "503":resp("Case C (definite): the ledger is not reachable; nothing was recorded",ref("Error")),
 "401":err,"403":err}
def op(summary, tag, responses, secured=True, params=None, body=None, desc=None):
    o={"summary":summary,"tags":[tag],"responses":responses}
    if desc: o["description"]=desc
    if secured: o["security"]=auth
    if params: o["parameters"]=params
    if body: o["requestBody"]={"required":True,"content":{"application/json":{"schema":body}}}
    return o
obj=lambda props,req=None:{"type":"object","properties":props,**({"required":req} if req else {})}
S={"type":"string"}; I={"type":"integer"}; B={"type":"boolean"}
paths={
 "/health":{"get":op("Basic health","Health",{"200":resp("Database reachable")},False)},
 "/health/live":{"get":op("Liveness","Health",{"200":resp("Process running")},False)},
 "/health/ready":{"get":op("Readiness: database, ledger and GP2 projection","Health",{"200":resp("Ready",ref("Ready")),"503":resp("Not ready",ref("Ready"))},False)},
 "/openapi.json":{"get":op("This document","Health",{"200":resp("OpenAPI 3 document")},False)},
 "/auth/login":{"post":op("Sign in","Auth",{"200":resp("Session",ref("Session")),"400":err,"401":err,"429":err},False,body=obj({"email":S,"password":S},["email","password"]),desc="10 attempts per minute per client.")},
 "/auth/me":{"get":op("Current user","Auth",{"200":resp("User"),"401":err})},
 "/auth/password":{"post":op("Change own password","Auth",{"200":resp("New session",ref("Session")),"400":err,"401":err},body=obj({"currentPassword":S,"newPassword":S},["currentPassword","newPassword"]))},
 "/auth/logout":{"post":op("Sign out: the token used is refused from then on (a password change or reset ends every session)","Auth",{"200":resp("Signed out"),"401":err})},
 "/auth/switch":{"post":op("Switch to a demonstration account (development only)","Auth",{"200":resp("Session",ref("Session")),"403":err},body=obj({"role":{"type":"string","enum":["Planner","Dispatcher","Receiver","Admin","Requester","Approver"]}},["role"]),desc="Always disabled when NODE_ENV=production.")},
 "/events":{"get":op("Live changes (server-sent events)","Live",{"200":{"description":"text/event-stream of change events","content":{"text/event-stream":{"schema":ref("LiveEvent")}}}})},
 "/state":{"get":op("Dashboard state","Data",{"200":resp("Shipments, transactions, alerts, users and inventory positions")})},
 "/inventory":{"get":op("Inventory positions from PostgreSQL","Data",{"200":resp("Positions",{"type":"array","items":ref("InventoryPosition")})},params=[{"name":"partId","in":"query","schema":S},{"name":"location","in":"query","schema":{"type":"string","enum":["LOC-CW","LOC-DC","LOC-DS"]}}])},
 "/analytics":{"get":op("List analysis results and their provenance","Analytics",{"200":resp("List")})},
 "/analytics/{name}":{"get":op("One analysis result, unchanged, with provenance","Analytics",{"200":resp("Result",ref("Analytics")),"404":err,"503":err},params=[{"name":"name","in":"path","required":True,"schema":{"type":"string","enum":["assessment","forecasts","raf-parts","rolling","inventory-simulation"]}}])},
 "/shipments":{"post":op("Create a shipment request (Planner); registered on the ledger","Shipments",{"201":resp("Registered",ref("Created")),**{k:v for k,v in ledger_responses.items() if k!="200" and k!="422"},"400":err},params=[idem],body=obj({"partId":{"type":"string","pattern":"^SP-\\d{3}$"},"location":{"type":"string","enum":["Central Warehouse","Distribution Center","Deployment Site"]},"qty":{"type":"integer","minimum":1,"maximum":100000},"month":{"type":"string","pattern":"^\\d{4}-\\d{2}$"},"note":{"type":"string","maxLength":1000}},["partId","location","qty","month","note"]))},
}
for o,who in [("dispatch","Dispatcher (Org1)"),("transit","Dispatcher (Org1)"),("receive","Receiver (Org2)")]:
    paths[f"/shipments/{{id}}/{o}"]={"post":op(f"Record a {o} — {who}","Shipments",ledger_responses,params=[sid,idem],body=obj({"qty":{"type":"integer"},"note":{"type":"string","maxLength":1000}}))}
# Chaincode version 2 (GP2, B5)
for path,summary in [("receive-partial","Record part of a receipt; the shipment stays open — Receiver (Org2)"),("cancel","Cancel a shipment that is Requested or Dispatched — Dispatcher (Org1)"),("return","Return received items to the origin — Receiver (Org2)")]:
    paths[f"/shipments/{{id}}/{path}"]={"post":op(summary,"Shipments",ledger_responses,params=[sid,idem],body=obj({"qty":{"type":"integer"},"note":{"type":"string","maxLength":1000}}))}
paths["/shipments/{id}/verify"]={"get":op("Compare the PostgreSQL copy with the ledger (VerifyShipment on the peer in Fabric mode)","Shipments",{"200":resp("Verification",ref("Verify")),"404":err},params=[sid])}
# GP2: the request-to-receipt loop (chaincode version 3, services/requests.ts)
rid={"name":"id","in":"path","required":True,"schema":{"type":"string","pattern":"^REQ-\\d{4}-\\d{4,6}$"}}
req_responses={"200":resp("Committed and accepted by the chaincode",ref("LedgerResult")),"422":resp("Rejected by the chaincode (recorded on the ledger) or outside management's approval rules",ref("LedgerResult")),"400":err,"401":err,"403":err,"404":err,"409":err,"503":err}
paths["/requests"]={"get":op("Supply requests the user may see (a requesting unit sees its own)","Requests",{"200":resp("Requests")}),
 "post":op("Submit a supply request — Requester (Org2)","Requests",{**req_responses,"201":resp("Submitted and recorded on the ledger",ref("LedgerResult"))},params=[idem],body=obj({"partId":S,"qty":I,"priority":{"type":"string","enum":["Routine","Urgent"]},"reason":{"type":"string","maxLength":1000}},["partId","qty","priority","reason"]))}
paths["/requests/{id}/decision"]={"post":op("Approve (checked against the approval rules) or reject with a reason — Approver (Org1)","Requests",req_responses,params=[rid,idem],body=obj({"decision":{"type":"string","enum":["approve","reject"]},"qty":I,"note":{"type":"string","maxLength":1000}},["decision"]))}
paths["/requests/{id}/fulfil"]={"post":op("Fulfil from stock (creates the shipment) or record a purchase need — Planner (Org1)","Requests",req_responses,params=[rid,idem],body=obj({"action":{"type":"string","enum":["fulfil","needPurchase"]},"note":{"type":"string","maxLength":1000}},["action"]))}
paths["/requests/{id}/verify"]={"get":op("Compare a request with the ledger, including the hash of its written reason","Requests",{"200":resp("Verification"),"404":err},params=[rid])}
paths["/demo/invalid"]={"post":op("Run a rejection demonstration against the chaincode (development only)","Demo",{"422":resp("Rejected",ref("LedgerResult")),"400":err,"403":err,"409":err},body=obj({"scenario":{"type":"string","enum":["Duplicate receipt","Unauthorized organization","Invalid status transition","Quantity exceeds dispatched","Unknown shipment reference"]},"shipmentId":S},["scenario"]),desc="Disabled when NODE_ENV=production or DEMO_TOOLS=false.")}
paths["/alerts/{id}/ack"]={"post":op("Acknowledge an alert","Alerts",{"200":resp("ok"),"404":err},params=[{"name":"id","in":"path","required":True,"schema":S}],body=obj({"note":S}))}
paths["/users"]={"post":op("Add a user (Admin); returns a one-time temporary password","Users",{"201":resp("User"),"400":err,"403":err})}
paths["/users/{id}"]={"patch":op("Change a user's role or active flag (Admin)","Users",{"200":resp("User"),"400":err,"403":err,"404":err},params=[{"name":"id","in":"path","required":True,"schema":S}])}
paths["/users/{id}/reset-password"]={"post":op("Issue a new temporary password (Admin)","Users",{"200":resp("User"),"403":err,"404":err},params=[{"name":"id","in":"path","required":True,"schema":S}])}
paths["/admin/sync-status"]={"get":op("Ledger synchronization status (Admin)","Admin",{"200":resp("Status",ref("SyncStatus")),"403":err})}
paths["/admin/reconcile"]={"post":op("Reconcile pending ledger operations now (Admin)","Admin",{"200":resp("Report",ref("Reconcile")),"403":err})}
qp=lambda n,schema,desc=None:{"name":n,"in":"query","required":False,"schema":schema,**({"description":desc} if desc else {})}
en=lambda *v:{"type":"string","enum":list(v)}
page_params=[qp("limit",{"type":"integer","minimum":1,"maximum":200,"default":50},"Page size"),qp("offset",{"type":"integer","minimum":0,"default":0},"Entries to skip")]
page=lambda desc:{"200":resp(desc,ref("Page")),"400":err,"401":err}
paths["/shipments"]["get"]=op("List shipments, newest first (paginated)","Shipments",page("A page of shipments (dashboard Shipment objects with their timeline)"),
  params=[qp("status",en("Requested","Dispatched","In Transit","Partially Received","Received","Cancelled","Returned")),qp("partId",{"type":"string","pattern":"^SP-\\d{3}$"}),qp("location",S,"Destination name or id"),qp("ledgerState",en("pending","confirmed","failed"))]+page_params)
paths["/shipments/{id}"]={"get":op("Traceability of one shipment: timeline, ledger records, rejected attempts, alerts, ledger operations and the ledger's own history","Shipments",{"200":resp("Shipment trace"),"400":err,"401":err,"404":err},params=[sid,qp("ledger",en("true","false"),"false skips reading the history from the ledger")])}
paths["/ledger/records"]={"get":op("Reporting copy of ledger records and application-level rejections, newest first (paginated)","Ledger",page("A page of ledger records"),
  params=[qp("shipmentId",S),qp("type",en("REQUEST","DISPATCH","STATUS_CHANGE","RECEIPT","PARTIAL_RECEIPT","CANCELLATION","RETURN","ATTEMPT")),qp("status",en("Committed","Rejected")),qp("source",en("chaincode","application")),qp("from",{"type":"string","format":"date-time"},"On or after (ISO 8601)"),qp("to",{"type":"string","format":"date-time"},"Before (ISO 8601)")]+page_params)}
paths["/alerts"]={"get":op("List alerts, newest first (paginated)","Alerts",page("A page of alerts"),
  params=[qp("acknowledged",en("true","false")),qp("type",en("Shortage","Discrepancy","Delay","Rejected attempt","Ledger sync","Pending transaction")),qp("severity",en("Critical","High","Medium","Low")),qp("shipmentId",S),qp("partId",S)]+page_params)}
paths["/admin/audit"]={"get":op("Application audit log, newest first (Admin); append-only in the database","Admin",{"200":resp("Entries"),"400":err,"403":err},params=[qp("limit",{"type":"integer","minimum":1,"maximum":500,"default":100}),qp("before",{"type":"integer","minimum":1},"Id of the last entry of the previous page"),qp("action",S,"For example auth.login"),qp("outcome",en("ok","denied","rejected","failed","pending")),qp("userId",S),qp("target",S)])}
paths["/admin/consistency"]={"get":op("Compare every shipment in PostgreSQL with the ledger, and the event checkpoint with the ledger height (Admin, read-only)","Admin",{"200":resp("Consistency report",ref("Consistency")),"401":err,"403":err})}
schemas={
 "Error":obj({"error":S,"ledgerFailure":{"type":"string","enum":["unavailable","endorsement","invalid","error"]},"ledgerState":{"type":"string","enum":["failed"]},"txId":S},["error"]),
 "Session":obj({"token":S,"user":{"type":"object"},"demoRoleSwitch":B,"ledger":{"type":"string","enum":["local","fabric"]}}),
 "LedgerResult":obj({"passed":B,"source":{"type":"string","enum":["chaincode","application"]},"failure":S,"failedRule":{"type":"string","enum":["authorizedOrg","validReference","noDuplicate","validQuantity","validTransition"]},"reason":S,"transactionId":S,"txId":{"type":"string","description":"64-hex ledger transaction id (absent for application-level rejections)"},"block":I,"ledgerState":S},["passed","transactionId"]),
 "Pending":obj({"pending":{"type":"boolean","enum":[True]},"ledgerState":{"type":"string","enum":["pending"]},"operationId":S,"txId":S,"transactionId":S,"id":S,"message":S},["pending","operationId"]),
 "Created":obj({"id":S,"txId":S,"transactionId":S,"block":I,"ledgerState":S},["id"]),
 "Verify":obj({"shipmentId":S,"status":{"type":"string","enum":["verified","mismatch","not_found","pending","ledger_unavailable","failed"]},"onLedger":B,"match":B,"differences":{"type":"array","items":S},"lastTxId":{"type":"string","nullable":True},"ledgerState":S,"ledgerKind":S,"checkedAt":S,"note":S,"ledger":{"type":"object"},"history":{"type":"array","items":{"type":"object"}}},["shipmentId","status","match","differences"]),
 "InventoryPosition":obj({"id":S,"partId":S,"location":S,"onHand":I,"inTransit":I,"monthlyDemand":{"type":"number"},"leadDays":I,"safetyStock":I,"reorderPoint":I,"leadDemand":{"type":"number"},"daysCover":{"type":"number"},"status":{"type":"string","enum":["Healthy","Watch","Below reorder point","Stockout risk"]},"recommended":I,"updatedAt":S}),
 "Analytics":obj({"data":{},"provenance":obj({"artifact":S,"file":S,"script":S,"dataset":S,"description":S,"generatedAt":S,"sha256":S,"bytes":I,"note":S})}),
 "Ready":obj({"ok":B,"ledger":S,"database":obj({"ok":B,"detail":S}),"ledgerHealth":obj({"ok":B,"detail":S,"identities":{"type":"array","items":obj({"msp":S,"subject":S,"expires":S,"daysLeft":I})}}),"projector":obj({"ok":B,"detail":S,"projectedBlock":I,"ledgerBlock":I,"lagBlocks":I,"noProgressSince":S,"lastError":S})}),
 "SyncStatus":obj({"ledger":S,"checkpoint":{"type":"object","nullable":True},"operations":{"type":"object","additionalProperties":I},"open":{"type":"array","items":{"type":"object"}},"lastReconcile":{"type":"object","nullable":True},"consumer":obj({"running":B,"lastEventAt":{"type":"string","nullable":True},"lastError":{"type":"string","nullable":True},"checkpointReset":{"type":"object","nullable":True,"description":"Set when the checkpoint was found ahead of the ledger at startup","properties":{"at":S,"fromBlock":I,"toBlock":I,"ledgerHeight":I,"reason":S}}})}),
 "Page":obj({"items":{"type":"array","items":{"type":"object"}},"total":{"type":"integer","description":"Entries matching the filters"},"limit":I,"offset":I},["items","total","limit","offset"]),
 "Consistency":obj({"checkedAt":S,"ledger":{"type":"string","enum":["local","fabric"]},"ledgerHeight":{"type":"integer","nullable":True},
   "checkpoint":{"type":"object","nullable":True,"properties":{"block":I,"txId":{"type":"string","nullable":True},"aheadOfLedger":B}},"consistent":B,
   "summary":obj({k:I for k in ["shipments","verified","mismatch","notFound","pending","failed","unavailable","recordsMissingOnLedger","recordsMissingInDatabase","orphanRecordsChecked","orphanRecordsMissingOnLedger"]}),
   "problems":{"type":"array","items":obj({"shipmentId":S,"status":S,"differences":{"type":"array","items":S},"missingOnLedger":{"type":"array","items":S},"missingInDatabase":{"type":"array","items":S}})},
   "orphanRecordsMissingOnLedger":{"type":"array","items":S},"truncated":B}),
 "Reconcile":obj({"at":S,"checked":I,"applied":I,"failed":I,"stillPending":I,"errors":{"type":"array","items":S}}),
 "LiveEvent":obj({"kind":{"type":"string","enum":["ledger","app"]},"name":S,"shipmentId":S,"txId":S,"block":I,"status":S,"operation":S,"at":S}),
}
v1=lambda summary, params=None, extra=None: {"get":op(summary,"Analytics",{"200":resp("Result (version, data, sources with SHA-256)",ref("AnalyticsV1")),"400":err,"401":err,"404":err,"503":err,**(extra or {})},params=params)}
q=lambda n,enum=None,desc=None:{"name":n,"in":"query","required":False,"schema":({"type":"string","enum":enum} if enum else {"type":"string"}),**({"description":desc} if desc else {})}
paths["/analytics/v1/datasets"]=v1("The RAF (real) and synthetic datasets, kept separate, with their data checks")
paths["/analytics/v1/methods"]=v1("Forecasting methods and settings actually used")
paths["/analytics/v1/parts"]=v1("The 40 synthetic demonstration series",[q("class",["Intermittent","Lumpy"]),q("q",desc="Part id contains")])
paths["/analytics/v1/parts/{id}/forecast"]=v1("History, test-window forecasts and projection of one synthetic demonstration series",[{"name":"id","in":"path","required":True,"schema":{"type":"string","example":"DEMO-01"}},q("method",["naive","croston","tsb","gbm"]),{"name":"horizon","in":"query","required":False,"schema":{"type":"integer","minimum":1,"maximum":6},"description":"Projection months; only 6 were produced"}])
paths["/analytics/v1/metrics"]=v1("Holdout accuracy by method",[q("dataset",["RAF","SYN"]),q("split",["test","validation"]),q("method",desc="Exact method name from /methods")])
paths["/analytics/v1/classification"]=v1("Demand classes and accuracy by class")
paths["/analytics/v1/model-comparison"]=v1("All methods on all 5,000 RAF parts, test window")
paths["/analytics/v1/rolling"]=v1("Rolling-origin evaluation",[q("method")])
paths["/analytics/v1/inventory-simulation"]=v1("Inventory policy simulation (synthetic panel)",[q("policy"),q("class")])
paths["/analytics/v1/inventory-policies"]=v1("Headline result per inventory policy (synthetic panel)")
paths["/analytics/v1/provenance"]=v1("Provenance of every result file")
schemas["AnalyticsV1"]=obj({"version":{"type":"string","enum":["v1"]},"data":{},"sources":{"type":"array","items":{"type":"object"}},"limitations":{"type":"array","items":S}},["version","data","sources"])

# GP2 portals (Phase 00B, P0-14/P0-18): /api/v1, error body of API Design V1.1 section 2.5
g2err=resp("Error body {error: {code, message, ...}, requestId} (API Design V1.1 section 2.5)")
g2key={**idem,"required":True,"description":"Required. The same key returns the same operation; another body with it is 409 IDEMPOTENCY_KEY_REUSED."}
g2id={"name":"operationId","in":"path","required":True,"schema":S}
paths["/v1/auth/login"]={"post":op("GP2 sign-in to one portal; the token carries portal, roles[], scope and the session version","GP2 portals",{"200":resp("{token, user}"),"400":g2err,"401":g2err,"403":resp("WRONG_PORTAL, FORBIDDEN_ROLE or PASSWORD_CHANGE_REQUIRED"),"429":g2err},False,body=obj({"email":S,"password":S,"portal":{"type":"string","enum":["ops","unit","supplier","delivery"]}},["email","password","portal"]))}
paths["/v1/auth/me"]={"get":op("The signed-in portal user","GP2 portals",{"200":resp("User"),"401":g2err})}
paths["/v1/auth/logout"]={"post":op("Ends this token (TOKEN_REVOKED afterwards)","GP2 portals",{"200":resp("Signed out"),"401":g2err})}
for portal in ["ops","unit","supplier","delivery"]:
    b=f"/v1/{portal}"
    paths[b+"/health"]={"get":op(f"{portal} portal health","GP2 portals",{"200":resp("ok")},False)}
    paths[b+"/operations"]={"get":op("The caller's own operations (mine=true), optionally by state (open or a list)","GP2 portals",{"200":resp("{items}"),"400":g2err,"401":g2err,"403":g2err},params=[q("mine",["true"]),q("state"),q("idempotencyKey")])}
    paths[b+"/operations/{operationId}"]={"get":op("One of the caller's operations: state, ledgerStatus, projectionStatus, rule, result","GP2 portals",{"200":resp("Operation"),"401":g2err,"403":g2err,"404":g2err},params=[g2id])}
    paths[b+"/events"]={"get":op("Server-Sent Events: the caller's operation notices; resumes from Last-Event-ID","GP2 portals",{"200":{"description":"text/event-stream"},"401":g2err,"403":g2err},params=[{"name":"Last-Event-ID","in":"header","required":False,"schema":S}])}
paths["/v1/ops/reconciliation/operations"]={"get":op("Operations without a known outcome (Management, Auditor, Admin)","GP2 portals",{"200":resp("{items}"),"401":g2err,"403":g2err},params=[q("state")])}
paths["/v1/ops/reconciliation/operations/{operationId}/check"]={"post":op("Ask the ledger about every txId of the operation and apply the known outcome (Management)","GP2 portals",{"200":resp("{operationId, before, state, rule, leaseHeldBy}"),"400":g2err,"403":g2err,"404":g2err},params=[g2id,g2key])}
paths["/v1/ops/reconciliation/operations/{operationId}/void"]={"post":op("CC-04 VoidOperation of an unknown or needs_reconciliation operation, signed by wq-reconciler (Management)","GP2 portals",{"200":resp("Committed on the ledger"),"202":resp("Pending; Location and Retry-After"),"400":g2err,"403":g2err,"404":g2err,"409":resp("INVALID_STATE, IDEMPOTENCY_KEY_REUSED, CONCURRENT_UPDATE, or a recorded rejection"),"422":g2err,"503":g2err},params=[g2id,g2key],body=obj({"reason":{"type":"string","minLength":10,"maxLength":500}},["reason"]))}

# GP2 Phase 01: Request & Approval (P1-05, P1-10, P1-12)
P1="GP2 requests"
P2="GP2 fulfilment"
def pid(name): return {"name":name,"in":"path","required":True,"schema":S}
w2={"200":resp("Committed on the ledger (the operation, with result)"),"202":resp("Pending; Location and Retry-After"),"400":g2err,"401":g2err,"403":resp("FORBIDDEN_ROLE, WRONG_PORTAL or a recorded SOD_VIOLATION"),"404":g2err,"409":resp("A recorded rejection (INVALID_STATE, ALREADY_EXISTS, PENDING_CANCELLATION), IDEMPOTENCY_KEY_REUSED or CONCURRENT_UPDATE"),"422":resp("A business rule (recorded on the ledger) or REASON_TOO_SHORT before sending"),"503":g2err}
w2c={**w2,"201":resp("Created and committed on the ledger")}
reasonBody=lambda extra={},req=[]: obj({"reason":{"type":"string","minLength":15,"maxLength":2000},**extra},["reason",*req])
I={"type":"integer","minimum":1}
paths["/v1/unit/catalog"]={"get":op("Parts the unit may request today, with the quota left this month (Requester)",P1,{"200":resp("{unitId, quotaMonth, items}"),"401":g2err,"403":g2err})}
paths["/v1/unit/reason-codes"]={"get":op("Active reason codes and min_reason_chars (Requester)",P1,{"200":resp("{minReasonChars, items}"),"401":g2err,"403":g2err})}
for portal, summary in [("unit", "Own unit profile (Requester, Receiver)"), ("ops", "Operations profile; configured warehouse only for inventory readers"), ("supplier", "Own supplier profile (Supplier)"), ("delivery", "Own carrier profile (Delivery)")]:
    paths[f"/v1/{portal}/profile"]={"get":op(summary,P1,{"200":resp("Scoped party profile"),"401":g2err,"403":g2err,"404":g2err})}
paths["/v1/ops/catalog"]={"get":op("Read-only parts catalog and configured warehouse inventory (Warehouse, Management, Procurement, Auditor)",P1,{"200":resp("{warehouseId, items, truncated}"),"401":g2err,"403":g2err})}
paths["/v1/unit/requests"]={"get":op("The unit's own requests (Requester, Receiver)",P1,{"200":resp("{items}"),"401":g2err,"403":g2err}),
  "post":op("CC-05 SubmitRequest for the caller's unit; the reason text stays off-chain, its SHA-256 goes on the ledger",P1,w2c,params=[g2key],body=obj({"partId":S,"quantity":I,"priority":{"type":"string","enum":["Routine","Urgent"]},"reasonCode":S,"reason":{"type":"string","minLength":15},"requestGroupId":S},["partId","quantity","priority","reasonCode","reason"]))}
paths["/v1/unit/requests/{id}"]={"get":op("One of the unit's requests: status, pendingAction, the seven quantities, timeline, and linked purchase orders; another unit's is 404",P1,{"200":resp("Request"),"401":g2err,"403":g2err,"404":g2err},params=[pid("id")])}
paths["/v1/unit/requests/{id}/cancel"]={"post":op("CC-08 CancelRequest before approval (Requester)",P1,w2,params=[pid("id"),g2key],body=reasonBody())}
paths["/v1/unit/requests/{id}/cancellation-requests"]={"post":op("CC-09 RequestCancellation after approval: pendingAction, Management decides (Requester)",P1,w2c,params=[pid("id"),g2key],body=reasonBody({"quantity":I},["quantity"]))}
paths["/v1/unit/requests/{id}/verify"]={"get":op("The request on the ledger compared with the projection, and the reason text with its on-chain hash",P1,{"200":resp("{verified, checks, reason}"),"401":g2err,"403":g2err,"404":g2err,"502":g2err,"503":g2err},params=[pid("id")])}
paths["/v1/ops/requests"]={"get":op("Requests: every one for Management and Auditor, approved ones for Warehouse, those a purchase need came from for Procurement (filters status, unitId, partId, from, to, pendingAction)",P1,{"200":resp("{items}"),"401":g2err,"403":g2err},params=[q("status"),q("unitId"),q("partId"),q("from"),q("to"),q("pendingAction",["true"])])}
paths["/v1/ops/requests/{id}"]={"get":op("One request with its timeline; outside the caller's rows it is 404, and Procurement gets no outbound shipments",P1,{"200":resp("Request"),"401":g2err,"403":g2err,"404":g2err},params=[pid("id")])}
paths["/v1/ops/requests/{id}/review"]={"get":op("Review for Management: quota left, stock and waiting requests, history, repeat warning and each rule (information; the chaincode decides)",P1,{"200":resp("Review"),"401":g2err,"403":g2err,"404":g2err},params=[pid("id")])}
paths["/v1/ops/requests/{id}/verify"]={"get":op("Verify a request against the ledger (Management, Auditor)",P1,{"200":resp("{verified, checks, reason}"),"401":g2err,"403":g2err,"404":g2err,"502":g2err,"503":g2err},params=[pid("id")])}
paths["/v1/ops/audit/objects/req/{id}/history"]={"get":op("F-02: the request's history read from the ledger only (Management, Auditor): keyVersions (raw key history of the request, its outbound shipments and shortfall needs) and operations (committed, and business rejections recorded on the ledger), each ordered and paged; source fabric or local",P1,{"200":resp("{requestId, source, readAt, complete, linked, keyVersions, operations, notes}"),"400":g2err,"401":g2err,"403":g2err,"404":g2err,"502":g2err,"503":g2err},params=[pid("id"),q("limit",desc="1-100, default 50"),q("versionsCursor"),q("operationsCursor")])}
paths["/v1/ops/requests/{id}/approval"]={"post":op("CC-06 ApproveRequest: quota, reservation, shortfall and purchase need; approvedAt and quotaMonth fixed by the server; the repeat warning is evaluated now (Management)",P1,w2,params=[pid("id"),g2key],body=obj({"approvedQty":I,"reductionReason":S,"acknowledgeRepeatWarning":{"type":"boolean"},"repeatWarningReason":S},["approvedQty"]))}
paths["/v1/ops/requests/{id}/rejection"]={"post":op("CC-07 RejectRequest with a reason (Management)",P1,w2,params=[pid("id"),g2key],body=reasonBody())}
paths["/v1/ops/requests/{id}/cancellation-decision"]={"post":op("CC-10 DecideCancellation: releases the quota in the approval month and gives freed stock to waiting requests, FIFO (Management)",P1,w2,params=[pid("id"),g2key],body=reasonBody({"approve":{"type":"boolean"}},["approve"]))}
paths["/v1/ops/policies"]={"get":op("Unit and part policies (Management, Auditor)",P1,{"200":resp("{items}"),"401":g2err,"403":g2err},params=[q("unitId")])}
paths["/v1/ops/policies/{unitId}/{partId}"]={"put":op("CC-01 SetPolicy (Management)",P1,w2,params=[pid("unitId"),pid("partId"),g2key],body=obj({"authorized":{"type":"boolean"},"monthlyQuota":{"type":"integer","minimum":0},"validFrom":{"type":"string","format":"date"},"validTo":{"type":"string","format":"date"}},["authorized","monthlyQuota","validFrom"]))}
paths["/v1/ops/ledger-config/{key}"]={"put":op("CC-02 SetConfig: max_clock_skew_s, max_allocations_per_tx or warehouse_id (Management)",P1,w2,params=[pid("key"),g2key],body=obj({"value":{}},["value"]))}
paths["/v1/ops/settings"]={"get":op("Off-chain settings (Management, Auditor)",P1,{"200":resp("{items}"),"401":g2err,"403":g2err})}
paths["/v1/ops/settings/{key}"]={"put":op("Change an off-chain setting, audited (Management)",P1,{"200":resp("{key, value}"),"400":g2err,"401":g2err,"403":g2err,"404":g2err},params=[pid("key")],body=obj({"value":{"type":"integer"}},["value"]))}
paths["/v1/ops/reason-codes"]={"get":op("Reason codes (Management, Auditor)",P1,{"200":resp("{items}"),"401":g2err,"403":g2err}),
  "post":op("Add a reason code, audited (Management)",P1,{"201":resp("Reason code"),"400":g2err,"401":g2err,"403":g2err,"409":g2err},body=obj({"code":S,"label":S,"labelAr":S},["code","label","labelAr"]))}
paths["/v1/ops/reason-codes/{code}"]={"patch":op("Change or deactivate a reason code, audited (Management)",P1,{"200":resp("Reason code"),"400":g2err,"401":g2err,"403":g2err,"404":g2err},params=[pid("code")],body=obj({"label":S,"labelAr":S,"active":{"type":"boolean"}}))}
paths["/v1/ops/inventory"]={"get":op("GP2 stock per part and location (inventory_position): on hand, reserved, available, in transit, shortfall, on order, inventory position, waiting requests, allocationPending, opening balance (synthetic)",P2,{"200":resp("{items}"),"401":g2err,"403":g2err})}
paths["/v1/ops/inventory/opening-stock"]={"post":op("CC-03 RegisterOpeningStock, once per part and location; serial numbers stay off-chain, only their sids go on the ledger (Warehouse)",P1,w2c,params=[g2key],body=obj({"partId":S,"locationId":S,"onHand":{"type":"integer","minimum":0},"serials":{"type":"array","items":S},"source":S},["partId","locationId","onHand","source"]))}
paths["/v1/ops/fulfilment-queue"]={"get":op("Reserved and waiting requests in approval order, with serialized and dispatchable (Warehouse, Management)",P2,{"200":resp("{items}"),"401":g2err,"403":g2err})}
paths["/v1/ops/purchase-needs"]={"get":op("Purchase needs with their buckets (unordered, on order, delivered, closed)",P1,{"200":resp("{items}"),"401":g2err,"403":g2err},params=[q("status")])}


paths["/v1/ops/shipments"]={"get":op("GP2 outbound shipments, then GP1 shipments marked legacy:true (read-only); ?legacy=false leaves GP1 out (Warehouse, Management, Auditor)",P2,{"200":resp("{items}"),"401":g2err,"403":g2err},params=[q("legacy")]),
 "post":op("CC-11 DispatchShipment: moves reserved quantity to in transit; serialized parts need one serial per unit, held In Stock at the warehouse (Warehouse)",P2,w2c,params=[g2key],body=obj({"requestId":S,"qty":I,"serials":{"type":"array","items":S},"carrierId":S},["requestId","qty"]))}
paths["/v1/ops/shipments/{id}"]={"get":op("One shipment with its serials and request (Warehouse, Management, Auditor)",P2,{"200":resp("Shipment"),"401":g2err,"403":g2err,"404":g2err},params=[pid("id")])}
paths["/v1/ops/allocations/continue"]={"post":op("CC-12 ContinueAllocation: gives free stock to waiting requests in approval order, at most 25 per transaction (Warehouse; the gateway also sends it after AllocationPending)",P2,w2,params=[g2key],body=obj({"partId":S,"locationId":S},["partId","locationId"]))}

P3="GP2 procurement and supplier"
ro=lambda summary,params=None,tag=P3:{"get":op(summary,tag,{"200":resp("Read"),"401":g2err,"403":g2err,"404":g2err},params=params)}
paths["/v1/ops/purchase-needs"]["post"]=op("CC-13 RaisePurchaseNeed, manual (Warehouse); a forecast need is POST /ops/alerts/{id}/purchase-need",P3,w2c,params=[g2key],body=reasonBody({"partId":S,"qty":I},["partId","qty"]))
paths["/v1/ops/purchase-needs/{id}"]=ro("A need with its orders and the part's coverage now: shortfall, onOrder, uncovered, IP, orderableNow (CR-01)",[pid("id")])
paths["/v1/ops/purchase-needs/{id}/decision"]={"post":op("CC-14 DecidePurchaseNeed; the account that raised the need cannot decide it, SOD_VIOLATION (Management)",P3,w2,params=[pid("id"),g2key],body=reasonBody({"approve":B},["approve"]))}
paths["/v1/ops/purchase-needs/{id}/purchase-rejection"]={"post":op("CC-16 RejectPurchase: Rejected, or Covered for a shortfall need with nothing uncovered; closes the unordered quantity (Procurement)",P3,w2,params=[pid("id"),g2key],body=obj({"reason":{"type":"string","enum":["Rejected","Covered"]},"note":S},["reason","note"]))}
paths["/v1/ops/suppliers"]=ro("Suppliers")
paths["/v1/ops/purchase-orders"]={**ro("Purchase orders with quantities (they add up to ordered) and history, apart (FDP-01)",[q("status")]),
 "post":op("CC-15 IssuePurchaseOrder: one part, one or more approved needs; a shortfall need only up to what is uncovered (Procurement)",P3,w2c,params=[g2key],body=obj({"supplierId":S,"partId":S,"needs":{"type":"array","items":obj({"needId":S,"qty":I},["needId","qty"])},"expectedDate":{"type":"string","format":"date"}},["supplierId","partId","needs","expectedDate"]))}
paths["/v1/ops/purchase-orders/{id}"]=ro("One purchase order with its links to needs, inbound shipments and discrepancies",[pid("id")])
paths["/v1/ops/inbound-shipments"]=ro("Inbound shipments from suppliers; ?open=true for those still awaiting",[q("open")])
paths["/v1/ops/inbound-shipments/{id}"]=ro("One inbound shipment with its serials (none for Procurement), receipts and the next receipt number",[pid("id")])
paths["/v1/ops/inbound-shipments/{id}/receipts"]={"post":op("CC-22 ReceiveSupply: accepted to stock and FIFO, damaged to quarantine, short or mismatched as one discrepancy (Warehouse)",P3,w2c,params=[pid("id"),g2key],body=obj({"receiptNo":I,"acceptedQty":I,"damagedQty":I,"shortageQty":I,"final":B,"acceptedSerials":{"type":"array","items":S},"damagedSerials":{"type":"array","items":S},"missingSerials":{"type":"array","items":S},"presentedUnknownSerials":{"type":"array","items":S},"note":S}))}
paths["/v1/ops/discrepancies"]=ro("Discrepancies (Procurement: inbound only); ?direction=inbound|outbound, ?status=open|Open|Partially Resolved|Resolved",[q("direction"),q("status")])
paths["/v1/ops/discrepancies/{id}"]=ro("One discrepancy with expected and presented serials (none for Procurement) and its resolutions",[pid("id")])
paths["/v1/ops/discrepancies/{id}/resolution"]={"post":op("CC-24 ResolveDiscrepancy: inbound Found, Replace or CloseShort; outbound Found, Reissue (a shortfall need for what stock cannot cover, FDP-07) or Settle; partly or fully; damaged units need a disposition except Found; the raiser cannot resolve (Management)",P3,w2,params=[pid("id"),g2key],body=obj({"resolution":{"type":"string","enum":["Found","Replace","CloseShort","Reissue","Settle"]},"qty":I,"serials":{"type":"array","items":S},"decision":S,"disposition":S},["resolution","qty","decision"]))}
paths["/v1/supplier/purchase-orders"]=ro("The supplier's own purchase orders")
paths["/v1/supplier/purchase-orders/{id}"]=ro("One own purchase order with its shipments and discrepancies; another supplier's is 404",[pid("id")])
paths["/v1/supplier/purchase-orders/{id}/response"]={"post":op("CC-17 RespondToPurchaseOrder: accept, or decline the whole order with a reason; expectedDate, if sent, must be the order's date, DATE_NOT_APPROVED (Supplier)",P3,w2,params=[pid("id"),g2key],body=obj({"accept":B,"expectedDate":{"type":"string","format":"date"},"reason":S},["accept"]))}
paths["/v1/supplier/purchase-orders/{id}/date-proposal"]={"post":op("CC-26 ProposeDeliveryDate: offers another delivery date with a reason; the order's date stays until Procurement decides (Supplier)",P3,w2,params=[pid("id"),g2key],body=reasonBody({"proposedDate":{"type":"string","format":"date"}},["proposedDate"]))}
paths["/v1/ops/purchase-orders/{id}/date-decision"]={"post":op("CC-27 DecideDeliveryDate: approval sets the offered date and accepts the order, a refusal keeps the order's date; proposalId and proposedDate name the offer that was read (Procurement)",P3,w2,params=[pid("id"),g2key],body=reasonBody({"proposalId":S,"proposedDate":{"type":"string","format":"date"},"approve":B},["proposalId","proposedDate","approve"]))}
paths["/v1/ops/purchase-orders/{id}/withdrawal"]={"post":op("CC-28 WithdrawPurchaseOrder: takes back everything not shipped and returns it to the needs; before the supplier answers, or once the delivery date of an accepted order has passed (DeliveryDateNotPassed); qty names the quantity that was read (Procurement)",P3,w2,params=[pid("id"),g2key],body=reasonBody({"qty":I},["qty"]))}
paths["/v1/supplier/purchase-orders/{id}/shipments"]={"post":op("CC-18 ShipPurchaseOrder: an inbound shipment In Transit (no carrier, DBC-02); one serial per unit for a serialized part (Supplier)",P3,w2c,params=[pid("id"),g2key],body=obj({"qty":I,"serials":{"type":"array","items":S}},["qty"]))}
paths["/v1/supplier/shipments"]=ro("The supplier's own inbound shipments")
paths["/v1/supplier/shipments/{id}"]=ro("One own shipment with its serials",[pid("id")])
paths["/v1/supplier/discrepancies"]=ro("Discrepancies on the supplier's own orders")

P4="GP2 delivery and receipt"
recBody=obj({"receiptNo":I,"acceptedQty":I,"damagedQty":I,"shortageQty":I,"final":B,"acceptedSerials":{"type":"array","items":S},"damagedSerials":{"type":"array","items":S},"missingSerials":{"type":"array","items":S},"presentedUnknownSerials":{"type":"array","items":S},"note":S})
paths["/v1/ops/carriers"]=ro("Carriers (Warehouse, Management, Auditor)",tag=P4)
paths["/v1/ops/shipments/{id}/carrier"]={"post":op("CC-19 AssignCarrier: from Created, or Assigned before the carrier accepted (Warehouse)",P4,w2,params=[pid("id"),g2key],body=obj({"carrierId":S},["carrierId"]))}
paths["/v1/ops/shipments/{id}/carrier-release"]={"post":op("CC-29 ReleaseCarrier: a carrier that accepted and did not collect; the shipment goes back to Created and another carrier may be assigned; refused after pick-up (Warehouse)",P4,w2,params=[pid("id"),g2key],body=reasonBody({"carrierId":S},["carrierId"]))}
paths["/v1/ops/requests/{id}/settlements"]={"post":op("CC-25 SettleQuantity: closes part of the unallocated quantity; the quota is not released (Management, not the requester)",P4,w2,params=[pid("id"),g2key],body=reasonBody({"qty":I},["qty"]))}
paths["/v1/unit/shipments"]=ro("Outbound shipments to the caller's unit; ?open=true for those still awaiting",[q("open")],tag=P4)
paths["/v1/unit/shipments/{id}"]=ro("One shipment to the caller's unit with serials, receipts and whether it is receivable",[pid("id")],tag=P4)
paths["/v1/unit/shipments/{id}/receipts"]={"post":op("CC-23 ConfirmReceipt: from In Transit (shortcut), Delivered or Partially Received; not the dispatcher or the carrier (Receiver)",P4,w2c,params=[pid("id"),g2key],body=recBody)}
paths["/v1/unit/discrepancies"]=ro("Outbound discrepancies raised by the unit's receipts",tag=P4)
paths["/v1/delivery/assignments"]=ro("Shipments assigned to the caller's carrier; no request, serials or reasons",tag=P4)
paths["/v1/delivery/assignments/{id}"]=ro("One assignment of the caller's carrier",[pid("id")],tag=P4)
paths["/v1/delivery/assignments/{id}/response"]={"post":op("CC-20 RespondToAssignment: accept, or decline with a reason (back to Created) (Delivery)",P4,w2,params=[pid("id"),g2key],body=obj({"accept":B,"reason":S},["accept"]))}
paths["/v1/delivery/assignments/{id}/transport"]={"post":op("CC-21 RecordTransport: PickedUp, InTransit, Delivered in order; Issue is a note and needs one; Delivered changes no quantity (Delivery)",P4,w2,params=[pid("id"),g2key],body=obj({"event":{"type":"string","enum":["PickedUp","InTransit","Delivered","Issue"]},"note":S},["event"]))}

P5="GP2 forecasting and alerts"
paths["/v1/ops/forecasts/runs"]={**ro("Forecast runs, newest first (Warehouse, Management, Procurement, Auditor)",tag=P5),
 "post":op("Queue a manual forecast run for the forecast service (Warehouse, Procurement). Nothing is approved or ordered from a forecast (BR-14)",P5,{"202":resp("{runId, state: queued}"),"401":g2err,"403":g2err,"409":resp("FORECAST_RUN_ACTIVE: a run is already queued or running (API-AC-16)")})}
paths["/v1/ops/forecasts/runs/{id}"]=ro("One run: state, data cutoff, parameters, sha256, regimes, and the sha256 recomputed from the stored values (FR-AI-05)",[pid("id")],tag=P5)
paths["/v1/ops/forecasts"]=ro("Forecasts of the latest succeeded run per part, with forecastStatus valid, stale (older than forecast_max_age_days) or none; none is never a zero (CR-17)",[q("partId")],tag=P5)
paths["/v1/ops/forecasts/manual-estimates"]={**ro("Documented manual estimates (FR-AI-08), newest first; ?partId= for one part's history (append-only)",[q("partId")],tag=P5),
 "post":op("Record a documented manual estimate with its range for a part with no approved demand (and no group in the next run); used by the next forecast run, never as an approval (Warehouse, Procurement)",P5,{"201":resp("The estimate, with appliesFrom"),"400":g2err,"401":g2err,"403":g2err,"404":g2err,"409":resp("MANUAL_ESTIMATE_NOT_NEEDED: the part has approved demand"),"422":resp("REASON_TOO_SHORT: the basis needs at least 15 characters")},
   body=obj({"partId":S,"monthlyQty":{"type":"number","minimum":0},"lower":{"type":"number","minimum":0},"upper":{"type":"number","minimum":0},"basis":S},["partId","monthlyQty","lower","upper","basis"]))}
paths["/v1/ops/alerts"]=ro("Alerts of one type (default Forecast shortage) with IP, expected demand in the lead time, recommendedQty and conversion",[q("type"),q("status",["Open","Closed"])],tag=P5)
paths["/v1/ops/alerts/{id}"]=ro("One alert with its conversion",[pid("id")],tag=P5)
paths["/v1/ops/alerts/{id}/purchase-need"]={"post":op("CC-13 RaisePurchaseNeed from an open Forecast shortage alert: source forecast, alertId, forecastRunId and forecastHash = the run's sha256; qty defaults to recommendedQty; the need is Raised and Management decides it (Warehouse)",P5,{**w2c,"409":resp("ALERT_ALREADY_CONVERTED (once per alert, CR-16), ALERT_CLOSED, FORECAST_STALE, or a recorded AlertAlreadyConverted")},params=[pid("id"),g2key],body=reasonBody({"qty":I}))}

P6="GP2 account administration and audit"
accBody=obj({"roles":{"type":"array","items":{"type":"string","enum":["Requester","Receiver","Management","Warehouse","Procurement","Admin","Auditor","Supplier","Delivery"]},"minItems":1,"maxItems":2},"unitId":S,"supplierId":S,"carrierId":S})
paths["/v1/ops/admin/users"]={**ro("GP2 accounts with portal, roles, scope, status and version; never a password hash (Admin, FR-SC-03)",tag=P6),
 "post":op("Create an account: roles of one portal (only Requester + Receiver combine), the scope that portal needs, and a temporary password shown once; recorded in permission_changes (Admin)",P6,{"201":resp("{user, temporaryPassword}"),"400":g2err,"401":g2err,"403":g2err,"409":resp("ALREADY_EXISTS"),"422":resp("ROLE_COMBINATION_NOT_ALLOWED, ROLE_PORTAL_MISMATCH or ROLE_SCOPE_MISSING")},body={**accBody,"properties":{**accBody["properties"],"name":S,"email":S},"required":["name","email","roles"]})}
for path in ("/unit/requests", "/ops/requests", "/ops/fulfilment-queue", "/ops/shipments", "/ops/purchase-needs", "/ops/purchase-orders", "/ops/inbound-shipments", "/ops/discrepancies", "/supplier/purchase-orders", "/supplier/shipments", "/delivery/assignments", "/unit/shipments", "/unit/discrepancies"):
    paths["/v1"+path]["get"]["responses"]["200"]=resp("{items, truncated}; true at an existing result cap")
paths["/v1/ops/admin/scopes"]=ro("Roles per portal, the allowed combination, units, suppliers and carriers (Admin)",tag=P6)
paths["/v1/ops/admin/users/{id}"]={"patch":op("Change another account's roles and scope, or its status; version must match; ends the account's sessions; never one's own account (403 SELF_CHANGE_FORBIDDEN) or the last administrator (409 LAST_ADMIN) (Admin)",P6,{"200":resp("{user}"),"400":g2err,"401":g2err,"403":g2err,"404":g2err,"409":resp("STALE_VERSION or LAST_ADMIN"),"422":resp("ROLE_COMBINATION_NOT_ALLOWED, ROLE_PORTAL_MISMATCH or ROLE_SCOPE_MISSING")},params=[pid("id")],body={**accBody,"properties":{**accBody["properties"],"active":B,"version":I},"required":["version"]})}
paths["/v1/ops/admin/users/{id}/reset-password"]={"post":op("Issue a temporary password for another account (shown once) and end its sessions (Admin)",P6,{"200":resp("{user, temporaryPassword}"),"401":g2err,"403":g2err,"404":g2err},params=[pid("id")])}
paths["/v1/ops/audit/permission-changes"]=ro("Account, role, scope and status changes with actor, time, before and after; no password (Auditor, FR-AU-01)",[q("userId"),q("limit")],tag=P6)
paths["/v1/ops/audit/log"]=ro("Application audit log, filter by action prefix and user (Auditor)",[q("action"),q("userId"),q("limit")],tag=P6)
paths["/v1/ops/audit/ledger-records"]=ro("Committed and rejected ledger operations with actor and rule (Auditor, Management)",[q("outcome",["committed","rejected"]),q("kind"),q("refId"),q("limit")],tag=P6)
paths["/v1/ops/audit/integrity-findings"]=ro("Integrity findings: ledger hash differs from stored content, or content missing; read only (Auditor, Management)",[q("status",["Open","all"]),q("refId"),q("limit")],tag=P6)

doc={"openapi":"3.0.3","info":{"title":"Wethaq API","version":"0.4.0","description":"Application service for Wethaq (GP482): Express + PostgreSQL, with shipment rules enforced by the Hyperledger Fabric chaincode (or, in development, by the local development ledger, which is not Fabric). All routes are under /api."},
 "servers":[{"url":"/api"}],"components":{"securitySchemes":{"bearerAuth":{"type":"http","scheme":"bearer","bearerFormat":"JWT"}},"schemas":schemas},"paths":paths}
import os
json.dump(doc,open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','openapi.json'),'w'),indent=2)
print('wrote openapi.json')

