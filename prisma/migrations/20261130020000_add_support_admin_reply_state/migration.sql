ALTER TABLE "SupportTicket"
ADD COLUMN "adminNeedsReply" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "SupportTicket_adminNeedsReply_lastMessageAt_idx"
ON "SupportTicket"("adminNeedsReply", "lastMessageAt");
