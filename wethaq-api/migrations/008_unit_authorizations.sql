-- Which parts each requesting unit may request, and how many.
CREATE TABLE unit_authorizations (
  location_id   TEXT NOT NULL REFERENCES locations(location_id),
  part_id       TEXT NOT NULL REFERENCES parts(part_id),
  max_quantity  INTEGER NOT NULL CHECK (max_quantity > 0),
  PRIMARY KEY (location_id, part_id)
);
