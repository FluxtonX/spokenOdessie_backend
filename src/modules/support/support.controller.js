const prisma = require("../../config/prisma");
const service = require("./support.service");
const { hashToken, normalizeEmail } = require("./support.security");

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const positiveInt = (value, fallback, max) => Math.min(max, Math.max(1, Number.parseInt(value, 10) || fallback));

function idempotencyKey(req) {
  const value = req.get("Idempotency-Key");
  return service.validateIdempotencyKey(value) ? value : null;
}

function validEmail(email) {
  return email.length <= 254 && emailPattern.test(email);
}

function requestBodyError(body) {
  return service.validateNewRequest({ category: body.category, subject: body.subject, body: body.message });
}

async function enforceLimit(req, res, next, checks) {
  try {
    for (const check of checks) {
      const result = await service.incrementRateLimit({ key: check.key, limit: check.limit, windowMs: check.windowMs }, { prisma });
      res.setHeader("RateLimit-Limit", String(check.limit));
      res.setHeader("RateLimit-Remaining", String(result.remaining));
      res.setHeader("RateLimit-Reset", String(Math.ceil(result.resetAt.getTime() / 1000)));
      if (!result.allowed) {
        const retryAfter = Math.max(1, Math.ceil((result.resetAt.getTime() - Date.now()) / 1000));
        res.setHeader("Retry-After", String(retryAfter));
        return res.status(429).json({ success: false, message: "Too many support requests. Please try again later.", retryAfter });
      }
    }
    return next();
  } catch (error) {
    return res.status(503).json({ success: false, message: "Support is temporarily unavailable. Please try again shortly." });
  }
}

const guestSubmissionLimit = (req, res, next) => {
  const email = normalizeEmail(String(req.body?.email || "").slice(0, 254));
  const ip = req.ip || "unknown";
  const checks = [
    { key: `guest-submit-ip:${ip}`, limit: 60, windowMs: 60 * 60 * 1000 },
    ...(email ? [{ key: `guest-submit-email:${email}`, limit: 5, windowMs: 60 * 60 * 1000 }] : []),
  ];
  return enforceLimit(req, res, next, checks);
};

const guestAccessLimit = (req, res, next) => {
  const email = normalizeEmail(String(req.body?.email || "").slice(0, 254));
  const ip = req.ip || "unknown";
  return enforceLimit(req, res, next, [
    { key: `guest-access-ip:${ip}`, limit: 60, windowMs: 60 * 60 * 1000 },
    ...(email ? [{ key: `guest-access-email:${email}`, limit: 5, windowMs: 60 * 60 * 1000 }] : []),
  ]);
};

const guestTokenLimit = (req, res, next) => enforceLimit(req, res, next, [
  { key: `guest-token-ip:${req.ip || "unknown"}`, limit: 60, windowMs: 60 * 60 * 1000 },
]);

const userWriteLimit = (req, res, next) => enforceLimit(req, res, next, [
  { key: `support-write:${req.user?.id || req.guestSupport?.ticketId || req.ip || "unknown"}`, limit: 40, windowMs: 60 * 60 * 1000 },
]);

async function guestSession(req, res, next) {
  const rawToken = req.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!rawToken) return res.status(401).json({ success: false, message: "A valid support access link is required." });
  try {
    const session = await prisma.supportGuestToken.findFirst({
      where: { tokenHash: hashToken(rawToken), purpose: "SESSION", revokedAt: null, expiresAt: { gt: new Date() } },
      include: { ticket: { select: { id: true, ticketNumber: true, requesterEmail: true, requesterName: true, guestEmailVerifiedAt: true } } },
    });
    if (!session?.ticket?.guestEmailVerifiedAt) return res.status(401).json({ success: false, message: "This support access link has expired. Request a new link by email." });
    if (session.ticket.ticketNumber !== req.params.ticketNumber) return res.status(404).json({ success: false, message: "Support request not found." });
    req.guestSupport = { ticketId: session.ticket.id, ticketNumber: session.ticket.ticketNumber, email: session.ticket.requesterEmail, name: session.ticket.requesterName };
    return next();
  } catch (error) { return next(error); }
}

