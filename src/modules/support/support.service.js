const {
  createOpaqueToken,
  createTicketNumber,
  hashToken,
  normalizeEmail,
} = require("./support.security");
const crypto = require("crypto");
const { enqueueSupportEmail } = require("./support.emailOutbox");

const CATEGORIES = new Set(["ACCOUNT_ACCESS", "TECHNICAL_ISSUE", "PRIVACY_DATA", "OTHER"]);
const STATUSES = new Set(["OPEN", "WAITING_FOR_USER", "WAITING_FOR_SUPPORT", "SOLVED", "CLOSED"]);
const PRIORITIES = new Set(["LOW", "NORMAL", "HIGH", "URGENT"]);
const USER_VISIBLE_STATUSES = new Set(["OPEN", "WAITING_FOR_USER", "SOLVED", "CLOSED"]);
const GUEST_ACCESS_MS = 14 * 24 * 60 * 60 * 1000;
const VERIFICATION_MS = 30 * 60 * 1000;

function database(dependencies = {}) {
  return dependencies.prisma || require("../../config/prisma");
}

function supportBaseUrl() {
  const configured = String(process.env.SUPPORT_PORTAL_URL || process.env.CLIENT_URL || "https://spokenodyssey.com").split(",")[0].trim();
  return configured.replace(/\/$/, "");
}

function guestLink(ticketNumber, token) {
  const url = new URL("/support/guest/access", supportBaseUrl());
  url.searchParams.set("ticket", ticketNumber);
  url.searchParams.set("token", token);
  return url.toString();
}

function requesterSupportLink(ticketNumber) {
  const url = new URL("/support", supportBaseUrl());
  url.searchParams.set("ticket", ticketNumber);
  return url.toString();
}

function adminLink(ticketNumber) {
  const base = String(process.env.ADMIN_DASHBOARD_URL || "https://spoken-odyssey-dashboard.vercel.app").split(",")[0].trim();
  const url = new URL("/", base);
  url.searchParams.set("view", "support");
  url.searchParams.set("ticket", ticketNumber);
  return url.toString();
}

function messageCreateData({ senderType, senderName, senderEmail, authorUserId, body, idempotencyKey }) {
  return {
    senderType,
    senderName: senderName || null,
    senderEmail: senderEmail || null,
    authorUserId: authorUserId || null,
    body,
    isInternal: false,
    idempotencyKey,
  };
}

function ticketSummary(ticket) {
  return {
    id: ticket.id,
    ticketNumber: ticket.ticketNumber,
    category: ticket.category,
    subject: ticket.subject,
    status: ticket.status,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    lastMessageAt: ticket.lastMessageAt,
  };
}

function requesterTicketView(ticket) {
  if (!ticket) return null;
  return {
    id: ticket.id,
    ticketNumber: ticket.ticketNumber,
    category: ticket.category,
    subject: ticket.subject,
    status: ticket.status === "WAITING_FOR_SUPPORT" ? "OPEN" : (USER_VISIBLE_STATUSES.has(ticket.status) ? ticket.status : "OPEN"),
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    lastMessageAt: ticket.lastMessageAt,
    messages: (ticket.messages || []).map(({ id, senderType, senderName, body, createdAt }) => ({ id, senderType, senderName, body, createdAt })),
  };
}

async function enqueueAdminNotice(tx, ticket, eventType, message) {
  const toEmail = normalizeEmail(process.env.SUPPORT_EMAIL || process.env.ADMIN_EMAIL);
  if (!toEmail) return;
  await enqueueSupportEmail(tx, {
    ticketId: ticket.id,
    eventType,
    idempotencyKey: `${eventType}:${ticket.id}:${crypto.randomUUID()}`,
    payload: {
      toEmail,
      subject: `Support request ${ticket.ticketNumber}: ${ticket.subject}`,
      title: "A support request needs attention",
      message,
      actionUrl: adminLink(ticket.ticketNumber),
    },
  });
}

