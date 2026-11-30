const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });
require("dotenv").config();

const http = require("http");

const app = require("./app");
const connectDB = require("./config/db");
const { initializeSocket } = require("./socket");
const { startSupportEmailWorker } = require("./modules/support/support.emailOutbox");

const PORT = process.env.PORT || 5000;

const startServer = async () => {
  try {
    await connectDB();

    const stopSupportEmailWorker = startSupportEmailWorker();

    const server = http.createServer(app);
    initializeSocket(server);
    server.on("close", stopSupportEmailWorker);

    server.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start server:", error.message);
    process.exit(1);
  }
};

// GitHub Actions redeploys this backend when changes are pushed to main.
// This comment is a harmless redeploy trigger; it does not change server behavior.
startServer();
