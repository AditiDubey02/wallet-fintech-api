
const rateLimit = require("express-rate-limit");
const { RedisStore } = require("rate-limit-redis");

const redis = require("../config/redis");

// 1. General API limiter: 100 requests per 15 minutes per IP
const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-7",
    legacyHeaders: false,

    store: new RedisStore({
        sendCommand: (...args) => redis.sendCommand(args),
        prefix: "general-limit:"
    }),

    message: {
        success: false,
        message: "Too many requests. Please try again later."
    }
});

// 2. Login limiter: 5 attempts per minute per IP
const loginLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 5,
    standardHeaders: "draft-7",
    legacyHeaders: false,

    store: new RedisStore({
        sendCommand: (...args) => redis.sendCommand(args),
        prefix: "login-limit:"
    }),

    message: {
        success: false,
        message: "Too many login attempts. Try again after one minute."
    }
});

// 3. Transaction limiter: 20 requests per minute per authenticated user
const transactionLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: "draft-7",
    legacyHeaders: false,

    // Authentication middleware must run before this limiter.
    keyGenerator: (req) => String(req.user.id),

    store: new RedisStore({
        sendCommand: (...args) => redis.sendCommand(args),
        prefix: "transaction-limit:"
    }),

    message: {
        success: false,
        message: "Transaction request limit exceeded. Try again after one minute."
    }
});

module.exports = {
    generalLimiter,
    loginLimiter,
    transactionLimiter
};