async function revokeGuestSession(req, res, next) {
  try {
    const rawToken = req.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!rawToken) return res.status(401).json({ success: false, message: "A valid support access link is required." });
    await service.revokeGuestSession({ ticketId: req.guestSupport.ticketId, token: rawToken });
    return res.json({ success: true });
  } catch (error) { return next(error); }
}

async function createAuthenticatedTicket(req, res, next) {
  try {
    const body = req.body || {};
    const error = requestBodyError(body);
    if (error) return res.status(422).json({ success: false, message: error });
    const key = idempotencyKey(req);
    if (!key) return res.status(400).json({ success: false, message: "A valid Idempotency-Key header is required." });
    if (!req.user?.id) return res.status(401).json({ success: false, message: "Please sign in again before contacting support." });
    const result = await service.createAuthenticatedTicket({
      userId: req.user.id,
      email: req.user.email,
      name: String(req.user.displayName || "").slice(0, 100),
      category: body.category,
      subject: body.subject,
      body: body.message,
      idempotencyKey: key,
    });
    return res.status(result.duplicate ? 200 : 201).json({ success: true, data: result.ticket });
  } catch (error) { return next(error); }
}

async function createGuestTicket(req, res, next) {
  try {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    if (!validEmail(email)) return res.status(422).json({ success: false, message: "Enter a valid email address." });
    const error = requestBodyError(body);
    if (error) return res.status(422).json({ success: false, message: error });
    const key = idempotencyKey(req);
    if (!key) return res.status(400).json({ success: false, message: "A valid Idempotency-Key header is required." });
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 100) : "";
    const result = await service.createGuestTicket({ email, name, category: body.category, subject: body.subject, body: body.message, idempotencyKey: key });
    return res.status(result.duplicate ? 200 : 202).json({
      success: true,
      data: { ticketNumber: result.ticketNumber, verificationRequired: result.verificationRequired },
      message: result.verificationRequired
        ? "Check your email for a secure verification link. If it doesn’t arrive, request a new access link using your ticket number and email."
        : "This request was already verified. Use your ticket number and email to request a secure access link.",
    });
  } catch (error) { return next(error); }
}

async function exchangeGuestLink(req, res, next) {
  try {
    const token = String(req.body?.token || "");
    if (token.length < 32 || token.length > 128) return res.status(400).json({ success: false, message: "This support access link is invalid or expired." });
    const result = await service.exchangeGuestLink(token);
    if (!result) return res.status(400).json({ success: false, message: "This support access link is invalid or expired. Request a new one by email." });
    return res.json({ success: true, data: result });
  } catch (error) { return next(error); }
}

async function requestGuestAccess(req, res, next) {
  try {
    const ticketNumber = String(req.body?.ticketNumber || "").trim().toUpperCase();
    const email = normalizeEmail(req.body?.email);
    if (!/^SO-\d{8}-[A-F0-9]{16}$/.test(ticketNumber) || !validEmail(email)) {
      return res.status(202).json({ success: true, message: "If the request matches, we’ll email a secure support link." });
    }
    await service.requestGuestAccess({ ticketNumber, email });
    return res.status(202).json({ success: true, message: "If the request matches, we’ll email a secure support link." });
  } catch (error) { return next(error); }
}

async function listUserTickets(req, res, next) {
  try {
    const page = positiveInt(req.query.page, 1, 1000000);
    const limit = positiveInt(req.query.limit, 20, 50);
    const result = await service.listUserTickets({ userId: req.user.id, page, limit });
    return res.json({ success: true, ...result });
  } catch (error) { return next(error); }
}

