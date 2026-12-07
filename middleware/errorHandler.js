
const { logger } = require("../utils/logger");

const errorHandler = (err, req, res, next) => {

    // Delegate if response has already started
    if (res.headersSent) {
        return next(err);
    }

    let statusCode = err.statusCode || err.status || 500;
    let message = err.message || "Internal Server Error";

    // Handle duplicate MySQL entries
    if (err.code === "ER_DUP_ENTRY") {
        statusCode = 409;
        message = "Duplicate record already exists";
    }

    // Handle MySQL foreign key errors
    if (
        err.code === "ER_NO_REFERENCED_ROW_2" ||
        err.code === "ER_ROW_IS_REFERENCED_2"
    ) {
        statusCode = 400;
        message = "Invalid or referenced database record";
    }

    // Handle Multer file upload errors
    if (err.code === "LIMIT_FILE_SIZE") {
        statusCode = 413;
        message = "Uploaded file exceeds the allowed size";
    }

    if (err.code === "LIMIT_UNEXPECTED_FILE") {
        statusCode = 400;
        message = "Unexpected file field";
    }

    // Ensure valid HTTP error status
    if (statusCode < 400 || statusCode > 599) {
        statusCode = 500;
    }

    // Log detailed error internally
    logger.error("Application Error", {
        message: err.message,
        stack: err.stack,
        method: req.method,
        url: req.originalUrl,
        statusCode,
        ip: req.ip
    });

    // Do not expose internal server errors
    const responseMessage =
        statusCode >= 500
            ? "Internal Server Error"
            : message;

    return res.status(statusCode).json({
        success: false,
        message: responseMessage
    });
};

module.exports = errorHandler;
