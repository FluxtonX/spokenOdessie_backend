const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "support-test-secret-that-is-long-enough-2026";
process.env.SUPPORT_OUTBOX_ENCRYPTION_KEY = "support-outbox-test-key-that-is-long-enough-2026";

const rateCounts = new Map();
let ticketLookup = async () => null;
let tokenLookup = async () => null;
let ticketCreateCalled = false;
const fakePrisma = {
  supportRateLimit: {
    upsert: async ({ where }) => {
      const key = where.keyHash_windowStart.keyHash;
      const count = (rateCounts.get(key) || 0) + 1;
      rateCounts.set(key, count);
      return { count };
    },
  },
  supportTicket: {
    findFirst: (...args) => ticketLookup(...args),
    create: async () => { ticketCreateCalled = true; throw new Error("Test should reject before ticket creation."); },
  },
  supportGuestToken: { findFirst: (...args) => tokenLookup(...args) },
};

const prismaPath = require.resolve("../../src/config/prisma");
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
const authPath = require.resolve("../../src/middlewares/auth.middleware");
require.cache[authPath] = {
  id: authPath, filename: authPath, loaded: true,
  exports: {
    protect(req, res, next) {
      if (req.get("Authorization") !== "Bearer test-user") return res.status(401).json({ success: false, message: "Sign in required." });
      req.user = { id: "user-1", email: "user@example.com" };
      return next();
    },
  },
};

const router = require("../../src/modules/support/support.routes");
const app = express();
app.use(express.json());
app.use("/api/support", router);

let server;
let baseUrl;
test("start isolated HTTP listener for support route checks", async () => {
  server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test("registered ticket list requires user authentication", async () => {
  const response = await fetch(`${baseUrl}/api/support/requests`);
  assert.equal(response.status, 401);
});

test("registered ticket creation requires an idempotency key", async () => {
  const response = await fetch(`${baseUrl}/api/support/requests`, {
    method: "POST",
    headers: { Authorization: "Bearer test-user", "Content-Type": "application/json" },
    body: JSON.stringify({ category: "OTHER", subject: "A support question", message: "I need help with my account settings." }),
  });
  assert.equal(response.status, 400);
  assert.equal(ticketCreateCalled, false);
});

test("guest ticket creation validates input before writing any ticket", async () => {
  const response = await fetch(`${baseUrl}/api/support/guest/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": "guest-key-00001" },
    body: JSON.stringify({ email: "guest@example.com", category: "PRIVATE_FAMILY", subject: "A support question", message: "I need help with this request." }),
  });
  assert.equal(response.status, 422);
  assert.equal(ticketCreateCalled, false);
});

test("guest access-link lookup does not reveal whether a ticket exists", async () => {
  ticketLookup = async () => null;
  const response = await fetch(`${baseUrl}/api/support/guest/access-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticketNumber: "SO-20261130-A1B2C3D4E5F60718", email: "guest@example.com" }),
  });
  const payload = await response.json();
  assert.equal(response.status, 202);
  assert.match(payload.message, /If the request matches/);
});

test("guest session token cannot open a different ticket", async () => {
  tokenLookup = async () => ({ ticket: { id: "ticket-1", ticketNumber: "SO-20261130-A1B2C3D4E5F60718", requesterEmail: "guest@example.com", guestEmailVerifiedAt: new Date() } });
  const response = await fetch(`${baseUrl}/api/support/guest/requests/SO-20261130-FFFFFFFFFFFFFFFF`, {
    headers: { Authorization: "Bearer guest-session-token" },
  });
  assert.equal(response.status, 404);
});

test("close isolated HTTP listener", async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
