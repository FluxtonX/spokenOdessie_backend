const test = require("node:test");
const assert = require("node:assert/strict");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "support-test-secret-that-is-long-enough-2026";
process.env.SUPPORT_OUTBOX_ENCRYPTION_KEY = "support-outbox-test-key-that-is-long-enough-2026";
process.env.SUPPORT_EMAIL = "";
process.env.ADMIN_EMAIL = "";

const service = require("../../src/modules/support/support.service");
const outbox = require("../../src/modules/support/support.emailOutbox");
const security = require("../../src/modules/support/support.security");

test("support request validation restricts categories, lengths, and idempotency keys", () => {
  assert.equal(service.validateNewRequest({ category: "OTHER", subject: "A useful subject", body: "This is a detailed support request." }), null);
  assert.match(service.validateNewRequest({ category: "FAMILY_PRIVATE", subject: "A useful subject", body: "This is a detailed support request." }), /topic/);
  assert.match(service.validateNewRequest({ category: "OTHER", subject: "bad", body: "This is a detailed support request." }), /Subject/);
  assert.equal(service.validateIdempotencyKey("request-1234"), true);
  assert.equal(service.validateIdempotencyKey("bad"), false);
});

test("support email payload encryption hides contents and detects tampering", () => {
  const payload = { toEmail: "guest@example.com", actionUrl: "https://example.com/access?token=secret" };
  const encrypted = security.encryptEmailPayload(payload);
  assert.equal(encrypted.includes("secret"), false);
  assert.deepEqual(security.decryptEmailPayload(encrypted), payload);
  assert.throws(() => security.decryptEmailPayload(`${encrypted.slice(0, -2)}aa`));
});

test("guest requests remain pending until a one-time verified link is exchanged", async () => {
  const guestTokens = [];
  const outboxRows = [];
  let createdTicket;
  const tx = {
    supportTicket: { create: async ({ data }) => { createdTicket = { id: "ticket-1", ...data, createdAt: new Date(), updatedAt: new Date() }; return createdTicket; } },
    supportGuestToken: {
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }) => { const row = { id: `token-${guestTokens.length + 1}`, ...data }; guestTokens.push(row); return row; },
    },
    supportEmailOutbox: { create: async ({ data }) => { outboxRows.push(data); return data; } },
  };
  let existing = null;
  const prisma = {
    supportTicket: { findUnique: async () => existing },
    $transaction: async (callback) => callback(tx),
  };
  const result = await service.createGuestTicket({
    email: " Guest@Example.com ", name: "Guest", category: "OTHER",
    subject: "Cannot sign in", body: "I cannot sign in to the website and need help.", idempotencyKey: "guest-request-0001",
  }, { prisma, now: new Date("2026-11-30T12:00:00.000Z") });

  assert.equal(result.verificationRequired, true);
  assert.equal(createdTicket.status, "PENDING_EMAIL_VERIFICATION");
  assert.equal(createdTicket.requesterEmail, "guest@example.com");
  assert.equal(guestTokens[0].purpose, "EMAIL_VERIFICATION");
  assert.equal(outboxRows.length, 1);
  const email = security.decryptEmailPayload(outboxRows[0].payloadEncrypted);
  const rawToken = new URL(email.actionUrl).searchParams.get("token");
  assert.equal(security.hashToken(rawToken), guestTokens[0].tokenHash);
  assert.equal(outboxRows[0].payloadEncrypted.includes(rawToken), false);

  existing = createdTicket;
  const retry = await service.createGuestTicket({
    email: "guest@example.com", name: "Guest", category: "OTHER",
    subject: "Cannot sign in", body: "I cannot sign in to the website and need help.", idempotencyKey: "guest-request-0001",
  }, { prisma });
  assert.equal(retry.duplicate, true);
  assert.equal(outboxRows.length, 1);
});

