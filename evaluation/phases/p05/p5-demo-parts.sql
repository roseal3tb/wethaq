-- Sandbox only (Phase 05 runs): more synthetic parts for repeated E2E-P5 runs. Same group as SP-061..075.
BEGIN;
INSERT INTO parts (part_id, name, demand_class, criticality, unit, serialized)
  SELECT 'SP-' || lpad(g::text, 3, '0'), 'GP2 demo part ' || g || ' (synthetic)', 'Lumpy', 'Standard', 'units', false FROM generate_series(76, 85) g ON CONFLICT DO NOTHING;
COMMIT;