async function issueGuestLink(tx, ticket, purpose, now, eventType) {
  const token = createOpaqueToken();
  await tx.supportGuestToken.updateMany({
    where: { ticketId: ticket.id, purpose, consumedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  await tx.supportGuestToken.create({
    data: {
      ticketId: ticket.id,
      purpose,
      tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + (purpose === "EMAIL_VERIFICATION" ? VERIFICATION_MS : 30 * 60 * 1000)),
    },
  });
  await enqueueSupportEmail(tx, {
    ticketId: ticket.id,
    eventType,
    idempotencyKey: `${eventType}:${ticket.id}:${hashToken(token)}`,
    payload: {
      toEmail: ticket.requesterEmail,
      subject: purpose === "EMAIL_VERIFICATION" ? "Verify your Spoken Odyssey support request" : `A reply is waiting for ${ticket.ticketNumber}`,
      title: purpose === "EMAIL_VERIFICATION" ? "Verify your email to submit your request" : "There is an update to your support request",
      message: purpose === "EMAIL_VERIFICATION"
        ? `Use the secure link to verify your email and activate support request ${ticket.ticketNumber}. This link expires in 30 minutes.`
        : `The support team replied to request ${ticket.ticketNumber}. This secure link expires in 30 minutes.`,
      actionUrl: guestLink(ticket.ticketNumber, token),
    },
  });
}

function validateNewRequest({ category, subject, body }) {
  if (!CATEGORIES.has(category)) return "Choose a valid support topic.";
  if (typeof subject !== "string" || subject.trim().length < 5 || subject.trim().length > 120) return "Subject must be between 5 and 120 characters.";
  if (/[\r\n\u0000-\u001f\u007f]/.test(subject)) return "Subject cannot contain line breaks or control characters.";
  if (typeof body !== "string" || body.trim().length < 10 || body.trim().length > 5000) return "Message must be between 10 and 5,000 characters.";
  return null;
}

function validateIdempotencyKey(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{8,100}$/.test(value);
}

async function createAuthenticatedTicket(input, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, email: true, displayName: true } });
  if (!user) throw Object.assign(new Error("Please sign in again before contacting support."), { statusCode: 401 });
  const email = normalizeEmail(user.email);
  const requesterName = user.displayName || input.name || null;
  const existing = await prisma.supportTicket.findUnique({ where: { requesterEmail_idempotencyKey: { requesterEmail: email, idempotencyKey: input.idempotencyKey } } });
  if (existing) return { ticket: ticketSummary(existing), duplicate: true };

  try {
    const ticket = await prisma.$transaction(async (tx) => {
      const created = await tx.supportTicket.create({
        data: {
          ticketNumber: createTicketNumber(now), requesterUserId: input.userId,
          requesterEmail: email, requesterName,
          guestEmailVerifiedAt: now, category: input.category, subject: input.subject.trim(),
          status: "OPEN", priority: "NORMAL", idempotencyKey: input.idempotencyKey,
          lastMessageAt: now,
          messages: { create: messageCreateData({ senderType: "REQUESTER", senderName: requesterName, senderEmail: email, authorUserId: input.userId, body: input.body.trim(), idempotencyKey: input.idempotencyKey }) },
        },
      });
      await enqueueAdminNotice(tx, created, "SUPPORT_NEW_TICKET", `A registered user submitted a ${created.category.toLowerCase().replace(/_/g, " ")} request.`);
      return created;
    });
    return { ticket: ticketSummary(ticket), duplicate: false };
  } catch (error) {
    if (error.code === "P2002") {
      const duplicate = await prisma.supportTicket.findUnique({ where: { requesterEmail_idempotencyKey: { requesterEmail: email, idempotencyKey: input.idempotencyKey } } });
      if (duplicate) return { ticket: ticketSummary(duplicate), duplicate: true };
    }
    throw error;
  }
}