test("guest verification links exchange once and create a hashed session token", async () => {
  const rawVerificationToken = "verification-token-for-support-test-123456";
  let consumed = false;
  let sessionRow;
  const ticket = { id: "ticket-2", ticketNumber: "SO-20261130-A1B2C3D4", requesterEmail: "guest@example.com", status: "PENDING_EMAIL_VERIFICATION", guestEmailVerifiedAt: null };
  const tx = {
    supportGuestToken: {
      findFirst: async () => consumed ? null : ({ id: "verify-1", purpose: "EMAIL_VERIFICATION", ticket }),
      updateMany: async () => { if (consumed) return { count: 0 }; consumed = true; return { count: 1 }; },
      create: async ({ data }) => { sessionRow = data; return data; },
    },
    supportTicket: { updateMany: async () => ({ count: 1 }) },
  };
  const prisma = { $transaction: async (callback) => callback(tx) };
  const first = await service.exchangeGuestLink(rawVerificationToken, { prisma, now: new Date("2026-11-30T12:00:00.000Z") });
  assert.equal(first.ticketNumber, ticket.ticketNumber);
  assert.ok(first.accessToken);
  assert.notEqual(sessionRow.tokenHash, first.accessToken);
  assert.equal(sessionRow.purpose, "SESSION");
  const second = await service.exchangeGuestLink(rawVerificationToken, { prisma });
  assert.equal(second, null);
});

test("user ticket lookup is scoped to the authenticated account", async () => {
  let query;
  const prisma = { supportTicket: { findFirst: async (value) => { query = value; return null; } } };
  await service.getUserTicket({ userId: "user-a", ticketId: "ticket-b" }, { prisma });
  assert.deepEqual(query.where, { id: "ticket-b", requesterUserId: "user-a" });
  assert.deepEqual(query.include.messages.where, { isInternal: false });
});

test("user ticket lookup by reference is scoped to the authenticated account", async () => {
  let query;
  const prisma = { supportTicket: { findFirst: async (value) => { query = value; return null; } } };
  await service.getUserTicketByNumber({ userId: "user-a", ticketNumber: "SO-20261130-0123456789ABCDEF" }, { prisma });
  assert.deepEqual(query.where, { ticketNumber: "SO-20261130-0123456789ABCDEF", requesterUserId: "user-a" });
  assert.deepEqual(query.include.messages.where, { isInternal: false });
});

test("opening an admin request marks it read without overriding a newer requester reply", async () => {
  const lastMessageAt = new Date("2026-11-30T12:00:00.000Z");
  let updateQuery;
  const ticket = { id: "ticket-admin", ticketNumber: "SO-20261130-0123456789ABCDEF", adminUnread: true, lastMessageAt, messages: [] };
  const prisma = {
    $transaction: async (callback) => callback({
      supportTicket: {
        findFirst: async () => ticket,
        updateMany: async (query) => { updateQuery = query; return { count: 1 }; },
      },
    }),
  };
  const result = await service.getAdminTicket("ticket-admin", { prisma });
  assert.equal(updateQuery.where.lastMessageAt, lastMessageAt);
  assert.equal(updateQuery.data.adminUnread, false);
  assert.equal(result.adminUnread, false);
});

test("admin inbox summary exposes read and response totals without workflow status labels", async () => {
  const whereQueries = [];
  const prisma = {
    supportTicket: { count: async ({ where }) => { whereQueries.push(where); return 3; } },
    supportEmailOutbox: { count: async () => 0 },
  };
  const result = await service.getAdminQueueSummary({ prisma });
  assert.deepEqual(result, { unread: 3, read: 3, unresponded: 3, responded: 3, failedEmails: 0 });
  assert.ok(whereQueries.some((where) => where.adminUnread === true));
  assert.ok(whereQueries.some((where) => where.adminUnread === false));
  assert.ok(whereQueries.some((where) => where.adminNeedsReply === true));
  assert.ok(whereQueries.some((where) => where.adminNeedsReply === false));
  assert.ok(whereQueries.every((where) => where.status.not === "PENDING_EMAIL_VERIFICATION"));
});

test("a requester reply becomes unread and marks support as needing a reply", async () => {
  const ticket = { id: "ticket-reply", status: "WAITING_FOR_USER", ticketNumber: "SO-20261130-12345678" };
  let ticketUpdate;
  const tx = {
    supportTicket: {
      findUnique: async () => ticket,
      update: async ({ data }) => { ticketUpdate = data; return { ...ticket, ...data }; },
    },
    supportMessage: { create: async ({ data }) => ({ id: "requester-message", ...data }) },
  };
  const prisma = {
    supportMessage: { findUnique: async () => null },
    $transaction: async (callback) => callback(tx),
  };
  await service.addRequesterMessage({
    ticket, senderType: "REQUESTER", userId: "user-1", email: "user@example.com",
    body: "I tried that and still need help.", idempotencyKey: "requester-reply-0001",
  }, { prisma, now: new Date("2026-11-30T12:01:00.000Z") });
  assert.equal(ticketUpdate.status, "OPEN");
  assert.equal(ticketUpdate.adminUnread, true);
  assert.equal(ticketUpdate.adminNeedsReply, true);
});

