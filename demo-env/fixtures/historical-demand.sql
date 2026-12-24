-- WETHAQ demo fixture — synthetic historical approved demand (LOCAL eval DB only).
--
-- PURPOSE: give the forecasting service a real monthly demand history so it
-- produces non-zero, item-level forecasts during E-04/E-06 and the defence.
--
-- SCOPE / SAFETY: this is clearly-labelled DEMONSTRATION data for the isolated
-- local-evaluation database (demo-env). It is NOT the team's Fabric ledger and
-- NOT the shared team database. Rows are written directly to the read model
-- (supply_requests) with a fixed request-id prefix 'RQ-HX-' and ledger_block 0
-- so they are easy to identify and never collide with real ledger-projected
-- requests. Running it against any non-demo database is not intended.
--
-- IDEMPOTENT: re-running inserts nothing new (ON CONFLICT DO NOTHING) and
-- re-authorises the same policies. Safe to apply on every bring-up.
--
-- WHAT IT WRITES:
--   1. Authorised policies for the demo parts (so part_lead_days.in_scope=true,
--      the forecast's scope filter).
--   2. 12 months (2026-01 .. 2026-12) of approved 'supply' requests per part,
--      with a base level + mild trend + seasonal variation, all deterministic.

BEGIN;

-- Demo parts the forecast should cover (must exist in `parts`).
CREATE TEMP TABLE _demo_parts (part_id text, base int, trend numeric, amp int) ON COMMIT DROP;
INSERT INTO _demo_parts VALUES
  ('SP-004', 20, 0.8, 6),
  ('SP-003', 14, 0.5, 4),
  ('SP-002', 30, 1.1, 8),
  ('SP-007', 10, 0.3, 3),
  ('SP-013', 25, 0.6, 5);

-- 1) Authorise the demo parts at the demo unit (ledger projection row) so they
--    are in forecast scope. Idempotent upsert.
INSERT INTO policies (unit_location_id, part_id, authorized, monthly_quota, valid_from, set_by, ledger_block, ledger_tx_index)
SELECT 'LOC-DS', p.part_id, true, 1000, DATE '2026-01-01', 'USR-MGT-2', 0, 0
  FROM _demo_parts p
  JOIN parts x ON x.part_id = p.part_id
ON CONFLICT (unit_location_id, part_id) DO UPDATE SET authorized = true;

-- 2) Monthly approved demand, 2026-01 .. 2026-12, deterministic per part.
--    qty = round(base + trend*(m-1) + amp*sin(2*pi*m/12)), floored at 1.
INSERT INTO supply_requests (
  request_id, part_id, requested_qty, approved_qty, received_qty, location_id, warehouse_id,
  priority, status, ledger_kind, reason_code, reason_hash, approval_month,
  ledger_block, requested_by, requested_at
)
SELECT
  format('RQ-HX-%s-%s', replace(p.part_id,'-',''), to_char(make_date(2026, m, 1), 'YYYYMM')) AS request_id,
  p.part_id,
  GREATEST(1, round(p.base + p.trend*(m-1) + p.amp*sin(2*pi()*m/12.0)))::int AS requested_qty,
  GREATEST(1, round(p.base + p.trend*(m-1) + p.amp*sin(2*pi()*m/12.0)))::int AS approved_qty,
  GREATEST(1, round(p.base + p.trend*(m-1) + p.amp*sin(2*pi()*m/12.0)))::int AS received_qty,  -- Closed – Fulfilled: fully received
  'LOC-DS', 'LOC-CW',
  'Routine', 'Closed – Fulfilled', 'supply', 'OPERATIONAL_NEED',
  repeat('a', 64),                                   -- synthetic reason hash (demo)
  to_char(make_date(2026, m, 1), 'YYYY-MM'),         -- approval_month
  0,                                                 -- ledger_block (demo marker)
  'USR-MGT-2',
  make_date(2026, m, 28)::timestamptz
FROM _demo_parts p
CROSS JOIN generate_series(1, 12) AS m
JOIN parts x ON x.part_id = p.part_id
ON CONFLICT (request_id) DO NOTHING;

COMMIT;

-- Summary of what is now visible to the forecaster.
SELECT part_id, count(*) AS months, min(month) AS first, max(month) AS last, sum(approved_qty) AS total_qty
  FROM approved_demand_monthly
 WHERE part_id IN (SELECT part_id FROM (VALUES ('SP-004'),('SP-003'),('SP-002'),('SP-007'),('SP-013')) v(part_id))
 GROUP BY part_id ORDER BY part_id;
