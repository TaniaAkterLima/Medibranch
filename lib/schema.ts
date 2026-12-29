/** Raise this whenever SCHEMA or BACKFILL changes. Every statement must be safe to run again. */
export const SCHEMA_VERSION = 2;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS branches (id serial PRIMARY KEY, code text UNIQUE NOT NULL, name text NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id serial PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL, full_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('patient','receptionist','doctor','lab_tech','pathologist','cashier','manager')),
  branch_id int REFERENCES branches(id), failed_logins int NOT NULL DEFAULT 0, locked_until timestamptz);
CREATE TABLE IF NOT EXISTS sessions (token_hash text PRIMARY KEY, user_id int NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS patients (
  id serial PRIMARY KEY, mrn text UNIQUE NOT NULL, full_name text NOT NULL, phone text UNIQUE NOT NULL,
  user_id int UNIQUE REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS doctors (
  id serial PRIMARY KEY, user_id int UNIQUE REFERENCES users(id), full_name text NOT NULL, specialty text NOT NULL,
  fee numeric(12,2) NOT NULL CHECK (fee >= 0), avg_minutes int NOT NULL DEFAULT 12);
CREATE TABLE IF NOT EXISTS doctor_schedules (
  id serial PRIMARY KEY, doctor_id int NOT NULL REFERENCES doctors(id), branch_id int NOT NULL REFERENCES branches(id),
  weekday int NOT NULL CHECK (weekday BETWEEN 0 AND 6), start_time time NOT NULL, end_time time NOT NULL,
  slot_minutes int NOT NULL CHECK (slot_minutes > 0), UNIQUE (doctor_id, weekday));
CREATE TABLE IF NOT EXISTS schedule_exceptions (
  id serial PRIMARY KEY, doctor_id int NOT NULL REFERENCES doctors(id), on_date date NOT NULL, reason text NOT NULL,
  created_by int NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (doctor_id, on_date));
CREATE TABLE IF NOT EXISTS slots (
  id serial PRIMARY KEY, doctor_id int NOT NULL REFERENCES doctors(id), branch_id int NOT NULL REFERENCES branches(id),
  start_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','held','booked','blocked')),
  held_by int REFERENCES patients(id), held_until timestamptz, UNIQUE (doctor_id, start_at));
CREATE TABLE IF NOT EXISTS appointments (
  id serial PRIMARY KEY, slot_id int NOT NULL REFERENCES slots(id), patient_id int NOT NULL REFERENCES patients(id),
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','checked_in','completed','no_show','cancelled')),
  idempotency_key text UNIQUE NOT NULL, booked_by int REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS one_live_booking ON appointments(slot_id) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS appointments_patient ON appointments(patient_id);
CREATE TABLE IF NOT EXISTS queue_tokens (
  id serial PRIMARY KEY, appointment_id int UNIQUE NOT NULL REFERENCES appointments(id), doctor_id int NOT NULL REFERENCES doctors(id),
  branch_id int NOT NULL REFERENCES branches(id), queue_date date NOT NULL, token_no int NOT NULL,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','serving','done','skipped')),
  checked_in_at timestamptz NOT NULL DEFAULT now(), called_at timestamptz, UNIQUE (doctor_id, queue_date, token_no));
CREATE UNIQUE INDEX IF NOT EXISTS one_serving ON queue_tokens(doctor_id, queue_date) WHERE status = 'serving';
CREATE TABLE IF NOT EXISTS invoices (
  id serial PRIMARY KEY, patient_id int NOT NULL REFERENCES patients(id), branch_id int NOT NULL REFERENCES branches(id),
  appointment_id int UNIQUE REFERENCES appointments(id), description text NOT NULL,
  total numeric(12,2) NOT NULL CHECK (total >= 0), discount numeric(12,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  paid numeric(12,2) NOT NULL DEFAULT 0 CHECK (paid >= 0),
  due numeric(12,2) GENERATED ALWAYS AS (total - discount - paid) STORED,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','partially_paid','paid','refund_due','void')),
  created_at timestamptz NOT NULL DEFAULT now(), CHECK (paid <= total - discount));
CREATE TABLE IF NOT EXISTS payments (
  id serial PRIMARY KEY, invoice_id int NOT NULL REFERENCES invoices(id), kind text NOT NULL CHECK (kind IN ('payment','refund')),
  amount numeric(12,2) NOT NULL, method text NOT NULL, reason text, idempotency_key text UNIQUE NOT NULL,
  received_by int REFERENCES users(id), created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'payment' AND amount > 0) OR (kind = 'refund' AND amount < 0 AND reason IS NOT NULL)));
CREATE TABLE IF NOT EXISTS tests (id serial PRIMARY KEY, code text UNIQUE NOT NULL, name text NOT NULL, price numeric(12,2) NOT NULL, tat_hours int NOT NULL);
CREATE TABLE IF NOT EXISTS lab_orders (
  id serial PRIMARY KEY, patient_id int NOT NULL REFERENCES patients(id), branch_id int NOT NULL REFERENCES branches(id),
  test_id int NOT NULL REFERENCES tests(id), invoice_id int REFERENCES invoices(id), barcode text UNIQUE NOT NULL,
  status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','collected','received','processing','pending_approval','published')),
  result text, review_note text, entered_by int REFERENCES users(id), approved_by int REFERENCES users(id), published_at timestamptz,
  due_at timestamptz NOT NULL, version int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maker_checker CHECK (approved_by IS NULL OR approved_by <> entered_by));
ALTER TABLE users ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS report_versions (
  id serial PRIMARY KEY, lab_order_id int NOT NULL REFERENCES lab_orders(id), version_no int NOT NULL, result text NOT NULL,
  entered_by int NOT NULL REFERENCES users(id), approved_by int NOT NULL REFERENCES users(id), published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lab_order_id, version_no), CHECK (approved_by <> entered_by));
CREATE TABLE IF NOT EXISTS audit_logs (
  id bigserial PRIMARY KEY, actor_id int REFERENCES users(id), branch_id int REFERENCES branches(id), action text NOT NULL,
  entity text NOT NULL, entity_id int, detail jsonb, reason text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS outbox_events (
  id bigserial PRIMARY KEY, patient_id int NOT NULL REFERENCES patients(id), message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz);
CREATE TABLE IF NOT EXISTS notifications (
  id bigserial PRIMARY KEY, event_id bigint UNIQUE NOT NULL REFERENCES outbox_events(id), patient_id int NOT NULL REFERENCES patients(id),
  message text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE OR REPLACE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
DROP TRIGGER IF EXISTS audit_append_only ON audit_logs;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION reject_change();
DROP TRIGGER IF EXISTS payments_append_only ON payments;
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE ON payments FOR EACH ROW EXECUTE FUNCTION reject_change();
DROP TRIGGER IF EXISTS reports_append_only ON report_versions;
CREATE TRIGGER reports_append_only BEFORE UPDATE OR DELETE ON report_versions FOR EACH ROW EXECUTE FUNCTION reject_change();
`;

/** Gives reports published before versions existed their first version. */
export const BACKFILL = `
INSERT INTO report_versions (lab_order_id, version_no, result, entered_by, approved_by, published_at)
SELECT id, 1, result, entered_by, approved_by, published_at FROM lab_orders WHERE status = 'published'
ON CONFLICT (lab_order_id, version_no) DO NOTHING;
`;
