ALTER TABLE "SupportTicket"
ADD COLUMN "adminUnread" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "SupportTicket_adminUnread_lastMessageAt_idx"
ON "SupportTicket"("adminUnread", "lastMessageAt");
