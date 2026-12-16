-- Phase 03 demo accounts on the sandbox database (synthetic). Same password hash as management@wethaq.demo.
BEGIN;
INSERT INTO suppliers (supplier_id, name, fabric_identity) VALUES ('SUP-1', 'Gulf Aero Parts (demo)', 'wq-supplier-SUP-1'), ('SUP-2', 'Najd Defence Supply (demo)', 'wq-supplier-SUP-2') ON CONFLICT DO NOTHING;
INSERT INTO users (user_id, name, email, password_hash, role_id, org_id, active, supplier_id)
  SELECT v.id, v.name, v.email, m.password_hash, m.role_id, m.org_id, true, v.sup FROM users m,
    (VALUES ('USR-MGT-2', 'Second Manager', 'management2@wethaq.demo', NULL), ('USR-PROC-1', 'Procurement Officer', 'procurement@wethaq.demo', NULL),
            ('USR-SUP-1', 'Supplier One', 'supplier1@wethaq.demo', 'SUP-1'), ('USR-SUP-2', 'Supplier Two', 'supplier2@wethaq.demo', 'SUP-2')) AS v(id, name, email, sup)
  WHERE m.email = 'management@wethaq.demo' ON CONFLICT DO NOTHING;
DELETE FROM user_roles WHERE user_id IN ('USR-MGT-2', 'USR-PROC-1', 'USR-SUP-1', 'USR-SUP-2');
UPDATE users SET portal = CASE WHEN supplier_id IS NULL THEN 'ops' ELSE 'supplier' END WHERE user_id IN ('USR-MGT-2', 'USR-PROC-1', 'USR-SUP-1', 'USR-SUP-2');
INSERT INTO user_roles (user_id, role) VALUES ('USR-MGT-2', 'Management'), ('USR-PROC-1', 'Procurement'), ('USR-SUP-1', 'Supplier'), ('USR-SUP-2', 'Supplier');
COMMIT;
