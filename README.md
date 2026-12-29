# Medibranch

A web app for a multi-branch diagnostic center: booking without double booking, a live queue, lab samples tracked to an approved report, and a payment ledger. All data is fictional.

## Demo accounts

Every password is `demo1234`. The sign-in page has a button for each one.

| Email | Role | Try this |
| --- | --- | --- |
| patient@medibranch.test | Patient | Book a slot, follow the queue, read a report |
| reception@medibranch.test | Receptionist, Dhanmondi | Check a patient in, call next, order a test |
| doctor@medibranch.test | Doctor | Run the queue, cancel a day |
| lab@medibranch.test | Lab technician | Move a sample and enter its result |
| pathologist@medibranch.test | Pathologist | Approve, return or correct a result |
| cashier@medibranch.test | Cashier | Take part payments, give refunds |
| manager@medibranch.test | Manager, all branches | Compare branches, run a financial report, manage staff, give a discount, read the audit log |
| uttara@medibranch.test | Receptionist, Uttara | See that Dhanmondi's queue is not visible |

## Run it locally

Needs Node.js 20.9 or newer. No database server is required.

```
npm install
npm run dev
```

Open http://localhost:3000. With no `DATABASE_URL`, the app uses an in-memory Postgres (PGlite) that resets when it stops. To keep data, copy `.env.example` to `.env.local` and set `DATABASE_URL` to any Postgres database. Tables and sample data are created on the first request.

## Tests

```
npm test
npm run typecheck
```

The tests cover 50 requests for one slot, retried bookings and payments, held slots, two people pressing "call next", stale lab edits, self-approval, refunds, corrected reports, financial totals, staff accounts, cancelled days, branch access and account lockout. They run on PGlite, which runs transactions one at a time, so they check the rules but not true parallel load on a Postgres server.

## API

Swagger UI is at `/docs` and the OpenAPI file at `/api/openapi`. Both are generated from [lib/routes.ts](lib/routes.ts), the same table that enforces roles and validates input.

## Structure

| Path | Purpose |
| --- | --- |
| `app/api/[...path]/route.ts` | HTTP layer: session, role check, validation, errors |
| `lib/routes.ts` | Every endpoint with its roles and input rules |
| `lib/services.ts` | Business rules, each in one transaction |
| `lib/schema.ts` | Tables, constraints and triggers |
| `components/` | Patient and staff screens |
| `docs/blueprint.html` | Original, wider design plan. The database that was built is shown below |

## Database

```mermaid
erDiagram
  branches ||--o{ users : employs
  users ||--o{ sessions : opens
  users ||--o| patients : "signs in as"
  users ||--o| doctors : "signs in as"
  doctors ||--o{ doctor_schedules : works
  branches ||--o{ doctor_schedules : hosts
  doctors ||--o{ schedule_exceptions : cancels
  doctors ||--o{ slots : offers
  branches ||--o{ slots : hosts
  slots ||--o{ appointments : "one live booking"
  patients ||--o{ appointments : makes
  appointments ||--o| queue_tokens : "checks in"
  appointments ||--o| invoices : bills
  patients ||--o{ invoices : owes
  invoices ||--o{ payments : "ledger rows"
  patients ||--o{ lab_orders : has
  tests ||--o{ lab_orders : defines
  invoices ||--o| lab_orders : bills
  lab_orders ||--o{ report_versions : publishes
  patients ||--o{ outbox_events : about
  outbox_events ||--o| notifications : delivers
  users ||--o{ audit_logs : acts
```

## Known limits

- Screens refresh by polling every 3 to 4 seconds, because Vercel functions do not hold WebSocket connections.
- SMS is simulated: messages appear in the patient portal.
- The message relay runs after each change. If it fails, the event stays queued until the next change.
- Reports are web pages that can be printed or saved as PDF from the browser. No PDF files are stored.
- Managers can reset staff passwords. There is no self-service reset by email, so a patient who forgets a password cannot recover the account.
- Doctor accounts and weekly schedules are set up in the database, not on a screen.
- The shared demo accounts cannot be disabled or have their passwords changed.
