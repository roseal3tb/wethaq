-- F-03: open shortfall needs raised before the DBC-33 chaincode upgrade (legacy). Read only.
-- They keep the old rules: CC-14 needs a manager other than raised_by; CC-15 needs a Procurement actor other than
-- decided_by. Run before and after the upgrade; compare with the pn~ keys on the ledger (blockcheck).
SELECT need_id, request_id, status, raised_by, decided_by, unordered_qty, on_order_qty
FROM purchase_needs
WHERE source = 'shortfall'
  AND raised_by IS DISTINCT FROM 'system'
  AND status IN ('Raised', 'Approved', 'Partially Ordered')
ORDER BY status, need_id;