async function getUserTicket(req, res, next) {
  try {
    const ticket = await service.getUserTicket({ userId: req.user.id, ticketId: req.params.ticketId });
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    return res.json({ success: true, data: ticket });
  } catch (error) { return next(error); }
}

async function getUserTicketByNumber(req, res, next) {
  try {
    const ticketNumber = String(req.params.ticketNumber || "").trim().toUpperCase();
    if (!/^SO-\d{8}-[A-F0-9]{16}$/.test(ticketNumber)) {
      return res.status(404).json({ success: false, message: "Support request not found." });
    }
    const ticket = await service.getUserTicketByNumber({ userId: req.user.id, ticketNumber });
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    return res.json({ success: true, data: ticket });
  } catch (error) { return next(error); }
}

async function getGuestTicket(req, res, next) {
  try {
    const ticket = await service.getGuestTicket({ ticketNumber: req.guestSupport.ticketNumber, ticketId: req.guestSupport.ticketId });
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    return res.json({ success: true, data: ticket });
  } catch (error) { return next(error); }
}

async function addUserMessage(req, res, next) {
  try {
    const body = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!body || body.length > 5000) return res.status(422).json({ success: false, message: "Reply must be between 1 and 5,000 characters." });
    const key = idempotencyKey(req);
    if (!key) return res.status(400).json({ success: false, message: "A valid Idempotency-Key header is required." });
    const ticket = await service.getUserTicket({ userId: req.user.id, ticketId: req.params.ticketId });
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    const result = await service.addRequesterMessage({ ticket, senderType: "REQUESTER", userId: req.user.id, email: req.user.email, body, idempotencyKey: key });
    if (!result) return res.status(409).json({ success: false, message: "This request is closed. Start a new support request if you still need help." });
    return res.status(201).json({ success: true, data: result });
  } catch (error) { return next(error); }
}

async function addGuestMessage(req, res, next) {
  try {
    const body = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!body || body.length > 5000) return res.status(422).json({ success: false, message: "Reply must be between 1 and 5,000 characters." });
    const key = idempotencyKey(req);
    if (!key) return res.status(400).json({ success: false, message: "A valid Idempotency-Key header is required." });
    const ticket = await service.getGuestTicket({ ticketNumber: req.guestSupport.ticketNumber, ticketId: req.guestSupport.ticketId });
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    const result = await service.addRequesterMessage({ ticket, senderType: "GUEST", name: req.guestSupport.name, email: req.guestSupport.email, body, idempotencyKey: key });
    if (!result) return res.status(409).json({ success: false, message: "This request is closed. Start a new support request if you still need help." });
    return res.status(201).json({ success: true, data: result });
  } catch (error) { return next(error); }
}

async function listAdminTickets(req, res, next) {
  try {
    const page = positiveInt(req.query.page, 1, 1000000);
    const limit = positiveInt(req.query.limit, 25, 100);
    const status = req.query.status ? String(req.query.status).toUpperCase() : undefined;
    const priority = req.query.priority ? String(req.query.priority).toUpperCase() : undefined;
    const category = req.query.category ? String(req.query.category).toUpperCase() : undefined;
    const search = String(req.query.search || "").trim().slice(0, 120);
    const read = req.query.read ? String(req.query.read).toLowerCase() : undefined;
    const response = req.query.response ? String(req.query.response).toLowerCase() : undefined;
    if (status && !service.STATUSES.has(status)) return res.status(400).json({ success: false, message: "Choose a valid support status." });
    if (priority && !service.PRIORITIES.has(priority)) return res.status(400).json({ success: false, message: "Choose a valid support priority." });
    if (category && !service.CATEGORIES.has(category)) return res.status(400).json({ success: false, message: "Choose a valid support topic." });
    if (read && !["read", "unread"].includes(read)) return res.status(400).json({ success: false, message: "Choose read or unread requests." });
    if (response && !["responded", "unresponded"].includes(response)) return res.status(400).json({ success: false, message: "Choose responded or unresponded requests." });
    const assigned = req.query.assigned === "unassigned" ? "unassigned" : req.query.assigned === "me" ? normalizeEmail(req.admin.email) : undefined;
    const result = await service.listAdminTickets({ page, limit, status, priority, category, search, assigned, read, response });
    return res.json({ success: true, ...result });
  } catch (error) { return next(error); }
}

