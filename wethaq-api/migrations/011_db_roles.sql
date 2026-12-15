-- Database roles for GP2 (P0-13; Database Design V1.2 §10.2, FDP-05 §1 and §5). Must: wq_app and wq_projector.
-- wq_app (the portals' API processes) writes operations and attempts but never the projection bookkeeping;
-- wq_projector (the single projector) is the only writer of processed_events and of projection_status.
-- The roles are created without LOGIN and without a password: a deployment grants them to its login users
-- (GRANT wq_app TO <login>), so no secret is kept in the repository. Each later migration that adds GP2 tables
-- grants on them explicitly (projection tables: wq_projector writes, wq_app reads).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wq_app') THEN CREATE ROLE wq_app NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wq_projector') THEN CREATE ROLE wq_projector NOLOGIN; END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO wq_app, wq_projector;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO wq_app, wq_projector;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO wq_app, wq_projector;

-- GP1 legacy tables: the GP1 API code keeps writing them as wq_app until GP2 replaces each screen.
GRANT INSERT, UPDATE, DELETE ON organizations, roles, users, parts, locations, inventory, forecasts, shipments,
  shipment_events, ledger_records, alerts, ledger_operations, revoked_tokens, supply_requests, supply_request_events,
  unit_authorizations, local_ledger_blocks, local_ledger_state TO wq_app;
GRANT UPDATE ON event_checkpoints TO wq_app;
GRANT INSERT ON event_checkpoints TO wq_app;
GRANT INSERT ON audit_log TO wq_app, wq_projector;

-- GP2 reference and identity tables (off-chain, written by the API).
GRANT INSERT, UPDATE ON suppliers, carriers TO wq_app;
GRANT INSERT, DELETE ON user_roles TO wq_app;

-- Operations: the API creates them (TX1) and records commit status; the projector records projection progress.
GRANT INSERT ON operations TO wq_app;
GRANT UPDATE (state, rule, result, lease_owner, lease_until, resolved_at) ON operations TO wq_app;
GRANT UPDATE (projection_status, projected_at) ON operations TO wq_projector;
GRANT INSERT, UPDATE ON operation_attempts TO wq_app;
GRANT INSERT, UPDATE ON holds TO wq_app;
GRANT UPDATE (state, resolved_at) ON holds TO wq_projector;

-- Projection bookkeeping: the projector only.
GRANT INSERT ON processed_events TO wq_projector;
GRANT INSERT, UPDATE ON event_checkpoints TO wq_projector;
GRANT INSERT ON integrity_findings TO wq_projector, wq_app;
GRANT UPDATE (status, note) ON integrity_findings TO wq_app;

-- GP2 projection and notices.
GRANT INSERT, UPDATE ON ledger_state TO wq_projector;
GRANT INSERT, UPDATE, DELETE ON ledger_state_rebuild TO wq_projector;
GRANT INSERT ON gp2_events TO wq_app, wq_projector;
GRANT INSERT ON local_supply_blocks TO wq_app;
