
const pool = require("../config/db");
const { randomUUID } = require("crypto");

// Validate amount without floating-point conversion
const isValidAmount = (amount) => {
    return (
        typeof amount === "string" &&
        /^\d{1,16}(\.\d{1,2})?$/.test(amount) &&
        !/^0+(\.0+)?$/.test(amount)
    );
};

// GET WALLET BALANCE
exports.getWallet = async (req, res) => {
    try {
        const userId = req.user.id;

        const [wallets] = await pool.execute(
            `SELECT id, user_id, balance, currency, status
             FROM wallets
             WHERE user_id = ? AND status = 'ACTIVE'`,
            [userId]
        );

        if (wallets.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Active wallet not found"
            });
        }

        return res.status(200).json({
            success: true,
            data: wallets[0]
        });

    } catch (error) {
        console.error("Get wallet error:", error);

        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};


// DEPOSIT MONEY
exports.deposit = async (req, res) => {
    const { amount, description } = req.body;
    const idempotencyKey = req.headers["idempotency-key"];

    if (!isValidAmount(amount)) {
        return res.status(400).json({
            success: false,
            message: "Enter a valid amount with maximum 2 decimal places"
        });
    }

    if (!idempotencyKey || idempotencyKey.length > 100) {
        return res.status(400).json({
            success: false,
            message: "A valid Idempotency-Key header is required"
        });
    }

    let connection;
    let transactionStarted = false;

    try {
        connection = await pool.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        const userId = req.user.id;

        // Lock wallet row
        const [wallets] = await connection.execute(
            `SELECT id, balance, status
             FROM wallets
             WHERE user_id = ?
             FOR UPDATE`,
            [userId]
        );

        if (wallets.length === 0 || wallets[0].status !== "ACTIVE") {
            throw Object.assign(
                new Error("Active wallet not found"),
                { statusCode: 404 }
            );
        }

        const wallet = wallets[0];

        // Check duplicate request
        const [existing] = await connection.execute(
            `SELECT id, reference, type, amount,
                    receiver_wallet_id, sender_wallet_id
             FROM transactions
             WHERE idempotency_key = ?`,
            [idempotencyKey]
        );

        if (existing.length > 0) {
            const previous = existing[0];

            if (
                previous.type === "DEPOSIT" &&
                previous.receiver_wallet_id === wallet.id &&
                previous.amount === amount
            ) {
                await connection.commit();
                transactionStarted = false;

                return res.status(200).json({
                    success: true,
                    message: "This deposit was already processed",
                    transaction: previous
                });
            }

            throw Object.assign(
                new Error("Idempotency key already used"),
                { statusCode: 409 }
            );
        }

        const reference = randomUUID();

        // Create transaction record
        const [result] = await connection.execute(
            `INSERT INTO transactions
             (reference, idempotency_key, receiver_wallet_id,
              type, amount, status, description)
             VALUES (?, ?, ?, 'DEPOSIT', ?, 'SUCCESS', ?)`,
            [
                reference,
                idempotencyKey,
                wallet.id,
                amount,
                description || "Wallet deposit"
            ]
        );

        // Increase wallet balance
        await connection.execute(
            `UPDATE wallets
             SET balance = balance + ?
             WHERE id = ?`,
            [amount, wallet.id]
        );

        // Read updated balance
        const [updatedWallet] = await connection.execute(
            `SELECT balance FROM wallets WHERE id = ?`,
            [wallet.id]
        );

        // Create ledger entry
        await connection.execute(
            `INSERT INTO ledger
             (transaction_id, wallet_id, entry_type,
              amount, balance_after)
             VALUES (?, ?, 'CREDIT', ?, ?)`,
            [
                result.insertId,
                wallet.id,
                amount,
                updatedWallet[0].balance
            ]
        );

        await connection.commit();
        transactionStarted = false;

        return res.status(201).json({
            success: true,
            message: "Deposit successful",
            data: {
                reference,
                amount,
                balance: updatedWallet[0].balance
            }
        });

    } catch (error) {
        if (connection && transactionStarted) {
            await connection.rollback();
        }

        if (error.statusCode) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }

        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                success: false,
                message: "Duplicate transaction request"
            });
        }

        console.error("Deposit error:", error);

        return res.status(500).json({
            success: false,
            message: "Deposit failed"
        });

    } finally {
        if (connection) connection.release();
    }
};


