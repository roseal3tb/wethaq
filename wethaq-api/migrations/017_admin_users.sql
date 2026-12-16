-- GP2 account administration (FR-SC-03) and the permission-change history the Auditor reads (FR-AU-01).
-- Closure patch: no new role, portal or requirement. The nine roles, the compatibility matrix (009, FDP-08 §3) and
-- the self-change guard on user_roles stay as they are; this migration adds what the Admin API needs around them.

-- A GP2-only account has no GP1 role. GP1 keeps its six roles; this row gives such an account no GP1 permission
-- (auth.ts PERMISSIONS never lists it, and the GP1 sign-in refuses it). users_legacy_role_sync maps it to nothing.
-- The seed (src/seed.ts insertReferenceData) inserts the same rows, so a reset database has them too.
ALTER TABLE roles DROP CONSTRAINT roles_name_check;
ALTER TABLE roles ADD CONSTRAINT roles_name_check CHECK (name IN ('Planner', 'Dispatcher', 'Receiver', 'Admin', 'Requester', 'Approver', 'GP2 Portal'));
-- Organizations for supplier and carrier accounts (users.org_id is NOT NULL); GP2 never signs with them. Like 007,
-- the rows are added here only to a database that already has reference data (an empty one gets them from the seed
-- or the bootstrap, which require an empty database).
INSERT INTO roles (role_id, name) SELECT 'ROLE-GP2', 'GP2 Portal' WHERE EXISTS (SELECT 1 FROM roles) ON CONFLICT (role_id) DO NOTHING;
INSERT INTO organizations (org_id, name, kind) SELECT v.id, v.name, v.kind FROM (VALUES ('ORG-SUPPLIERS', 'Suppliers', 'supplier'), ('ORG-CARRIERS', 'Carriers', 'carrier')) AS v(id, name, kind)
  WHERE EXISTS (SELECT 1 FROM organizations) ON CONFLICT (org_id) DO NOTHING;

-- Permission-change history: one row per accepted change of an account's portal, roles, scope or status, and per
-- password reset (without the password). Written in the same transaction as the change; append-only.
CREATE TABLE permission_changes (
  change_id   BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id    TEXT NOT NULL,
  target_id   TEXT NOT NULL REFERENCES users(user_id),
  action      TEXT NOT NULL CHECK (action IN ('create', 'update', 'reset_password')),
  before      JSONB,
  after       JSONB NOT NULL,
  request_id  TEXT
);
CREATE INDEX permission_changes_target_idx ON permission_changes(target_id, change_id DESC);
CREATE INDEX permission_changes_at_idx ON permission_changes(at DESC);
CREATE TRIGGER permission_changes_no_update BEFORE UPDATE OR DELETE ON permission_changes FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();

-- An administrator never changes their own portal, scope or status either (SEC-1 extended from user_roles, 009).
-- A scope, portal or status change raises session_version, so the account's old tokens stop working (SEC-6).
CREATE FUNCTION users_access_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.portal IS NOT DISTINCT FROM OLD.portal AND NEW.location_id IS NOT DISTINCT FROM OLD.location_id
     AND NEW.supplier_id IS NOT DISTINCT FROM OLD.supplier_id AND NEW.carrier_id IS NOT DISTINCT FROM OLD.carrier_id
     AND NEW.active IS NOT DISTINCT FROM OLD.active THEN
    RETURN NEW;
  END IF;
  IF coalesce(current_setting('wq.actor_id', true), '') = NEW.user_id THEN
    RAISE EXCEPTION 'ROLE_SELF_CHANGE: an account cannot change its own portal, scope or status' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.session_version := OLD.session_version + 1;
  RETURN NEW;
END
$$;
CREATE TRIGGER users_access_guard BEFORE UPDATE OF portal, location_id, supplier_id, carrier_id, active ON users FOR EACH ROW EXECUTE FUNCTION users_access_guard();

GRANT SELECT ON permission_changes TO wq_app, wq_projector;
GRANT INSERT ON permission_changes TO wq_app;
GRANT USAGE, SELECT ON SEQUENCE permission_changes_change_id_seq TO wq_app;
