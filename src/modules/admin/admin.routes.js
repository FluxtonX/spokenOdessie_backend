const express = require("express");
const adminOnly = require("../../middlewares/adminOnly.middleware");
const { rateLimiters } = require("../../middlewares/rateLimit.middleware");
const controller = require("./admin.controller");
const supportController = require("../support/support.controller");
const newsletterAdminController = require("../newsletter/newsletter.admin.controller");

const router = express.Router();

router.post("/auth/login", rateLimiters.auth, controller.login);
router.use(adminOnly);
router.get("/auth/me", controller.getCurrentAdmin);
router.post("/auth/logout", controller.logout);
router.get("/dashboard", controller.getOverview);
router.get("/users", controller.getUsers);
router.get("/users/:id", controller.getUserDetails);
router.get("/families", controller.getFamilies);
router.get("/families/:id", controller.getFamilyDetails);
router.get("/content", controller.getContent);
router.get("/content/:id", controller.getContentDetails);
router.patch("/content/:id/status", controller.updateContentStatus);
router.patch("/users/:id/status", controller.updateUserStatus);
router.patch("/families/:familyId/invitations/:invitationId", controller.updateFamilyInvitation);
router.get("/activity", controller.getAdminActivity);
router.get("/newsletter/subscribers", newsletterAdminController.listAdminSubscribers);
router.get("/support/summary", supportController.getAdminQueueSummary);
router.get("/support/email-outbox/failed", supportController.listFailedSupportEmails);
router.post("/support/email-outbox/:outboxId/retry", supportController.retryFailedSupportEmail);
router.get("/support/tickets", supportController.listAdminTickets);
router.get("/support/tickets/:ticketId", supportController.getAdminTicket);
router.post("/support/tickets/:ticketId/messages", supportController.addAdminMessage);
router.patch("/support/tickets/:ticketId", supportController.updateAdminTicket);

module.exports = router;