test("requester responses hide internal ticket fields and simplify admin-only statuses", async () => {
  const prisma = { supportTicket: { findFirst: async () => ({
    id: "ticket-owned", ticketNumber: "SO-20261130-0123456789ABCDEF", category: "OTHER",
    subject: "A support question", status: "WAITING_FOR_SUPPORT", requesterEmail: "user@example.com",
    assignedAdminEmail: "admin@example.com", idempotencyKey: "secret-key", priority: "URGENT",
    messages: [{ id: "public-message", senderType: "ADMIN", senderName: "Support", body: "We can help.", createdAt: new Date() }],
  }) } };
  const ticket = await service.getUserTicket({ userId: "user-a", ticketId: "ticket-owned" }, { prisma });
  assert.equal(ticket.status, "OPEN");
  assert.equal(ticket.requesterEmail, undefined);
  assert.equal(ticket.assignedAdminEmail, undefined);
  assert.equal(ticket.idempotencyKey, undefined);
  assert.equal(ticket.priority, undefined);
  assert.equal(ticket.messages.length, 1);
});

test("authenticated requests use canonical account email and return no private metadata", async () => {
  let createData;
  const createdAt = new Date("2026-11-30T12:00:00.000Z");
  const ticketRow = { id: "ticket-user", ticketNumber: "SO-20261130-0123456789ABCDEF", createdAt, updatedAt: createdAt };
  const tx = { supportTicket: { create: async ({ data }) => { createData = data; return { ...ticketRow, ...data }; } } };
  const prisma = {
    user: { findUnique: async () => ({ id: "user-9", email: "Canonical@Example.com", displayName: "Canonical User" }) },
    supportTicket: { findUnique: async () => null },
    $transaction: async (callback) => callback(tx),
  };
  const result = await service.createAuthenticatedTicket({
    userId: "user-9", email: "stale-token@example.com", category: "ACCOUNT_ACCESS",
    subject: "Cannot sign in", body: "My account sign in stopped working yesterday.", idempotencyKey: "request-user-0001",
  }, { prisma, now: createdAt });
  assert.equal(createData.requesterEmail, "canonical@example.com");
  assert.equal(createData.requesterName, "Canonical User");
  assert.equal(result.ticket.requesterEmail, undefined);
  assert.equal(result.ticket.idempotencyKey, undefined);
});

test("admin internal notes are stored privately and do not notify the requester", async () => {
  let messageData;
  let ticketUpdate;
  let notificationCalled = false;
  const ticket = { id: "ticket-3", ticketNumber: "SO-20261130-12345678", status: "OPEN", firstResponseAt: null, adminNeedsReply: true, requesterUserId: "user-1", requesterEmail: "user@example.com" };
  const tx = {
    supportTicket: { findFirst: async () => ticket, update: async ({ data }) => { ticketUpdate = data; return { ...ticket, ...data }; } },
    supportMessage: { create: async ({ data }) => { messageData = data; return { id: "message-1", ...data }; } },
    securityAuditLog: { create: async () => ({}) },
    notification: { create: async () => { notificationCalled = true; } },
    supportEmailOutbox: { create: async () => { throw new Error("Internal notes must not queue emails."); } },
  };
  const prisma = { supportMessage: { findUnique: async () => null }, $transaction: async (callback) => callback(tx) };
  await service.addAdminMessage({ ticket, adminEmail: "admin@example.com", body: "Checking this privately.", isInternal: true, idempotencyKey: "internal-note-0001" }, { prisma });
  assert.equal(messageData.isInternal, true);
  assert.equal(messageData.senderType, "ADMIN");
  assert.equal(ticketUpdate.adminNeedsReply, true);
  assert.equal(notificationCalled, false);
});

