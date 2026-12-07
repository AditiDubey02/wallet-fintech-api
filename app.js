
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const { generalLimiter } = require("./middleware/rateLimiter");

const authRoutes = require("./routes/authRoutes");
const walletRoutes = require("./routes/walletRoutes");
const adminRoutes = require("./routes/adminRoutes");
const { requestLogger } = require("./utils/logger");
const errorHandler = require("./middleware/errorHandler");

const app = express();

// Security headers
app.use(helmet());

// Allow only configured frontend origins
const allowedOrigins = (
    process.env.CLIENT_URL || "http://localhost:3000"
).split(",");

app.use(cors({
    origin: allowedOrigins,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
    credentials: true
}));

// Parse JSON requests
app.use(express.json({ limit: "1mb" }));

// General API rate limiter
app.use(generalLimiter);

// Test API
app.get("/", (req, res) => {
    res.status(200).json({
        success: true,
        message: "Wallet Management API is running"
    });
});

// API routes
app.use("/api/auth", authRoutes);
app.use("/api/wallet", walletRoutes);
app.use("/api/admin", adminRoutes);
app.use(requestLogger);

// General API rate limiter
app.use(generalLimiter);

app.use(errorHandler);
// 404 handler
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "API route not found"
    });
});

module.exports = app;
