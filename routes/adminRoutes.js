
const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const crypto = require("crypto");

const adminController = require("../controllers/adminController");
const { authenticateUser } = require("../middleware/auth");
const { requireAdmin } = require("../middleware/admin");

// Store uploaded files on disk, not in RAM
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, path.join(__dirname, "../uploads"));
    },

    filename: (req, file, cb) => {
        const uniqueName =
            Date.now() + "-" + crypto.randomBytes(8).toString("hex") + ".csv";

        cb(null, uniqueName);
    }
});

// Accept CSV files only
const upload = multer({
    storage,
    fileFilter: (req, file, cb) => {
        if (path.extname(file.originalname).toLowerCase() !== ".csv") {
            return cb(new Error("Only CSV files are allowed"));
        }

        cb(null, true);
    },
    limits: {
        fileSize: 100 * 1024 * 1024 // 100 MB maximum
    }
});

// All admin routes require authentication and ADMIN role
router.use(authenticateUser);
router.use(requireAdmin);

// Dashboard
router.get("/dashboard", adminController.getDashboardStats);

// View users
router.get("/users", adminController.getAllUsers);

// View wallets
router.get("/wallets", adminController.getAllWallets);

// View transactions
router.get("/transactions", adminController.getAllTransactions);

// Import transactions from CSV
router.post(
    "/import-transactions",
    upload.single("file"),
    adminController.importTransactionsCsv
);

module.exports = router;