test("public admin replies notify the account and queue an encrypted email", async () => {
  const notificationRows = [];
  const outboxRows = [];
  const deliveredNotifications = [];
  let ticketUpdate;
  const ticket = { id: "ticket-4", ticketNumber: "SO-20261130-87654321", status: "OPEN", firstResponseAt: null, adminNeedsReply: true, requesterUserId: "user-2", requesterEmail: "user@example.com" };
  const tx = {
    supportTicket: { findFirst: async () => ticket, update: async ({ data }) => { ticketUpdate = data; return { ...ticket, ...data }; } },
    supportMessage: { create: async ({ data }) => ({ id: "message-public-1", ...data }) },
    securityAuditLog: { create: async () => ({}) },
    notification: { create: async ({ data }) => { notificationRows.push(data); return { id: "notification-1", ...data }; } },
    supportEmailOutbox: { create: async ({ data }) => { outboxRows.push(data); } },
  };
  const prisma = { supportMessage: { findUnique: async () => null }, $transaction: async (callback) => callback(tx) };
  await service.addAdminMessage({ ticket, adminEmail: "admin@example.com", body: "We fixed the sign-in issue.", isInternal: false, idempotencyKey: "public-reply-0001" }, { prisma, dispatchNotification: async (notification) => deliveredNotifications.push(notification) });
  assert.equal(notificationRows.length, 1);
  assert.equal(ticketUpdate.adminNeedsReply, false);
  assert.equal(deliveredNotifications.length, 1);
  assert.equal(notificationRows[0].actionUrl, "/support?ticket=SO-20261130-87654321");
  assert.equal(outboxRows.length, 1);
  assert.equal(outboxRows[0].eventType, "SUPPORT_USER_REPLY");
  assert.equal(outboxRows[0].payloadEncrypted.includes("We fixed the sign-in issue."), false);
});

test("support email delivery failures are retried and eventually dead-lettered", async () => {
  const updates = [];
  const prisma = { supportEmailOutbox: { update: async ({ data }) => { updates.push(data); } } };
  const job = { id: "email-job", attempts: 1, availableAt: new Date("2026-11-30T12:00:00.000Z"), payloadEncrypted: security.encryptEmailPayload({ toEmail: "user@example.com" }) };
  const failed = await outbox.deliverClaimedEmail(prisma, job, async () => { throw new Error("SMTP unavailable"); }, new Date("2026-11-30T12:00:01.000Z"));
  assert.equal(failed.sent, false);
  assert.equal(failed.permanentlyFailed, false);
  assert.match(updates[0].lastError, /retry scheduled/i);
  assert.ok(updates[0].availableAt > new Date("2026-11-30T12:00:01.000Z"));

  updates.length = 0;
  const terminal = await outbox.deliverClaimedEmail(prisma, { ...job, attempts: outbox.MAX_ATTEMPTS }, async () => { throw new Error("SMTP unavailable"); });
  assert.equal(terminal.permanentlyFailed, true);
  assert.ok(updates[0].failedAt instanceof Date);
});

test("support rate limits persist only an HMAC of the limiter key", async () => {
  let saved;
  const prisma = { supportRateLimit: { upsert: async (data) => { saved = data; return { count: 3 }; } } };
  const result = await service.incrementRateLimit({ key: "guest@example.com", limit: 2, windowMs: 60_000 }, { prisma, now: new Date("2026-11-30T12:00:00.000Z") });
  assert.equal(result.allowed, false);
  assert.equal(saved.create.keyHash.includes("guest@example.com"), false);
  assert.equal(saved.create.count, 1);
});

test("admin failed-email queue is paginated and returns no encrypted email payload", async () => {
  let query;
  const failedJob = {
    id: "outbox-1", ticketId: "ticket-1", eventType: "SUPPORT_GUEST_VERIFICATION",
    attempts: 10, failedAt: new Date("2026-11-30T12:00:00.000Z"),
    lastError: "Support email delivery failed after the retry limit.",
    createdAt: new Date("2026-11-30T11:00:00.000Z"),
    ticket: { ticketNumber: "SO-20261130-0123456789ABCDEF", subject: "Cannot sign in" },
  };
  const prisma = {
    supportEmailOutbox: {
      count: async ({ where }) => { assert.deepEqual(where, { failedAt: { not: null }, sentAt: null }); return 26; },
      findMany: async (value) => { query = value; return [failedJob]; },
    },
  };
  const result = await service.listFailedSupportEmails({ page: 2, limit: 10 }, { prisma });
  assert.equal(query.skip, 10);
  assert.equal(query.take, 10);
  assert.equal(result.pagination.totalPages, 3);
  assert.equal(result.data[0].id, "outbox-1");
  assert.equal(result.data[0].payloadEncrypted, undefined);
});
