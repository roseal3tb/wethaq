-- GF (System Evaluation) demo data on the sandbox database only (synthetic). Same password hash as management@wethaq.demo.
-- GP2-only accounts: GP1 role 'GP2 Portal' (ROLE-GP2, migration 017), never management's GP1 role. A database seeded
-- with an earlier version of this file is corrected by wethaq-api/src/cli/isolate-gp2-demo-accounts.ts.
-- unitA: one account holding Requester + Receiver at LOC-DS (the only combination allowed); auditor1: Auditor.
-- Parts P-1042 (A-Z run), P-1043..P-1049 (reruns): serialized, Critical.
BEGIN;
INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized)
  SELECT 'P-' || g, 'A-Z demo radar module ' || g || ' (synthetic)', 'Lumpy', 'Critical', 'units', true FROM generate_series(1042, 1049) g ON CONFLICT DO NOTHING;
INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, location_id)
  SELECT v.id, v.name, v.email, m.password_hash, 'ROLE-GP2', m.org_id, true, v.loc FROM users m,
    (VALUES ('USR-UNITA', 'Unit A (requester and receiver)', 'unita@wethaq.demo', 'LOC-DS'), ('USR-AUD-1', 'Auditor One', 'auditor1@wethaq.demo', NULL)) AS v(id, name, email, loc)
  WHERE m.email = 'management@wethaq.demo' ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id IN ('USR-UNITA', 'USR-AUD-1');
UPDATE users SET portal = CASE WHEN user_id = 'USR-UNITA' THEN 'unit' ELSE 'ops' END WHERE user_id IN ('USR-UNITA', 'USR-AUD-1');
INSERT INTO user_roles (user_id, role) VALUES ('USR-UNITA', 'Requester'), ('USR-UNITA', 'Receiver'), ('USR-AUD-1', 'Auditor');
COMMIT;
