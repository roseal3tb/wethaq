-- GP2 portals and roles (P0-11; Database Design V1.2 §5.1, FDP-08, DESIGN_BASELINE).
-- Nine roles in four portals. A GP2 account belongs to one portal and holds its roles in user_roles; the only
-- combination allowed is Requester + Receiver of the same unit. GP1 keeps users.role_id and its six role names for
-- its own screens (GP1 legacy, read-only in GP2): a trigger maps each GP1 role to its GP2 role, so seeded and
-- existing accounts get a GP2 role without deleting anything.

CREATE TABLE suppliers (
  supplier_id     TEXT PRIMARY KEY CHECK (supplier_id ~ '^[A-Za-z0-9-]{1,64}$'),
  name            TEXT NOT NULL UNIQUE,
  fabric_identity TEXT NOT NULL UNIQUE,   -- the role identity in ca-org3 (fabric/role-identities.conf)
  active          BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE carriers (
  carrier_id      TEXT PRIMARY KEY CHECK (carrier_id ~ '^[A-Za-z0-9-]{1,64}$'),
  name            TEXT NOT NULL UNIQUE,
  fabric_identity TEXT NOT NULL UNIQUE,   -- the role identity in ca-org4
  active          BOOLEAN NOT NULL DEFAULT TRUE
);

-- GP1 rows keep NULL; GP2 rows say which side of the supply loop they are.
ALTER TABLE organizations ADD COLUMN kind TEXT CHECK (kind IN ('operations', 'units', 'supplier', 'carrier'));
ALTER TABLE locations ADD COLUMN kind TEXT CHECK (kind IN ('warehouse', 'unit'));

ALTER TABLE users ADD COLUMN portal TEXT CHECK (portal IN ('ops', 'unit', 'supplier', 'delivery'));
ALTER TABLE users ADD COLUMN supplier_id TEXT REFERENCES suppliers(supplier_id);
ALTER TABLE users ADD COLUMN carrier_id TEXT REFERENCES carriers(carrier_id);

CREATE TABLE user_roles (
  user_id    TEXT NOT NULL REFERENCES users(user_id),
  role       TEXT NOT NULL CHECK (role IN ('Requester', 'Receiver', 'Management', 'Warehouse', 'Procurement', 'Admin', 'Auditor', 'Supplier', 'Delivery')),
  granted_by TEXT,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);
CREATE INDEX user_roles_role_idx ON user_roles(role);

CREATE FUNCTION wq_role_portal(role TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE role
    WHEN 'Requester' THEN 'unit' WHEN 'Receiver' THEN 'unit'
    WHEN 'Supplier' THEN 'supplier' WHEN 'Delivery' THEN 'delivery'
    ELSE 'ops' END
$$;

-- The compatibility matrix (FDP-08 §3) and the scope each role needs, checked at commit for one account.
CREATE FUNCTION wq_check_user_roles(uid TEXT) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r TEXT[];
  u RECORD;
BEGIN
  SELECT array_agg(role ORDER BY role) INTO r FROM user_roles WHERE user_id = uid;
  IF r IS NULL THEN RETURN; END IF;
  SELECT portal, location_id, supplier_id, carrier_id INTO u FROM users WHERE user_id = uid;
  IF array_length(r, 1) > 1 AND r <> ARRAY['Receiver', 'Requester'] THEN
    RAISE EXCEPTION 'ROLE_COMBINATION_NOT_ALLOWED: % (only Requester + Receiver may be combined)', array_to_string(r, ' + ') USING ERRCODE = 'check_violation';
  END IF;
  IF u.portal IS NULL OR EXISTS (SELECT 1 FROM unnest(r) x WHERE wq_role_portal(x) <> u.portal) THEN
    RAISE EXCEPTION 'ROLE_PORTAL_MISMATCH: roles % do not belong to portal %', array_to_string(r, ' + '), coalesce(u.portal, '(none)') USING ERRCODE = 'check_violation';
  END IF;
  IF (r && ARRAY['Requester', 'Receiver']) AND u.location_id IS NULL THEN
    RAISE EXCEPTION 'ROLE_SCOPE_MISSING: Requester and Receiver need a unit (users.location_id)' USING ERRCODE = 'check_violation';
  END IF;
  IF 'Supplier' = ANY (r) AND u.supplier_id IS NULL THEN
    RAISE EXCEPTION 'ROLE_SCOPE_MISSING: Supplier needs users.supplier_id' USING ERRCODE = 'check_violation';
  END IF;
  IF 'Delivery' = ANY (r) AND u.carrier_id IS NULL THEN
    RAISE EXCEPTION 'ROLE_SCOPE_MISSING: Delivery needs users.carrier_id' USING ERRCODE = 'check_violation';
  END IF;
END
$$;

CREATE FUNCTION user_roles_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM wq_check_user_roles(CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END);
  RETURN NULL;
END
$$;
-- Deferred to commit, so an account's roles can be replaced in one transaction.
CREATE CONSTRAINT TRIGGER user_roles_compatible AFTER INSERT OR UPDATE OR DELETE ON user_roles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION user_roles_check();
CREATE CONSTRAINT TRIGGER users_roles_scope AFTER UPDATE OF portal, location_id, supplier_id, carrier_id ON users
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION user_roles_check();

-- An administrator never changes their own roles (FDP-08 §6, SEC-1). The API sets wq.actor_id for the transaction
-- (SET LOCAL); a change with no actor set is a migration or the seed.
-- A role change also raises session_version, so tokens issued with the old roles stop working (SEC-6).
CREATE FUNCTION user_roles_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  uid TEXT := CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
BEGIN
  IF coalesce(current_setting('wq.actor_id', true), '') = uid THEN
    RAISE EXCEPTION 'ROLE_SELF_CHANGE: an account cannot change its own roles' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE users SET session_version = session_version + 1 WHERE user_id = uid;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER user_roles_guard BEFORE INSERT OR UPDATE OR DELETE ON user_roles FOR EACH ROW EXECUTE FUNCTION user_roles_guard();

-- GP1 legacy mapping (Database Design V1.2 §2): Planner and Dispatcher -> Warehouse, Approver -> Management,
-- Requester, Receiver and Admin keep their names. A GP1 Receiver account has no unit, so it gets no GP2 role until
-- an administrator gives it one (the role needs a unit). Runs when a GP1 account is created or its GP1 role changes.
CREATE FUNCTION users_legacy_role_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  legacy TEXT;
  mapped TEXT;
BEGIN
  SELECT name INTO legacy FROM roles WHERE role_id = NEW.role_id;
  mapped := CASE legacy
    WHEN 'Planner' THEN 'Warehouse' WHEN 'Dispatcher' THEN 'Warehouse' WHEN 'Approver' THEN 'Management'
    WHEN 'Requester' THEN 'Requester' WHEN 'Receiver' THEN 'Receiver' WHEN 'Admin' THEN 'Admin' END;
  IF mapped IS NULL THEN RETURN NULL; END IF;
  DELETE FROM user_roles WHERE user_id = NEW.user_id;
  UPDATE users SET portal = wq_role_portal(mapped) WHERE user_id = NEW.user_id AND portal IS DISTINCT FROM wq_role_portal(mapped);
  IF mapped IN ('Requester', 'Receiver') AND NEW.location_id IS NULL THEN RETURN NULL; END IF;
  INSERT INTO user_roles (user_id, role, granted_by) VALUES (NEW.user_id, mapped, 'gp1-legacy');
  RETURN NULL;
END
$$;
CREATE TRIGGER users_legacy_role_sync AFTER INSERT OR UPDATE OF role_id ON users FOR EACH ROW EXECUTE FUNCTION users_legacy_role_sync();

-- Existing accounts.
UPDATE users SET role_id = role_id;