async function getAdminQueueSummary(req, res, next) {
  try {
    const data = await service.getAdminQueueSummary();
    return res.json({ success: true, data });
  } catch (error) { return next(error); }
}

async function retryFailedSupportEmail(req, res, next) {
  try {
    const result = await service.retryFailedSupportEmail({ outboxId: req.params.outboxId, adminEmail: req.admin.email, ipAddress: req.ip });
    if (!result) return res.status(404).json({ success: false, message: "Failed support email was not found." });
    return res.json({ success: true, data: { id: result.id, status: "QUEUED" } });
  } catch (error) { return next(error); }
}

async function listFailedSupportEmails(req, res, next) {
  try {
    const page = positiveInt(req.query.page, 1, 1000000);
    const limit = positiveInt(req.query.limit, 25, 100);
    const result = await service.listFailedSupportEmails({ page, limit });
    return res.json({ success: true, ...result });
  } catch (error) { return next(error); }
}

async function getAdminTicket(req, res, next) {
  try {
    const ticket = await service.getAdminTicket(req.params.ticketId);
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    return res.json({ success: true, data: ticket });
  } catch (error) { return next(error); }
}

async function addAdminMessage(req, res, next) {
  try {
    const body = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!body || body.length > 5000) return res.status(422).json({ success: false, message: "Reply must be between 1 and 5,000 characters." });
    if (req.body?.isInternal !== undefined && typeof req.body.isInternal !== "boolean") return res.status(400).json({ success: false, message: "isInternal must be true or false." });
    const key = idempotencyKey(req);
    if (!key) return res.status(400).json({ success: false, message: "A valid Idempotency-Key header is required." });
    const ticket = await service.getAdminTicket(req.params.ticketId);
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    const result = await service.addAdminMessage({ ticket, adminEmail: req.admin.email, body, isInternal: req.body?.isInternal === true, idempotencyKey: key });
    if (!result) return res.status(404).json({ success: false, message: "Support request not found." });
    return res.status(result.duplicate ? 200 : 201).json({ success: true, data: result.message });
  } catch (error) { return next(error); }
}

async function updateAdminTicket(req, res, next) {
  try {
    const allowed = new Set(["status", "priority", "assignedTo"]);
    if (!req.body || Object.keys(req.body).some((key) => !allowed.has(key))) return res.status(400).json({ success: false, message: "Only status, priority, and assignment can be changed." });
    const ticket = await service.getAdminTicket(req.params.ticketId);
    if (!ticket) return res.status(404).json({ success: false, message: "Support request not found." });
    const result = await service.updateAdminTicket({ ticket, adminEmail: req.admin.email, changes: req.body, ipAddress: req.ip });
    if (!result) return res.status(404).json({ success: false, message: "Support request not found." });
    return res.json({ success: true, data: result });
  } catch (error) { return next(error); }
}

module.exports = {
  guestSubmissionLimit,
  guestAccessLimit,
  guestTokenLimit,
  userWriteLimit,
  guestSession,
  revokeGuestSession,
  createAuthenticatedTicket,
  createGuestTicket,
  exchangeGuestLink,
  requestGuestAccess,
  listUserTickets,
  getUserTicket,
  getUserTicketByNumber,
  getGuestTicket,
  addUserMessage,
  addGuestMessage,
  listAdminTickets,
  getAdminQueueSummary,
  listFailedSupportEmails,
  retryFailedSupportEmail,
  getAdminTicket,
  addAdminMessage,
  updateAdminTicket,
};
