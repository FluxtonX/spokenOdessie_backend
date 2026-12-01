const { decryptEmailPayload, encryptEmailPayload } = require("./support.security");

const MAX_ATTEMPTS = 10;
const MAX_RETRY_DELAY_MS = 60 * 60 * 1000;

function safeDeliveryError(error) {
  const code = typeof error?.code === "string" && /^[A-Z0-9_]{2,24}$/.test(error.code) ? error.code : "DELIVERY_ERROR";
  const responseCode = Number.isInteger(Number(error?.responseCode)) ? Number(error.responseCode) : null;
  return `Support email delivery failed (${code}${responseCode ? `, SMTP ${responseCode}` : ""}).`;
}

async function enqueueSupportEmail(tx, { ticketId, eventType, idempotencyKey, payload }) {
  return tx.supportEmailOutbox.create({
    data: {
      ticketId,
      eventType,
      idempotencyKey,
      payloadEncrypted: encryptEmailPayload(payload),
    },
  });
}

async function claimBatch(prisma, batchSize = 10, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw`
      SELECT "id" FROM "SupportEmailOutbox"
      WHERE "sentAt" IS NULL
        AND "failedAt" IS NULL
        AND "availableAt" <= ${now}
        AND ("lockedAt" IS NULL OR "lockedAt" < ${new Date(now.getTime() - 5 * 60 * 1000)})
      ORDER BY "createdAt" ASC
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    `;
    if (!rows.length) return [];

    const ids = rows.map((row) => row.id);
    await tx.supportEmailOutbox.updateMany({
      where: { id: { in: ids } },
      data: { lockedAt: now, attempts: { increment: 1 } },
    });
    return tx.supportEmailOutbox.findMany({ where: { id: { in: ids } } });
  });
}

async function deliverClaimedEmail(prisma, job, sendEmail, now = new Date()) {
  try {
    const payload = decryptEmailPayload(job.payloadEncrypted);
    await sendEmail(payload);
    await prisma.supportEmailOutbox.update({
      where: { id: job.id },
      data: { sentAt: now, lockedAt: null, lastError: null },
    });
    return { id: job.id, sent: true };
  } catch (error) {
    const attempts = Math.max(1, Number(job.attempts) || 1);
    const permanentlyFailed = attempts >= MAX_ATTEMPTS;
    const retryDelay = Math.min(1000 * (2 ** Math.min(attempts, 12)), MAX_RETRY_DELAY_MS);
    await prisma.supportEmailOutbox.update({
      where: { id: job.id },
      data: {
        lockedAt: null,
        failedAt: permanentlyFailed ? now : null,
        availableAt: permanentlyFailed ? job.availableAt : new Date(now.getTime() + retryDelay),
        lastError: `${safeDeliveryError(error)} ${permanentlyFailed ? "Retry limit reached." : "Retry scheduled."}`,
      },
    });
    return { id: job.id, sent: false, permanentlyFailed };
  }
}

async function processSupportEmailBatch({ prisma = require("../../config/prisma"), sendEmail = require("../../services/email.service").sendSupportEmail, batchSize = 10, now = new Date() } = {}) {
  const jobs = await claimBatch(prisma, batchSize, now);
  const results = [];
  for (const job of jobs) results.push(await deliverClaimedEmail(prisma, job, sendEmail, now));
  return results;
}

function startSupportEmailWorker({ intervalMs = 2500, logger = console, ...dependencies } = {}) {
  let running = false;
  let lastCleanupAt = 0;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const results = await processSupportEmailBatch(dependencies);
      for (const result of results) {
        if (result.permanentlyFailed) logger.error("Support email reached its retry limit.", result.id);
      }
    } catch (error) {
      logger.error("Support email worker failed to process its queue.", error.message);
    } finally {
      running = false;
    }
    if (Date.now() - lastCleanupAt > 6 * 60 * 60 * 1000) {
      lastCleanupAt = Date.now();
      try {
        await require("./support.service").cleanupExpiredSupportData(dependencies);
      } catch (error) {
        logger.error("Support rate-limit cleanup failed.", error.message);
      }
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = {
  MAX_ATTEMPTS,
  safeDeliveryError,
  enqueueSupportEmail,
  claimBatch,
  deliverClaimedEmail,
  processSupportEmailBatch,
  startSupportEmailWorker,
};