// WITHDRAW MONEY
exports.withdraw = async (req, res) => {
    const { amount, description } = req.body;
    const idempotencyKey = req.headers["idempotency-key"];

    if (!isValidAmount(amount)) {
        return res.status(400).json({
            success: false,
            message: "Enter a valid amount with maximum 2 decimal places"
        });
    }

    if (!idempotencyKey || idempotencyKey.length > 100) {
        return res.status(400).json({
            success: false,
            message: "A valid Idempotency-Key header is required"
        });
    }

    let connection;
    let transactionStarted = false;

    try {
        connection = await pool.getConnection();

        await connection.beginTransaction();
        transactionStarted = true;

        const userId = req.user.id;

        // Lock wallet row
        const [wallets] = await connection.execute(
            `SELECT id, balance, status
             FROM wallets
             WHERE user_id = ?
             FOR UPDATE`,
            [userId]
        );

        if (wallets.length === 0 || wallets[0].status !== "ACTIVE") {
            throw Object.assign(
                new Error("Active wallet not found"),
                { statusCode: 404 }
            );
        }

        const wallet = wallets[0];

        // Check duplicate request
        const [existing] = await connection.execute(
            `SELECT id, reference, type, amount,
                    sender_wallet_id, receiver_wallet_id
             FROM transactions
             WHERE idempotency_key = ?`,
            [idempotencyKey]
        );

        if (existing.length > 0) {
            const previous = existing[0];

            if (
                previous.type === "WITHDRAW" &&
                previous.sender_wallet_id === wallet.id &&
                previous.amount === amount
            ) {
                await connection.commit();
                transactionStarted = false;

                return res.status(200).json({
                    success: true,
                    message: "This withdrawal was already processed",
                    transaction: previous
                });
            }

            throw Object.assign(
                new Error("Idempotency key already used"),
                { statusCode: 409 }
            );
        }

        // Conditional debit prevents negative balance
        const [updateResult] = await connection.execute(
            `UPDATE wallets
             SET balance = balance - ?
             WHERE id = ?
             AND status = 'ACTIVE'
             AND balance >= ?`,
            [amount, wallet.id, amount]
        );

        if (updateResult.affectedRows !== 1) {
            throw Object.assign(
                new Error("Insufficient wallet balance"),
                { statusCode: 400 }
            );
        }

        const reference = randomUUID();

        // Create transaction record
        const [result] = await connection.execute(
            `INSERT INTO transactions
             (reference, idempotency_key, sender_wallet_id,
              type, amount, status, description)
             VALUES (?, ?, ?, 'WITHDRAW', ?, 'SUCCESS', ?)`,
            [
                reference,
                idempotencyKey,
                wallet.id,
                amount,
                description || "Wallet withdrawal"
            ]
        );

        // Read updated balance
        const [updatedWallet] = await connection.execute(
            `SELECT balance FROM wallets WHERE id = ?`,
            [wallet.id]
        );

        // Create debit ledger entry
        await connection.execute(
            `INSERT INTO ledger
             (transaction_id, wallet_id, entry_type,
              amount, balance_after)
             VALUES (?, ?, 'DEBIT', ?, ?)`,
            [
                result.insertId,
                wallet.id,
                amount,
                updatedWallet[0].balance
            ]
        );

        await connection.commit();
        transactionStarted = false;

        return res.status(201).json({
            success: true,
            message: "Withdrawal successful",
            data: {
                reference,
                amount,
                balance: updatedWallet[0].balance
            }
        });

    } catch (error) {
        if (connection && transactionStarted) {
            await connection.rollback();
        }

        if (error.statusCode) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }

        if (error.code === "ER_DUP_ENTRY") {
            return res.status(409).json({
                success: false,
                message: "Duplicate transaction request"
            });
        }

        console.error("Withdrawal error:", error);

        return res.status(500).json({
            success: false,
            message: "Withdrawal failed"
        });

    } finally {
        if (connection) connection.release();
    }
};
