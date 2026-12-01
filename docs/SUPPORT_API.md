# Support API (backend phase)

The support API stores one conversation per request. Registered users authenticate with the existing user token. Guests verify an email address and use a separate, expiring support session token. Admin endpoints are protected by the existing admin middleware.

## Request rules

- Every request creation and reply must include an `Idempotency-Key` header containing 8–100 letters, digits, dots, underscores, colons, or hyphens. Reusing a key for the same requester/ticket returns the existing record instead of duplicating it.
- Topics: `ACCOUNT_ACCESS`, `TECHNICAL_ISSUE`, `PRIVACY_DATA`, `OTHER`.
- Subjects are 5–120 characters. Messages are 1–5,000 characters for replies and 10–5,000 for the initial request.
- Initial support is text-only. Do not submit private family content or media.
- API responses never include internal notes for user or guest routes.
- Guest emails are verified before the ticket becomes visible to the admin queue. Ticket numbers are references, not access credentials.

## Registered-user endpoints

All require `Authorization: Bearer <user-token>`.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/support/requests` | Create a request |
| `GET` | `/api/support/requests?page=1&limit=20` | List only the signed-in user’s requests |
| `GET` | `/api/support/requests/by-number/:ticketNumber` | Read one owned request by its reference (used by support notification links) |
| `GET` | `/api/support/requests/:ticketId` | Read one owned request and public messages |
| `POST` | `/api/support/requests/:ticketId/messages` | Reply to an owned request |

Create body: `{ "category": "TECHNICAL_ISSUE", "subject": "Upload does not finish", "message": "..." }`.

Reply body: `{ "message": "..." }`.

## Guest endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/support/guest/requests` | Create a pending request and send email verification |
| `POST` | `/api/support/guest/access/exchange` | Exchange a one-time email token for a 14-day guest session |
| `POST` | `/api/support/guest/access-link` | Request a generic email access link using ticket number and email |
| `GET` | `/api/support/guest/requests/:ticketNumber` | Read the verified guest’s request and public messages |
| `POST` | `/api/support/guest/requests/:ticketNumber/messages` | Reply using the guest session |
| `DELETE` | `/api/support/guest/requests/:ticketNumber/access` | Revoke the current guest session |

Guest creation body: `{ "email": "guest@example.com", "name": "Guest", "category": "OTHER", "subject": "Question", "message": "..." }`.

Guest access-link body: `{ "ticketNumber": "SO-20261130-0123456789ABCDEF", "email": "guest@example.com" }`. Ticket references include a random 64-bit suffix. The response is intentionally the same whether or not the request matches an account, to avoid exposing ticket existence.

The token in the verification/access email must be posted to `/guest/access/exchange`; do not redeem it with a `GET`. Store the returned session token in a secure, HttpOnly cookie in the future web app, remove the one-time token from the browser URL after exchange, and send the guest session as a bearer token only from the server-side proxy.

## Admin endpoints

These are mounted under `/api/admin` after the existing admin authentication middleware.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/support/summary` | Queue counts for new, needs attention, waiting for user, unassigned, and failed email delivery |
| `GET` | `/api/admin/support/email-outbox/failed?page=1&limit=25` | Paginated failed email jobs safe to inspect and retry |
| `POST` | `/api/admin/support/email-outbox/:outboxId/retry` | Requeue a permanently failed email after its cause is fixed |
| `GET` | `/api/admin/support/tickets` | Paginated queue; filters: `status`, `priority`, `category`, `search`, `assigned=me|unassigned` |
| `GET` | `/api/admin/support/tickets/:ticketId` | Read ticket including internal notes |
| `POST` | `/api/admin/support/tickets/:ticketId/messages` | Send a public reply or an internal note |
| `PATCH` | `/api/admin/support/tickets/:ticketId` | Change `status`, `priority`, or `assignedTo` (`me` or `null`) |

Admin reply body: `{ "message": "...", "isInternal": false }`. Internal notes are audited but never emailed or exposed to requesters. Public replies notify registered users in-app and by email; guest replies get a secure access link by email.

Statuses: `OPEN`, `WAITING_FOR_USER`, `WAITING_FOR_SUPPORT`, `SOLVED`, `CLOSED`. Requester responses map internal `WAITING_FOR_SUPPORT` to user-facing `OPEN`; users never receive the admin assignment, requester verification fields, idempotency keys, or internal notes. A requester reply reopens a solved request. Closed requests remain readable but cannot be replied to; create a new request for follow-up.

## Email delivery and rate limiting

Email events are written to the database outbox in the same transaction as the ticket/message, then sent by the backend worker. Failures retry with backoff up to 10 attempts; messages remain available in the app even if email delivery is delayed. `SUPPORT_EMAIL` receives new-request notices and falls back to `ADMIN_EMAIL`.

The admin failed-delivery list includes a sanitized SMTP error code and response code when available. It never stores the SMTP response text or credentials. A job showing `sent` means the SMTP provider accepted the message; it does not guarantee delivery to the recipient's inbox.

Socket.IO connections require the same bearer token used by the API, passed as `auth: { token }` in the Socket.IO handshake. The backend places a connection in the verified user's notification room; clients cannot choose another user's room ID.

Guest submissions/access links use database-backed, HMAC-keyed rate counters. Current limits are 5 guest submissions per email per hour, 5 access-link requests per email per hour, and 40 replies per account or ticket per hour, with additional IP limits.

Set `SUPPORT_OUTBOX_ENCRYPTION_KEY` to a stable random secret of at least 32 characters in each environment. It encrypts queued email payloads, including one-time guest links. The backend currently falls back to `JWT_SECRET` if the dedicated key is absent; keeping the dedicated key stable allows queued email to remain readable if JWT keys rotate.

## Migration and test safety

The schema and migration add support-only tables. Apply migrations only to a dedicated development/test database while developing. Do not run them against the production database until the backend and support policy are reviewed and approved.

Run backend unit tests with `npm test`. Run Prisma validation/client generation with `npx prisma validate` and `npx prisma generate`; neither command applies migrations.