async function createGuestTicket(input, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const email = normalizeEmail(input.email);
  const existing = await prisma.supportTicket.findUnique({ where: { requesterEmail_idempotencyKey: { requesterEmail: email, idempotencyKey: input.idempotencyKey } } });
  if (existing) return { ticketNumber: existing.ticketNumber, verificationRequired: existing.status === "PENDING_EMAIL_VERIFICATION", duplicate: true };

  try {
    const result = await prisma.$transaction(async (tx) => {
      const ticket = await tx.supportTicket.create({
        data: {
          ticketNumber: createTicketNumber(now), requesterEmail: email,
          requesterName: input.name || null, category: input.category,
          subject: input.subject.trim(), status: "PENDING_EMAIL_VERIFICATION",
          priority: "NORMAL", idempotencyKey: input.idempotencyKey, lastMessageAt: now,
          messages: { create: messageCreateData({ senderType: "GUEST", senderName: input.name, senderEmail: email, body: input.body.trim(), idempotencyKey: input.idempotencyKey }) },
        },
      });
      await issueGuestLink(tx, ticket, "EMAIL_VERIFICATION", now, "SUPPORT_GUEST_VERIFICATION");
      return ticket;
    });
    return { ticketNumber: result.ticketNumber, verificationRequired: true, duplicate: false };
  } catch (error) {
    if (error.code === "P2002") {
      const duplicate = await prisma.supportTicket.findUnique({ where: { requesterEmail_idempotencyKey: { requesterEmail: email, idempotencyKey: input.idempotencyKey } } });
      if (duplicate) return { ticketNumber: duplicate.ticketNumber, verificationRequired: duplicate.status === "PENDING_EMAIL_VERIFICATION", duplicate: true };
    }
    throw error;
  }
}

