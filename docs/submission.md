# Medibranch: approach and decisions

## The business challenge

The center grew from one branch to several, but its daily work still depends on phone calls, spreadsheets and paper. Patients cannot trust an appointment, cannot see the queue and do not know when a report is ready. Staff overwrite each other's work, and managers cannot see who changed what. The common cause is the lack of one reliable record that every department shares.

## Problems I prioritized

1. **Double booking and wasted trips.** These break trust before treatment starts.
2. **An invisible queue.** It crowds reception and makes patients miss their turn.
3. **Lost lab progress and undelivered reports.** These delay care.
4. **Unclear money and accountability.** Part payments, refunds and edits need a trail.

I chose depth in these four over covering everything in the brief.

## The solution

- **Booking:** choosing a time holds it for five minutes. If someone else takes it first, the patient is told and picks another. Cancelling a doctor's day blocks the slots, cancels the bookings and messages every affected patient in one step.
- **Queue:** check-in issues a token. The patient's phone shows the number being served, how many are ahead and the expected wait. Patients never see other patients' names.
- **Lab:** each sample has a barcode and moves one step at a time. A technician enters the result and a pathologist approves it. Only then can the patient see it, and a message is sent.
- **Billing:** payments and refunds are separate entries that cannot be edited. The amount due is calculated by the database.
- **Management:** a live comparison of branches and a log of who changed what, and why.
- **One patient record:** any branch can find a patient by number, phone or name.

## Technical decisions and trade-offs

| Decision | Why | Trade-off |
| --- | --- | --- |
| Next.js for screens and API | One codebase and one deployment, with business rules in a separate server layer | The API cannot be scaled separately from the website |
| PostgreSQL with plain SQL | Conditional updates, row locks and constraints prevent conflicts even if the screen is bypassed | More SQL to maintain than with an ORM |
| One conditional update per booking, plus a unique index | Two people cannot get the same slot | The slower request must choose again |
| Idempotency keys | Retrying after a timeout does not book or charge twice | The client must send a key |
| Version numbers on lab samples | An outdated screen cannot overwrite newer work | The user has to repeat the action |
| Messages saved in the same transaction as the change | A message is never sent for a change that failed, or lost for one that succeeded | Delivery happens shortly after, not instantly |
| Refreshing every 3 to 4 seconds | Works on free serverless hosting | More requests than WebSockets |

**Security:** passwords are hashed with scrypt, and session tokens are stored hashed and sent in HttpOnly cookies. Every request is checked for role and branch on the server. Accounts lock for a minute after five wrong passwords. The database rejects edits to the audit log and payments.

## Assumptions

- A doctor sits at one branch per day.
- Patient records are shared across branches, while queues, samples and bills belong to one branch.
- Patients may book before paying.
- Cancelling an unpaid booking voids its bill. A paid one is marked for refund by the cashier.
- Only managers give discounts.

## Known limitations

- SMS is simulated inside the app.
- Reports are text, with no PDF, and cannot be amended after publishing.
- Automated tests use an embedded Postgres that runs transactions one at a time, so load on a real server still needs testing.
- Viewing a record is not logged; only changes are.
- There is no password reset or staff management screen.

## Next steps

Load testing on a Postgres server, a real SMS provider with scheduled retries, versioned PDF reports, access logging for medical records, and financial reports by date range.
