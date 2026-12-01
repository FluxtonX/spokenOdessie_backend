UPDATE "SupportTicket" AS ticket
SET "adminNeedsReply" = latest_message."senderType" <> 'ADMIN'
FROM (
  SELECT DISTINCT ON ("ticketId") "ticketId", "senderType"
  FROM "SupportMessage"
  WHERE "isInternal" = false
  ORDER BY "ticketId", "createdAt" DESC, "id" DESC
) AS latest_message
WHERE ticket."id" = latest_message."ticketId";
