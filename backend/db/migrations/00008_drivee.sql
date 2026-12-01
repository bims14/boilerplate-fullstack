-- +goose Up
CREATE TABLE drivee_shifts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dataset jsonb NOT NULL,
    state jsonb NOT NULL
);
-- +goose Down
DROP TABLE drivee_shifts;
