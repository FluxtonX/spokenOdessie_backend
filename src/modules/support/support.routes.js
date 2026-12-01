const express = require("express");
const { protect } = require("../../middlewares/auth.middleware");
const controller = require("./support.controller");

const router = express.Router();

router.post("/guest/requests", controller.guestSubmissionLimit, controller.createGuestTicket);
router.post("/guest/access/exchange", controller.guestTokenLimit, controller.exchangeGuestLink);
router.post("/guest/access-link", controller.guestAccessLimit, controller.requestGuestAccess);
router.get("/guest/requests/:ticketNumber", controller.guestSession, controller.getGuestTicket);
router.post("/guest/requests/:ticketNumber/messages", controller.guestSession, controller.userWriteLimit, controller.addGuestMessage);
router.delete("/guest/requests/:ticketNumber/access", controller.guestSession, controller.revokeGuestSession);

router.use(protect);
router.post("/requests", controller.userWriteLimit, controller.createAuthenticatedTicket);
router.get("/requests", controller.listUserTickets);
router.get("/requests/by-number/:ticketNumber", controller.getUserTicketByNumber);
router.get("/requests/:ticketId", controller.getUserTicket);
router.post("/requests/:ticketId/messages", controller.userWriteLimit, controller.addUserMessage);

module.exports = router;
