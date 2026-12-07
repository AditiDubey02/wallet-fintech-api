
const pool = require("../config/db");

// Helper for pagination
const getPagination = (query) => {
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const limit = Math.min(
        Math.max(parseInt(query.limit, 10) || 10, 1),
        100
    );

    return {
        page,
        limit,
        offset: (page - 1) * limit
    };
};

// 1. View all users
const getAllUsers = async (req, res, next) => {
    try {
        const { page, limit, offset } = getPagination(req.query);

        const [users] = await pool.query(
            `SELECT id, name, email, role, deleted_at, created_at
             FROM users
             ORDER BY id DESC
             LIMIT ? OFFSET ?`,
            [limit, offset]
        );

        const [countResult] = await pool.query(
            `SELECT COUNT(*) AS total FROM users`
        );

        const total = Number(countResult[0].total);

        res.status(200).json({
            success: true,
            users,
            pagination: {
                currentPage: page,
                limit,
                totalUsers: total,
                totalPages: Math.ceil(total / limit)
            }
        });

    } catch (error) {
        next(error);
    }
};

// 2. View all wallets
const getAllWallets = async (req, res, next) => {
    try {
        const { page, limit, offset } = getPagination(req.query);

        const [wallets] = await pool.query(
            `SELECT
                w.id,
                w.user_id,
                u.name,
                u.email,
                w.balance,
                w.currency,
                w.status,
                w.created_at
             FROM wallets w
             INNER JOIN users u ON w.user_id = u.id
             ORDER BY w.id DESC
             LIMIT ? OFFSET ?`,
            [limit, offset]
        );

        const [countResult] = await pool.query(
            `SELECT COUNT(*) AS total FROM wallets`
        );

        const total = Number(countResult[0].total);

        res.status(200).json({
            success: true,
            wallets,
            pagination: {
                currentPage: page,
                limit,
                totalWallets: total,
                totalPages: Math.ceil(total / limit)
            }
        });

    } catch (error) {
        next(error);
    }
};

// 3. View all transactions
const getAllTransactions = async (req, res, next) => {
    try {
        const { page, limit, offset } = getPagination(req.query);

        const [transactions] = await pool.query(
            `SELECT
                t.id,
                t.reference,
                t.type,
                t.amount,
                t.status,
                t.description,
                t.created_at,
                sender.user_id AS sender_user_id,
                receiver.user_id AS receiver_user_id
             FROM transactions t
             LEFT JOIN wallets sender
                ON t.sender_wallet_id = sender.id
             LEFT JOIN wallets receiver
                ON t.receiver_wallet_id = receiver.id
             ORDER BY t.created_at DESC
             LIMIT ? OFFSET ?`,
            [limit, offset]
        );

        const [countResult] = await pool.query(
            `SELECT COUNT(*) AS total FROM transactions`
        );

        const total = Number(countResult[0].total);

        res.status(200).json({
            success: true,
            transactions,
            pagination: {
                currentPage: page,
                limit,
                totalTransactions: total,
                totalPages: Math.ceil(total / limit)
            }
        });

    } catch (error) {
        next(error);
    }
};

// 4. Admin dashboard statistics
const getDashboardStats = async (req, res, next) => {
    try {
        const [[userStats]] = await pool.query(
            `SELECT
                COUNT(*) AS totalUsers,
                SUM(role = 'ADMIN') AS totalAdmins,
                SUM(role = 'USER') AS totalRegularUsers
             FROM users
             WHERE deleted_at IS NULL`
        );

        const [[walletStats]] = await pool.query(
            `SELECT
                COUNT(*) AS totalWallets,
                COALESCE(SUM(balance), 0) AS totalWalletBalance,
                SUM(status = 'ACTIVE') AS activeWallets,
                SUM(status = 'FROZEN') AS frozenWallets
             FROM wallets`
        );

        const [[transactionStats]] = await pool.query(
            `SELECT
                COUNT(*) AS totalTransactions,
                COALESCE(SUM(type = 'DEPOSIT'), 0) AS totalDeposits,
                COALESCE(SUM(type = 'WITHDRAW'), 0) AS totalWithdrawals,
                COALESCE(SUM(type = 'TRANSFER'), 0) AS totalTransfers,
                COALESCE(SUM(
                    CASE WHEN type = 'DEPOSIT' AND status = 'SUCCESS'
                    THEN amount ELSE 0 END
                ), 0) AS totalDepositAmount
             FROM transactions`
        );

        res.status(200).json({
            success: true,
            dashboard: {
                users: userStats,
                wallets: walletStats,
                transactions: transactionStats
            }
        });

    } catch (error) {
        next(error);
    }
};
const fs = require("fs");
const csv = require("csv-parser");
const transactionService = require("../services/transactionService");


const importTransactionsCsv = async (req, res, next) => {
    if (!req.file) {
        return res.status(400).json({
            success: false,
            message: "Please upload a CSV file using the field name 'file'"
        });
    }

    const BATCH_SIZE = 500;
    const MAX_REPORTED_ERRORS = 100;

    let batch = [];
    let rowNumber = 1;
    let totalImported = 0;
    let totalFailed = 0;
    const errors = [];

    const addErrors = (newErrors) => {
        const remaining = MAX_REPORTED_ERRORS - errors.length;

        if (remaining > 0) {
            errors.push(...newErrors.slice(0, remaining));
        }
    };

    const processBatch = async () => {
        if (batch.length === 0) return;

        const currentBatch = batch;
        batch = [];

        try {
            const result =
                await transactionService.importTransactionBatch(currentBatch);

            totalImported += result.imported;
            totalFailed += result.failed;

            addErrors(result.errors || []);

        } catch (error) {
            // The service rolls back the entire failed batch.
            totalFailed += currentBatch.length;

            addErrors([{
                row: currentBatch[0].rowNumber,
                message: `Batch failed: ${error.message}`
            }]);
        }
    };

    try {
        const expectedHeaders = [
            "idempotency_key",
            "type",
            "sender_user_id",
            "receiver_user_id",
            "amount",
            "description"
        ];

        const stream = fs
            .createReadStream(req.file.path)
            .pipe(csv({ strict: true }));

        // Async iteration waits for each batch to finish.
        // This applies backpressure and avoids unbounded memory growth.
        for await (const row of stream) {
            rowNumber++;

            const actualHeaders = Object.keys(row).sort();
            const requiredHeaders = [...expectedHeaders].sort();

            if (rowNumber === 2) {
                const headersMatch =
                    JSON.stringify(actualHeaders) ===
                    JSON.stringify(requiredHeaders);

                if (!headersMatch) {
                    return res.status(400).json({
                        success: false,
                        message: "Invalid CSV headers",
                        expectedHeaders
                    });
                }
            }

            row.rowNumber = rowNumber;
            batch.push(row);

            if (batch.length >= BATCH_SIZE) {
                await processBatch();
            }
        }

        if (rowNumber === 1) {
            return res.status(400).json({
                success: false,
                message: "CSV file is empty or has no header"
            });
        }

        await processBatch();

        return res.status(200).json({
            success: true,
            message: "CSV import processing completed",
            summary: {
                totalRows: totalImported + totalFailed,
                imported: totalImported,
                failed: totalFailed,
                batchSize: BATCH_SIZE,
                reportedErrors: errors.length,
                errors
            }
        });

    } catch (error) {
        next(error);

    } finally {
        // Remove the temporary uploaded CSV file.
        fs.promises.unlink(req.file.path).catch(() => {});
    }
};



module.exports = {
    getAllUsers,
    getAllWallets,
    getAllTransactions,
    getDashboardStats,
    importTransactionsCsv
};