const { Server } = require("socket.io");
const { protect } = require("../middlewares/auth.middleware");
const { canUserAccessMemory } = require("../services/memoryAccess.service");

let ioInstance = null;

const initializeSocket = (server) => {
  const io = new Server(server, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"],
    },
  });

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (!token || typeof token !== "string") {
      return next(Object.assign(new Error("Authentication required"), { data: { code: "AUTH_REQUIRED" } }));
    }

    const request = {
      headers: {
        authorization: `Bearer ${token}`,
        "user-agent": socket.handshake.headers["user-agent"] || "",
        "x-forwarded-for": socket.handshake.headers["x-forwarded-for"] || "",
      },
      ip: socket.handshake.address,
      skipSessionRegistration: true,
    };
    const response = {
      statusCode: 401,
      status(code) { this.statusCode = code; return this; },
      json(body) {
        const error = new Error(body?.message || "Socket authentication failed");
        error.data = { code: body?.code || "AUTH_INVALID", status: this.statusCode };
        next(error);
      },
    };

    try {
      await protect(request, response, () => {
        if (!request.user?.id) {
          return next(Object.assign(new Error("Authenticated user was not found"), { data: { code: "AUTH_INVALID" } }));
        }
        socket.data.userId = request.user.id;
        next();
      });
    } catch (error) {
      next(Object.assign(new Error("Socket authentication failed"), { data: { code: "AUTH_INVALID" } }));
    }
  });

  ioInstance = io;

  io.on("connection", (socket) => {
    console.log(`Socket connected: ${socket.id}`);
    socket.join(`user:${socket.data.userId}`);
    console.log(`Socket ${socket.id} joined its authenticated user room`);

    socket.on("join:memory_room", async (requestedMemoryId) => {
      const memoryId = typeof requestedMemoryId === "string" ? requestedMemoryId.trim() : "";
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(memoryId)) return;

      try {
        const allowed = await canUserAccessMemory({ memoryId, userId: socket.data.userId });
        if (allowed) socket.join(`memory:${memoryId}`);
        else socket.leave(`memory:${memoryId}`);
      } catch (error) {
        socket.leave(`memory:${memoryId}`);
        console.warn("Socket memory-room authorization failed:", error.message);
      }
    });

    socket.on("leave:memory_room", (requestedMemoryId) => {
      const memoryId = typeof requestedMemoryId === "string" ? requestedMemoryId.trim() : "";
      if (/^[A-Za-z0-9_-]{1,128}$/.test(memoryId)) {
        socket.leave(`memory:${memoryId}`);
      }
    });

    socket.on("disconnect", () => {
      console.log(`Socket disconnected: ${socket.id}`);
    });
  });

  return io;
};

const sendNotificationToUser = (userId, notificationData) => {
  if (ioInstance && userId) {
    ioInstance.to(`user:${userId}`).emit("notification:new", notificationData);
    console.log(`Pushed real-time notification to user:${userId}`, notificationData.title);
  }
};

const sendMemoryEvent = (memoryId, eventName, data) => {
  if (!ioInstance || typeof memoryId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(memoryId)) return;

  const room = `memory:${memoryId}`;
  void (async () => {
    const sockets = await ioInstance.in(room).fetchSockets();
    await Promise.all(sockets.map(async (socket) => {
      const allowed = await canUserAccessMemory({ memoryId, userId: socket.data?.userId });
      if (allowed) socket.emit(eventName, data);
      else await socket.leave(room);
    }));
  })().catch((error) => {
    console.warn("Could not dispatch authorized memory event:", error.message);
  });
};

module.exports = {
  initializeSocket,
  sendNotificationToUser,
  sendMemoryEvent,
};
