CREATE TABLE "SupportTicket" (
    "id" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "requesterUserId" TEXT,
    "requesterEmail" TEXT NOT NULL,
    "requesterName" TEXT,
    "guestEmailVerifiedAt" TIMESTAMP(3),
    "category" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "priority" TEXT NOT NULL DEFAULT 'NORMAL',
    "assignedAdminEmail" TEXT,
    "firstResponseAt" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "solvedAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SupportTicket_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SupportMessage" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "authorUserId" TEXT,
    "senderType" TEXT NOT NULL,
    "senderName" TEXT,
    "senderEmail" TEXT,
    "body" TEXT NOT NULL,
    "isInternal" BOOLEAN NOT NULL DEFAULT false,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SupportGuestToken" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportGuestToken_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SupportEmailOutbox" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT,
    "eventType" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadEncrypted" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportEmailOutbox_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SupportRateLimit" (
    "id" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportRateLimit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SupportTicket_ticketNumber_key" ON "SupportTicket"("ticketNumber");
CREATE UNIQUE INDEX "SupportTicket_requesterEmail_idempotencyKey_key" ON "SupportTicket"("requesterEmail", "idempotencyKey");
CREATE INDEX "SupportTicket_requesterUserId_updatedAt_idx" ON "SupportTicket"("requesterUserId", "updatedAt");
CREATE INDEX "SupportTicket_requesterEmail_updatedAt_idx" ON "SupportTicket"("requesterEmail", "updatedAt");
CREATE INDEX "SupportTicket_status_lastMessageAt_idx" ON "SupportTicket"("status", "lastMessageAt");
CREATE INDEX "SupportTicket_assignedAdminEmail_status_lastMessageAt_idx" ON "SupportTicket"("assignedAdminEmail", "status", "lastMessageAt");
CREATE INDEX "SupportTicket_category_createdAt_idx" ON "SupportTicket"("category", "createdAt");

CREATE UNIQUE INDEX "SupportMessage_ticketId_idempotencyKey_key" ON "SupportMessage"("ticketId", "idempotencyKey");
CREATE INDEX "SupportMessage_ticketId_createdAt_idx" ON "SupportMessage"("ticketId", "createdAt");
CREATE INDEX "SupportMessage_authorUserId_createdAt_idx" ON "SupportMessage"("authorUserId", "createdAt");

CREATE UNIQUE INDEX "SupportGuestToken_tokenHash_key" ON "SupportGuestToken"("tokenHash");
CREATE INDEX "SupportGuestToken_ticketId_purpose_expiresAt_idx" ON "SupportGuestToken"("ticketId", "purpose", "expiresAt");
CREATE INDEX "SupportGuestToken_expiresAt_idx" ON "SupportGuestToken"("expiresAt");

CREATE UNIQUE INDEX "SupportEmailOutbox_idempotencyKey_key" ON "SupportEmailOutbox"("idempotencyKey");
CREATE INDEX "SupportEmailOutbox_sentAt_failedAt_availableAt_idx" ON "SupportEmailOutbox"("sentAt", "failedAt", "availableAt");
CREATE INDEX "SupportEmailOutbox_ticketId_createdAt_idx" ON "SupportEmailOutbox"("ticketId", "createdAt");

CREATE UNIQUE INDEX "SupportRateLimit_keyHash_windowStart_key" ON "SupportRateLimit"("keyHash", "windowStart");
CREATE INDEX "SupportRateLimit_expiresAt_idx" ON "SupportRateLimit"("expiresAt");

ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_requesterUserId_fkey" FOREIGN KEY ("requesterUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "SupportGuestToken" ADD CONSTRAINT "SupportGuestToken_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupportEmailOutbox" ADD CONSTRAINT "SupportEmailOutbox_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE SET NULL ON UPDATE CASCADE;
