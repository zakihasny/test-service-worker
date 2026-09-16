CREATE SCHEMA IF NOT EXISTS operations;
CREATE TABLE IF NOT EXISTS operations.schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE operations.sites (
  id uuid PRIMARY KEY, name varchar(120) NOT NULL UNIQUE, city varchar(120) NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE operations.employees (
  id uuid PRIMARY KEY, full_name varchar(120) NOT NULL, email varchar(254) NOT NULL UNIQUE, title varchar(120) NOT NULL,
  site_id uuid NOT NULL REFERENCES operations.sites, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE operations.devices (
  id uuid PRIMARY KEY, asset_tag varchar(64) NOT NULL UNIQUE, name varchar(120) NOT NULL,
  site_id uuid NOT NULL REFERENCES operations.sites, employee_id uuid REFERENCES operations.employees, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE operations.licenses (
  id uuid PRIMARY KEY, issuer varchar(120) NOT NULL, sku varchar(120) NOT NULL, expiry_date date NOT NULL,
  site_id uuid REFERENCES operations.sites, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE operations.jobs (
  id uuid PRIMARY KEY, kind text NOT NULL, idempotency_key varchar(160) NOT NULL UNIQUE, fingerprint char(64) NOT NULL,
  payload jsonb NOT NULL, status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','completed','failed')),
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0), attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  result jsonb, error_code text, error_message text, created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz
);
CREATE TABLE operations.outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, job_id uuid NOT NULL REFERENCES operations.jobs,
  channel text NOT NULL CHECK (channel IN ('commands','dead')), generation integer NOT NULL DEFAULT 0,
  payload jsonb NOT NULL, attempts integer NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz, stream_sequence bigint, UNIQUE (job_id, channel, generation)
);
CREATE TABLE operations.job_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, job_id uuid NOT NULL REFERENCES operations.jobs,
  event text NOT NULL, details jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE operations.license_alerts (
  id uuid PRIMARY KEY, license_id uuid NOT NULL REFERENCES operations.licenses, as_of date NOT NULL,
  threshold_days integer NOT NULL, days_remaining integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (license_id, as_of, threshold_days)
);
CREATE TABLE operations.reports (
  id uuid PRIMARY KEY, job_id uuid NOT NULL UNIQUE REFERENCES operations.jobs, as_of date NOT NULL,
  summary jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_created_idx ON operations.jobs(created_at DESC);
CREATE INDEX outbox_pending_idx ON operations.outbox(available_at,id) WHERE published_at IS NULL;
CREATE INDEX job_events_job_idx ON operations.job_events(job_id,id);
CREATE INDEX license_expiry_idx ON operations.licenses(expiry_date);
CREATE INDEX employees_site_idx ON operations.employees(site_id);
CREATE INDEX devices_employee_idx ON operations.devices(employee_id);
