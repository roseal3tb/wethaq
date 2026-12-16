-- Phase 04 demo data on the sandbox database (synthetic). Same password hash as management@wethaq.demo.
-- Carriers CAR-1 (enrolled Fabric identity wq-delivery-CAR-1) and CAR-2 (no Fabric identity is enrolled for it: used
-- only to show that another carrier gets 404); unit receivers for LOC-DS and LOC-DC; parts SP-061..SP-075 for the runs.
BEGIN;
INSERT INTO carriers (carrier_id, name, fabric_identity) VALUES ('CAR-1', 'Riyadh Freight (demo)', 'wq-delivery-CAR-1'), ('CAR-2', 'Eastern Haulage (demo)', 'wq-delivery-CAR-2') ON CONFLICT DO NOTHING;
INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, location_id, carrier_id)
  SELECT v.id, v.name, v.email, m.password_hash, m.role_id, m.org_id, true, v.loc, v.car FROM users m,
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
