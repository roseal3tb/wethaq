-- GP2 demo reference data for a fresh sandbox (synthetic), applied after: npm run migrate && npm run seed -- --reset
-- Suppliers SUP-1/2 and carriers CAR-1/2 (no API creates them in this scope), and the GP2 demo accounts used by the
-- evaluation scripts and E-04/E-06. Accounts reuse management@wethaq.demo's password hash, so they share DEMO_PASSWORD.
-- The fabric_identity names match fabric/role-identities.conf (enrolled by fabric/up.sh). Idempotent.
-- GP2-only accounts: GP1 role 'GP2 Portal' (ROLE-GP2, migration 017), never management's GP1 role. A database seeded
-- with an earlier version of this file is corrected by wethaq-api/src/cli/isolate-gp2-demo-accounts.ts.

BEGIN;
INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Gulf Aero Parts (demo)', 'wq-supplier-SUP-1'), ('SUP-2', 'Najd Defence Supply (demo)', 'wq-supplier-SUP-2') ON CONFLICT DO NOTHING;
INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, supplier_id)
  SELECT v.id, v.name, v.email, m.password_hash, 'ROLE-GP2', m.org_id, true, v.sup FROM users m,
    (VALUES ('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', NULL), ('USR-PROC-1', 'Procurement Officer', 'procurement@wethaq.demo', NULL),
            ('USR-SUP-1', 'Supplier One', 'supplier1@wethaq.demo', 'SUP-1'), ('USR-SUP-2', 'Supplier Two', 'supplier2@wethaq.demo', 'SUP-2')) AS v(id, name, email, sup)
  WHERE m.email = 'management@wethaq.demo' ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id IN ('USR-MGT-2', 'USR-PROC-1', 'USR-SUP-1', 'USR-SUP-2');
UPDATE users SET portal = CASE WHEN supplier_id IS NULL THEN 'ops' ELSE 'supplier' END WHERE user_id IN ('USR-MGT-2', 'USR-PROC-1', 'USR-SUP-1', 'USR-SUP-2');
INSERT INTO user_roles (user_id, role) VALUES ('USR-MGT-2', 'Management'), ('USR-PROC-1', 'Procurement'), ('USR-SUP-1', 'Supplier'), ('USR-SUP-2', 'Supplier');
COMMIT;

BEGIN;
INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-1', 'Riyadh Freight (demo)', 'wq-delivery-CAR-1'), ('CAR-2', 'Eastern Haulage (demo)', 'wq-delivery-CAR-2') ON CONFLICT DO NOTHING;
INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, location_id, carrier_id)
  SELECT v.id, v.name, v.email, m.password_hash, 'ROLE-GP2', m.org_id, true, v.loc, v.car FROM users m,
    (VALUES ('USR-RCV-DS', 'Unit Receiver DS', 'receiver.ds@wethaq.demo', 'LOC-DS', NULL), ('USR-RCV-DC', 'Unit Receiver DC', 'receiver.dc@wethaq.demo', 'LOC-DC', NULL),
            ('USR-CAR-1', 'Carrier One', 'carrier1@wethaq.demo', NULL, 'CAR-1'), ('USR-CAR-2', 'Carrier Two', 'carrier2@wethaq.demo', NULL, 'CAR-2')) AS v(id, name, email, loc, car)
  WHERE m.email = 'management@wethaq.demo' ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id IN ('USR-RCV-DS', 'USR-RCV-DC', 'USR-CAR-1', 'USR-CAR-2');
UPDATE users SET portal = CASE WHEN carrier_id IS NULL THEN 'unit' ELSE 'delivery' END WHERE user_id IN ('USR-RCV-DS', 'USR-RCV-DC', 'USR-CAR-1', 'USR-CAR-2');
INSERT INTO user_roles (user_id, role) VALUES ('USR-RCV-DS', 'Receiver'), ('USR-RCV-DC', 'Receiver'), ('USR-CAR-1', 'Delivery'), ('USR-CAR-2', 'Delivery');
INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized)
  SELECT 'SP-' || lpad(g::text, 3, '0'), 'GP2 demo part ' || g || ' (synthetic)', 'Lumpy', 'Standard', 'units', false FROM generate_series(61, 75) g ON CONFLICT DO NOTHING;
UPDATE parts SET serialized = true WHERE part_id IN ('SP-062', 'SP-067');
COMMIT;