async function exchangeGuestLink(token, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const guestTokenHash = hashToken(token);
  const sessionToken = createOpaqueToken();
  const expiresAt = new Date(now.getTime() + GUEST_ACCESS_MS);

  const result = await prisma.$transaction(async (tx) => {
    const guestToken = await tx.supportGuestToken.findFirst({
      where: { tokenHash: guestTokenHash, purpose: { in: ["EMAIL_VERIFICATION", "ACCESS_LINK"] }, consumedAt: null, revokedAt: null, expiresAt: { gt: now } },
      include: { ticket: true },
    });
    if (!guestToken || !guestToken.ticket) return null;
    const updatedToken = await tx.supportGuestToken.updateMany({ where: { id: guestToken.id, consumedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    if (updatedToken.count !== 1) return null;

    let ticket = guestToken.ticket;
    // A valid access link can outlive a support workflow change. If the ticket
    // belongs to an account, require account authentication instead of opening
    // the guest inbox for that ticket.
    if (ticket.requesterUserId) {
      return { ticketNumber: ticket.ticketNumber, requiresLogin: true };
    }

    if (guestToken.purpose === "EMAIL_VERIFICATION") {
      const verified = await tx.supportTicket.updateMany({
        where: { id: ticket.id, status: "PENDING_EMAIL_VERIFICATION", guestEmailVerifiedAt: null },
        data: { status: "OPEN", guestEmailVerifiedAt: now, lastMessageAt: now },
      });
      if (verified.count !== 1) return null;
      ticket = { ...ticket, status: "OPEN", guestEmailVerifiedAt: now };
      await enqueueAdminNotice(tx, ticket, "SUPPORT_GUEST_TICKET_VERIFIED", `A guest verified their email for support request ${ticket.ticketNumber}.`);
    } else if (!ticket.guestEmailVerifiedAt) {
      return null;
    }

    await tx.supportGuestToken.create({ data: { ticketId: ticket.id, purpose: "SESSION", tokenHash: hashToken(sessionToken), expiresAt } });
    return { ticketNumber: ticket.ticketNumber, accessToken: sessionToken, expiresAt };
  });
  return result;
}

async function revokeGuestSession({ ticketId, token }, dependencies = {}) {
  const prisma = database(dependencies);
  const result = await prisma.supportGuestToken.updateMany({
    where: { ticketId, tokenHash: hashToken(token), purpose: "SESSION", revokedAt: null },
    data: { revokedAt: dependencies.now || new Date() },
  });
  return result.count > 0;
}

async function requestGuestAccess({ ticketNumber, email }, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const normalized = normalizeEmail(email);
  const ticket = await prisma.supportTicket.findFirst({ where: { ticketNumber, requesterEmail: normalized } });
  if (!ticket) return;
  await prisma.$transaction(async (tx) => {
    const current = await tx.supportTicket.findUnique({ where: { id: ticket.id } });
    if (!current) return;
    const purpose = current.guestEmailVerifiedAt ? "ACCESS_LINK" : "EMAIL_VERIFICATION";
    const event = purpose === "ACCESS_LINK" ? "SUPPORT_GUEST_ACCESS_LINK" : "SUPPORT_GUEST_VERIFICATION";
    await issueGuestLink(tx, current, purpose, now, event);
  });
}

async function listUserTickets({ userId, page = 1, limit = 20 }, dependencies = {}) {
  const prisma = database(dependencies);
  const where = { requesterUserId: userId };
  const [total, tickets] = await Promise.all([
    prisma.supportTicket.count({ where }),
    prisma.supportTicket.findMany({ where, orderBy: { lastMessageAt: "desc" }, skip: (page - 1) * limit, take: limit, select: {
      id: true, ticketNumber: true, category: true, subject: true, status: true, priority: true,
      createdAt: true, updatedAt: true, lastMessageAt: true,
    } }),
  ]);
  return { data: tickets.map(requesterTicketView), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getUserTicket({ userId, ticketId }, dependencies = {}) {
  const prisma = database(dependencies);
  const ticket = await prisma.supportTicket.findFirst({
    where: { id: ticketId, requesterUserId: userId },
    include: { messages: { where: { isInternal: false }, orderBy: { createdAt: "asc" }, select: { id: true, senderType: true, senderName: true, body: true, createdAt: true } } },
  });
  return requesterTicketView(ticket);
}

async function getUserTicketByNumber({ userId, ticketNumber }, dependencies = {}) {
  const prisma = database(dependencies);
  const ticket = await prisma.supportTicket.findFirst({
    where: { ticketNumber, requesterUserId: userId },
    include: { messages: { where: { isInternal: false }, orderBy: { createdAt: "asc" }, select: { id: true, senderType: true, senderName: true, body: true, createdAt: true } } },
  });
  return requesterTicketView(ticket);
}

async function getGuestTicket({ ticketNumber, ticketId }, dependencies = {}) {
  const prisma = database(dependencies);
  const ticket = await prisma.supportTicket.findFirst({
    where: { id: ticketId, ticketNumber, guestEmailVerifiedAt: { not: null } },
    include: { messages: { where: { isInternal: false }, orderBy: { createdAt: "asc" }, select: { id: true, senderType: true, senderName: true, body: true, createdAt: true } } },
  });
  return requesterTicketView(ticket);
}

async function addRequesterMessage({ ticket, senderType, userId = null, name = null, email, body, idempotencyKey }, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const existing = await prisma.supportMessage.findUnique({ where: { ticketId_idempotencyKey: { ticketId: ticket.id, idempotencyKey } } });
  if (existing) return existing;
  try {
    return await prisma.$transaction(async (tx) => {
      const current = await tx.supportTicket.findUnique({ where: { id: ticket.id } });
      if (!current || current.status === "CLOSED" || current.status === "PENDING_EMAIL_VERIFICATION") return null;
      const message = await tx.supportMessage.create({
        data: { ticketId: current.id, ...messageCreateData({ senderType, senderName: name, senderEmail: email, authorUserId: userId, body: body.trim(), idempotencyKey }) },
      });
      await tx.supportTicket.update({ where: { id: current.id }, data: { status: "OPEN", solvedAt: null, lastMessageAt: now, adminUnread: true, adminNeedsReply: true } });
      await enqueueAdminNotice(tx, { ...current, lastMessageAt: now }, "SUPPORT_REQUESTER_REPLY", `A requester replied to support request ${current.ticketNumber}.`);
      return message;
    });
  } catch (error) {
    if (error.code === "P2002") {
      const duplicate = await prisma.supportMessage.findUnique({ where: { ticketId_idempotencyKey: { ticketId: ticket.id, idempotencyKey } } });
      if (duplicate) return duplicate;
    }
    throw error;
  }
}

async function listAdminTickets(filters, dependencies = {}) {
  const prisma = database(dependencies);
  const { page = 1, limit = 25, status, priority, category, search, assigned, read, response } = filters;
  const where = {
    status: { not: "PENDING_EMAIL_VERIFICATION", ...(status ? { equals: status } : {}) },
    ...(read === "unread" ? { adminUnread: true } : read === "read" ? { adminUnread: false } : {}),
    ...(response === "unresponded" ? { adminNeedsReply: true } : response === "responded" ? { adminNeedsReply: false } : {}),
    ...(priority ? { priority } : {}),
    ...(category ? { category } : {}),
    ...(assigned === "unassigned" ? { assignedAdminEmail: null } : assigned ? { assignedAdminEmail: assigned } : {}),
    ...(search ? { OR: [
      { ticketNumber: { contains: search, mode: "insensitive" } },
      { subject: { contains: search, mode: "insensitive" } },
      { requesterEmail: { contains: search, mode: "insensitive" } },
    ] } : {}),
  };
  const [total, tickets] = await Promise.all([
    prisma.supportTicket.count({ where }),
    prisma.supportTicket.findMany({
      where, orderBy: [{ lastMessageAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit, take: limit,
      select: {
        id: true, ticketNumber: true, requesterEmail: true, requesterName: true,
        category: true, subject: true, status: true, priority: true,
        assignedAdminEmail: true, adminUnread: true, adminNeedsReply: true, firstResponseAt: true, createdAt: true,
        updatedAt: true, lastMessageAt: true,
        _count: { select: { messages: true } },
      },
    }),
  ]);
  return { data: tickets, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getAdminQueueSummary(dependencies = {}) {
  const prisma = database(dependencies);
  const visible = { status: { not: "PENDING_EMAIL_VERIFICATION" } };
  const [unread, read, unresponded, responded, failedEmails] = await Promise.all([
    prisma.supportTicket.count({ where: { ...visible, adminUnread: true } }),
    prisma.supportTicket.count({ where: { ...visible, adminUnread: false } }),
    prisma.supportTicket.count({ where: { ...visible, adminNeedsReply: true } }),
    prisma.supportTicket.count({ where: { ...visible, adminNeedsReply: false } }),
    prisma.supportEmailOutbox.count({ where: { failedAt: { not: null }, sentAt: null } }),
  ]);
  return { unread, read, unresponded, responded, failedEmails };
}

async function retryFailedSupportEmail({ outboxId, adminEmail, ipAddress }, dependencies = {}) {
  const prisma = database(dependencies);
  const result = await prisma.$transaction(async (tx) => {
    const job = await tx.supportEmailOutbox.findFirst({ where: { id: outboxId, sentAt: null, failedAt: { not: null } } });
    if (!job) return null;
    const updated = await tx.supportEmailOutbox.update({ where: { id: job.id }, data: {
      attempts: 0, availableAt: dependencies.now || new Date(), lockedAt: null, failedAt: null, lastError: null,
    } });
    await tx.securityAuditLog.create({ data: {
      action: "ADMIN_SUPPORT_EMAIL_RETRY", ipAddress: ipAddress || null,
      metadata: { adminEmail, outboxId: job.id, ticketId: job.ticketId, eventType: job.eventType },
    } });
    return updated;
  });
}

async function listFailedSupportEmails({ page = 1, limit = 25 } = {}, dependencies = {}) {
  const prisma = database(dependencies);
  const where = { failedAt: { not: null }, sentAt: null };
  const [total, jobs] = await Promise.all([
    prisma.supportEmailOutbox.count({ where }),
    prisma.supportEmailOutbox.findMany({
      where,
      orderBy: [{ failedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true, ticketId: true, eventType: true, attempts: true,
        failedAt: true, lastError: true, createdAt: true,
        ticket: { select: { ticketNumber: true, subject: true } },
      },
    }),
  ]);
  return { data: jobs, pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };
}

async function getAdminTicket(ticketId, dependencies = {}) {
  const prisma = database(dependencies);
  return prisma.$transaction(async (tx) => {
    const where = { id: ticketId, status: { not: "PENDING_EMAIL_VERIFICATION" } };
    const ticket = await tx.supportTicket.findFirst({
      where,
      select: {
        id: true, ticketNumber: true, requesterUserId: true, requesterEmail: true, requesterName: true,
        category: true, subject: true, status: true, priority: true, assignedAdminEmail: true, adminUnread: true, adminNeedsReply: true,
        firstResponseAt: true, lastMessageAt: true, solvedAt: true, closedAt: true, createdAt: true, updatedAt: true,
        messages: { orderBy: { createdAt: "asc" }, select: { id: true, senderType: true, senderName: true, senderEmail: true, body: true, isInternal: true, createdAt: true } },
      },
    });
    if (!ticket) return null;
    const markedRead = await tx.supportTicket.updateMany({
      where: { ...where, lastMessageAt: ticket.lastMessageAt },
      data: { adminUnread: false },
    });
    return { ...ticket, adminUnread: markedRead.count === 1 ? false : ticket.adminUnread };
  });
}

async function addAdminMessage({ ticket, adminEmail, body, isInternal, idempotencyKey }, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const existing = await prisma.supportMessage.findUnique({ where: { ticketId_idempotencyKey: { ticketId: ticket.id, idempotencyKey } } });
  if (existing) return { message: existing, duplicate: true };
  try {
    const result = await prisma.$transaction(async (tx) => {
    const current = await tx.supportTicket.findFirst({ where: { id: ticket.id, status: { not: "PENDING_EMAIL_VERIFICATION" } } });
    if (!current) return null;
    const message = await tx.supportMessage.create({ data: {
      ticketId: current.id, senderType: "ADMIN", senderName: "Support team",
      senderEmail: adminEmail, authorUserId: null, body: body.trim(),
      isInternal: Boolean(isInternal), idempotencyKey,
    } });
    const nextStatus = isInternal ? current.status : "WAITING_FOR_USER";
    const updatedTicket = await tx.supportTicket.update({ where: { id: current.id }, data: {
      status: nextStatus,
      firstResponseAt: !isInternal ? (current.firstResponseAt || now) : current.firstResponseAt,
      adminNeedsReply: isInternal ? current.adminNeedsReply : false,
      solvedAt: nextStatus === "SOLVED" ? current.solvedAt : null,
      lastMessageAt: now,
    } });

    await tx.securityAuditLog.create({ data: {
      action: isInternal ? "ADMIN_SUPPORT_INTERNAL_NOTE" : "ADMIN_SUPPORT_REPLY",
      ipAddress: null,
      metadata: { adminEmail, ticketId: current.id, ticketNumber: current.ticketNumber, targetEmail: current.requesterEmail },
    } });

    let notification = null;
    if (!isInternal) {
      if (current.requesterUserId) {
        notification = await tx.notification.create({ data: {
          userId: current.requesterUserId, type: "SUPPORT_REPLY", title: "Support replied to your request",
          message: `There is a new reply on request ${current.ticketNumber}.`,
          actionUrl: `/support?ticket=${encodeURIComponent(current.ticketNumber)}`,
          metadata: { ticketNumber: current.ticketNumber },
        } });
        await enqueueSupportEmail(tx, {
          ticketId: current.id, eventType: "SUPPORT_USER_REPLY",
          idempotencyKey: `support-user-reply:${message.id}`,
          payload: {
            toEmail: current.requesterEmail, subject: `A reply is waiting for ${current.ticketNumber}`,
            title: "There is an update to your support request",
            message: `The support team replied to request ${current.ticketNumber}. Sign in to Spoken Odyssey to view and reply.`,
            actionUrl: requesterSupportLink(current.ticketNumber),
          },
        });
      } else {
        await issueGuestLink(tx, updatedTicket, "ACCESS_LINK", now, "SUPPORT_GUEST_ACCESS_LINK");
      }
    }
      return { message, notification };
    });
    if (!result) return null;
    if (result.notification) {
      const deliverNotification = dependencies.dispatchNotification || require("../notifications/notification.service").dispatchNotification;
      Promise.resolve(deliverNotification(result.notification)).catch((error) => {
        console.warn("Support notification dispatch warning:", error.message);
      });
    }
    return { message: result.message, duplicate: false };
  } catch (error) {
    if (error.code === "P2002") {
      const duplicate = await prisma.supportMessage.findUnique({ where: { ticketId_idempotencyKey: { ticketId: ticket.id, idempotencyKey } } });
      if (duplicate) return { message: duplicate, duplicate: true };
    }
    throw error;
  }
}

async function updateAdminTicket({ ticket, adminEmail, changes, ipAddress }, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const data = {};
  if (changes.status !== undefined) {
    if (!STATUSES.has(changes.status)) throw Object.assign(new Error("Choose a valid support status."), { statusCode: 400 });
    data.status = changes.status;
    data.solvedAt = changes.status === "SOLVED" ? now : null;
    data.closedAt = changes.status === "CLOSED" ? now : null;
  }
  if (changes.priority !== undefined) {
    if (!PRIORITIES.has(changes.priority)) throw Object.assign(new Error("Choose a valid support priority."), { statusCode: 400 });
    data.priority = changes.priority;
  }
  if (changes.assignedTo !== undefined) {
    if (changes.assignedTo !== null && changes.assignedTo !== "me") throw Object.assign(new Error("Tickets can only be assigned to the signed-in support admin."), { statusCode: 400 });
    data.assignedAdminEmail = changes.assignedTo === "me" ? normalizeEmail(adminEmail) : null;
  }
  if (!Object.keys(data).length) throw Object.assign(new Error("Provide a status, priority, or assignment change."), { statusCode: 400 });

  const result = await prisma.$transaction(async (tx) => {
    const current = await tx.supportTicket.findFirst({ where: { id: ticket.id, status: { not: "PENDING_EMAIL_VERIFICATION" } } });
    if (!current) return null;
    const updated = await tx.supportTicket.update({ where: { id: current.id }, data });
    await tx.securityAuditLog.create({ data: {
      action: "ADMIN_SUPPORT_TICKET_UPDATED", ipAddress: ipAddress || null,
      metadata: { adminEmail, ticketId: current.id, ticketNumber: current.ticketNumber, targetEmail: current.requesterEmail, changes: data },
    } });
    let notification = null;
    if (changes.status && changes.status !== current.status) {
      const message = `Your support request ${current.ticketNumber} is now ${changes.status.toLowerCase().replace(/_/g, " ")}.`;
      if (current.requesterUserId) {
        notification = await tx.notification.create({ data: {
          userId: current.requesterUserId, type: "SUPPORT_STATUS_UPDATED",
          title: "Your support request was updated", message,
          actionUrl: `/support?ticket=${encodeURIComponent(current.ticketNumber)}`,
          metadata: { ticketNumber: current.ticketNumber, status: changes.status },
        } });
        await enqueueSupportEmail(tx, {
          ticketId: current.id, eventType: "SUPPORT_STATUS_UPDATED",
          idempotencyKey: `support-status:${current.id}:${crypto.randomUUID()}`,
          payload: {
            toEmail: current.requesterEmail, subject: `Status update for ${current.ticketNumber}`,
            title: "Your support request was updated", message,
            actionUrl: requesterSupportLink(current.ticketNumber),
          },
        });
      } else {
        await issueGuestLink(tx, updated, "ACCESS_LINK", now, "SUPPORT_GUEST_ACCESS_LINK");
      }
    }
    return { updated, notification };
  });
  if (result?.notification) {
    const dispatchNotification = dependencies.dispatchNotification || require("../notifications/notification.service").dispatchNotification;
    Promise.resolve(dispatchNotification(result.notification)).catch((error) => {
      console.warn("Support status notification dispatch warning:", error.message);
    });
  }
  return result?.updated || null;
}

async function incrementRateLimit({ key, limit, windowMs }, dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const limiterSecret = process.env.SUPPORT_OUTBOX_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!limiterSecret || String(limiterSecret).length < 32) throw new Error("A configured support security secret is required.");
  const keyHash = crypto.createHmac("sha256", limiterSecret).update(String(key)).digest("hex");
  const counter = await prisma.supportRateLimit.upsert({
    where: { keyHash_windowStart: { keyHash, windowStart } },
    create: { keyHash, windowStart, count: 1, expiresAt: new Date(windowStart.getTime() + windowMs) },
    update: { count: { increment: 1 } },
    select: { count: true },
  });
  return { allowed: counter.count <= limit, remaining: Math.max(0, limit - counter.count), resetAt: new Date(windowStart.getTime() + windowMs) };
}

async function cleanupSupportRateLimits(dependencies = {}) {
  const prisma = database(dependencies);
  return prisma.supportRateLimit.deleteMany({ where: { expiresAt: { lt: dependencies.now || new Date() } } });
}

async function cleanupExpiredSupportData(dependencies = {}) {
  const prisma = database(dependencies);
  const now = dependencies.now || new Date();
  const pendingBefore = new Date(now.getTime() - 48 * 60 * 60 * 1000);
  return prisma.$transaction(async (tx) => {
    const pendingTickets = await tx.supportTicket.findMany({
      where: { status: "PENDING_EMAIL_VERIFICATION", guestEmailVerifiedAt: null, createdAt: { lt: pendingBefore } },
      select: { id: true },
    });
    const ids = pendingTickets.map((ticket) => ticket.id);
    if (ids.length) {
      await tx.supportEmailOutbox.updateMany({
        where: { ticketId: { in: ids }, sentAt: null, failedAt: null },
        data: { failedAt: now, lockedAt: null, lastError: "Guest email verification expired; queued delivery cancelled." },
      });
      await tx.supportTicket.deleteMany({ where: { id: { in: ids } } });
    }
    await tx.supportGuestToken.deleteMany({ where: { expiresAt: { lt: now } } });
    await tx.supportRateLimit.deleteMany({ where: { expiresAt: { lt: now } } });
    return { expiredPendingTickets: ids.length };
  });
}

module.exports = {
  CATEGORIES,
  STATUSES,
  PRIORITIES,
  USER_VISIBLE_STATUSES,
  validateNewRequest,
  validateIdempotencyKey,
  createAuthenticatedTicket,
  createGuestTicket,
  exchangeGuestLink,
  revokeGuestSession,
  requestGuestAccess,
  listUserTickets,
  getUserTicket,
  getUserTicketByNumber,
  getGuestTicket,
  addRequesterMessage,
  listAdminTickets,
  getAdminQueueSummary,
  listFailedSupportEmails,
  retryFailedSupportEmail,
  getAdminTicket,
  addAdminMessage,
  updateAdminTicket,
  incrementRateLimit,
  cleanupSupportRateLimits,
  cleanupExpiredSupportData,
};
