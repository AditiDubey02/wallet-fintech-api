
const pool = require('../config/db');
const { v4: uuidv4 } = require('uuid');

// TRANSFER MONEY
const transferMoney = async (
    senderUserId,
    receiverUserId,
    amount,
    idempotencyKey
) => {
    // Validate before opening a database connection
    if (String(senderUserId) === String(receiverUserId)) {
        throw new Error('You cannot transfer money to yourself');
    }

    if (
        typeof amount !== 'string' ||
        !/^\d{1,16}(\.\d{1,2})?$/.test(amount) ||
        Number(amount) <= 0
    ) {
        throw new Error('Invalid transfer amount');
    }

    if (
        typeof idempotencyKey !== 'string' ||
        !idempotencyKey.trim() ||
        idempotencyKey.length > 100
    ) {
        throw new Error('A valid idempotency key is required');
    }

    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        // Check for an already processed request
        const [existing] = await connection.query(
            `SELECT id, reference, amount, type,
                    sender_wallet_id, receiver_wallet_id
             FROM transactions
             WHERE idempotency_key = ?`,
            [idempotencyKey]
        );

        if (existing.length > 0) {
            const previous = existing[0];

            const sameAmount =
                Number(previous.amount).toFixed(2) ===
                Number(amount).toFixed(2);

            const [previousWallets] = await connection.query(
                `SELECT id, user_id
                 FROM wallets
                 WHERE id IN (?, ?)`,
                [
                    previous.sender_wallet_id,
                    previous.receiver_wallet_id
                ]
            );

            const sameSender = previousWallets.some(
                wallet =>
                    String(wallet.id) === String(previous.sender_wallet_id) &&
                    String(wallet.user_id) === String(senderUserId)
            );

            const sameReceiver = previousWallets.some(
                wallet =>
                    String(wallet.id) === String(previous.receiver_wallet_id) &&
                    String(wallet.user_id) === String(receiverUserId)
            );

            if (
                previous.type !== 'TRANSFER' ||
                !sameAmount ||
                !sameSender ||
                !sameReceiver
            ) {
                throw new Error(
                    'Idempotency key already used for a different request'
                );
            }

            await connection.rollback();

            return {
                message: 'Transfer already processed',
                reference: previous.reference
            };
        }

        // Find sender and receiver wallets
        const [wallets] = await connection.query(
            `SELECT id, user_id, balance, status
             FROM wallets
             WHERE user_id IN (?, ?)
             ORDER BY id ASC`,
            [senderUserId, receiverUserId]
        );

        if (wallets.length !== 2) {
            throw new Error('Sender or receiver wallet not found');
        }

        const senderWallet = wallets.find(
            wallet => String(wallet.user_id) === String(senderUserId)
        );

        const receiverWallet = wallets.find(
            wallet => String(wallet.user_id) === String(receiverUserId)
        );

        if (!senderWallet || !receiverWallet) {
            throw new Error('Wallet not found');
        }

        // Lock wallets in a consistent order
        const walletIds = [
            senderWallet.id,
            receiverWallet.id
        ].sort((a, b) => Number(a) - Number(b));

        const [lockedWallets] = await connection.query(
            `SELECT id, user_id, balance, status
             FROM wallets
             WHERE id IN (?, ?)
             ORDER BY id ASC
             FOR UPDATE`,
            walletIds
        );

        const lockedSender = lockedWallets.find(
            wallet => String(wallet.user_id) === String(senderUserId)
        );

        const lockedReceiver = lockedWallets.find(
            wallet => String(wallet.user_id) === String(receiverUserId)
        );

        if (
            !lockedSender ||
            !lockedReceiver ||
            lockedSender.status !== 'ACTIVE' ||
            lockedReceiver.status !== 'ACTIVE'
        ) {
            throw new Error('Both wallets must be active');
        }

        // Debit sender
        const [debitResult] = await connection.query(
            `UPDATE wallets
             SET balance = balance - ?
             WHERE id = ?
             AND status = 'ACTIVE'
             AND balance >= ?`,
            [amount, lockedSender.id, amount]
        );

        if (debitResult.affectedRows !== 1) {
            throw new Error('Insufficient wallet balance');
        }

        // Credit receiver
        const [creditResult] = await connection.query(
            `UPDATE wallets
             SET balance = balance + ?
             WHERE id = ?
             AND status = 'ACTIVE'`,
            [amount, lockedReceiver.id]
        );

        if (creditResult.affectedRows !== 1) {
            throw new Error('Receiver wallet could not be credited');
        }

        // Fetch updated balances
        const [updatedWallets] = await connection.query(
            `SELECT id, balance
             FROM wallets
             WHERE id IN (?, ?)`,
            [lockedSender.id, lockedReceiver.id]
        );

        const updatedSender = updatedWallets.find(
            wallet => String(wallet.id) === String(lockedSender.id)
        );

        const updatedReceiver = updatedWallets.find(
            wallet => String(wallet.id) === String(lockedReceiver.id)
        );

        if (!updatedSender || !updatedReceiver) {
            throw new Error('Unable to retrieve updated wallet balances');
        }

        const reference = uuidv4();

        // Create transaction record
        const [transactionResult] = await connection.query(
            `INSERT INTO transactions
             (
                reference,
                idempotency_key,
                sender_wallet_id,
                receiver_wallet_id,
                type,
                amount,
                status,
                description
             )
             VALUES (?, ?, ?, ?, 'TRANSFER', ?, 'SUCCESS', ?)`,
            [
                reference,
                idempotencyKey,
                lockedSender.id,
                lockedReceiver.id,
                amount,
                'Wallet-to-wallet transfer'
            ]
        );

        // Record sender debit
        await connection.query(
            `INSERT INTO ledger
             (transaction_id, wallet_id, entry_type, amount, balance_after)
             VALUES (?, ?, 'DEBIT', ?, ?)`,
            [
                transactionResult.insertId,
                lockedSender.id,
                amount,
                updatedSender.balance
            ]
        );

        // Record receiver credit
        await connection.query(
            `INSERT INTO ledger
             (transaction_id, wallet_id, entry_type, amount, balance_after)
             VALUES (?, ?, 'CREDIT', ?, ?)`,
            [
                transactionResult.insertId,
                lockedReceiver.id,
                amount,
                updatedReceiver.balance
            ]
        );

        await connection.commit();

        return {
            message: 'Transfer successful',
            reference,
            amount
        };

    } catch (error) {
        await connection.rollback();
        throw error;

    } finally {
        connection.release();
    }
};


// GET TRANSACTION HISTORY
const getTransactionHistory = async (userId, filters = {}) => {
    const page = Math.max(
        parseInt(filters.page, 10) || 1,
        1
    );

    const limit = Math.min(
        Math.max(parseInt(filters.limit, 10) || 10, 1),
        100
    );

    const offset = (page - 1) * limit;

    const conditions = [
        '(sender_wallet.user_id = ? OR receiver_wallet.user_id = ?)'
    ];

    const params = [userId, userId];

    // Filter by transaction type
    if (filters.type) {
        const allowedTypes = ['DEPOSIT', 'WITHDRAW', 'TRANSFER'];
        const type = String(filters.type).toUpperCase();

        if (!allowedTypes.includes(type)) {
            throw new Error('Invalid transaction type');
        }

        conditions.push('t.type = ?');
        params.push(type);
    }

    // Filter by start date
    if (filters.startDate) {
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(filters.startDate) ||
            Number.isNaN(Date.parse(filters.startDate))
        ) {
            throw new Error('Invalid start date');
        }

        conditions.push('t.created_at >= ?');
        params.push(`${filters.startDate} 00:00:00`);
    }

    // Filter by end date
    if (filters.endDate) {
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(filters.endDate) ||
            Number.isNaN(Date.parse(filters.endDate))
        ) {
            throw new Error('Invalid end date');
        }

        conditions.push('t.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
        params.push(filters.endDate);
    }

    // Sorting
    const sortOrder =
        filters.sort === 'oldest' ? 'ASC' : 'DESC';

    const whereClause = conditions.join(' AND ');

    const [transactions] = await pool.query(
        `SELECT
            t.id,
            t.reference,
            t.type,
            t.amount,
            t.status,
            t.description,
            t.created_at,
            sender_wallet.user_id AS sender_user_id,
            receiver_wallet.user_id AS receiver_user_id
         FROM transactions t
         LEFT JOIN wallets sender_wallet
            ON t.sender_wallet_id = sender_wallet.id
         LEFT JOIN wallets receiver_wallet
            ON t.receiver_wallet_id = receiver_wallet.id
         WHERE ${whereClause}
         ORDER BY t.created_at ${sortOrder}, t.id ${sortOrder}
         LIMIT ? OFFSET ?`,
        [...params, limit, offset]
    );

    const [countResult] = await pool.query(
        `SELECT COUNT(*) AS total
         FROM transactions t
         LEFT JOIN wallets sender_wallet
            ON t.sender_wallet_id = sender_wallet.id
         LEFT JOIN wallets receiver_wallet
            ON t.receiver_wallet_id = receiver_wallet.id
         WHERE ${whereClause}`,
        params
    );

    const total = Number(countResult[0].total);

    return {
        transactions,
        pagination: {
            currentPage: page,
            limit,
            totalTransactions: total,
            totalPages: Math.ceil(total / limit)
        }
    };
};

// Convert monetary values to cents without floating-point arithmetic
const moneyToCents = (value) => {
    const amount = String(value || "").trim();

    if (!/^\d{1,16}(\.\d{1,2})?$/.test(amount)) {
        throw new Error("Invalid amount format");
    }

    const [whole, decimal = ""] = amount.split(".");
    const cents = BigInt(whole) * 100n + BigInt(decimal.padEnd(2, "0"));

    if (cents <= 0n) {
        throw new Error("Amount must be greater than zero");
    }

    return cents;
};

const centsToDecimal = (cents) => {
    return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
};

const parseUserId = (value) => {
    const id = String(value || "").trim();

    if (!/^[1-9]\d*$/.test(id)) {
        throw new Error("Invalid user ID");
    }

    return id;
};

// Process one batch of CSV transactions
const importTransactionBatch = async (rows) => {
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const errors = [];
        const acceptedRows = [];
        const seenKeys = new Set();

        // Validate CSV rows
        rows.forEach((row, index) => {
            try {
                const key = String(row.idempotency_key || "").trim();
                const type = String(row.type || "").trim().toUpperCase();
                const amountCents = moneyToCents(row.amount);

                if (!key || key.length > 100) {
                    throw new Error("Invalid idempotency key");
                }

                if (seenKeys.has(key)) {
                    throw new Error("Duplicate idempotency key in CSV");
                }

                seenKeys.add(key);

                if (!["DEPOSIT", "WITHDRAW", "TRANSFER"].includes(type)) {
                    throw new Error("Invalid transaction type");
                }

                let senderUserId = null;
                let receiverUserId = null;

                if (type === "DEPOSIT") {
                    if (String(row.sender_user_id || "").trim()) {
                        throw new Error("Deposit must not have a sender");
                    }

                    receiverUserId = parseUserId(row.receiver_user_id);
                }

                if (type === "WITHDRAW") {
                    if (String(row.receiver_user_id || "").trim()) {
                        throw new Error("Withdrawal must not have a receiver");
                    }

                    senderUserId = parseUserId(row.sender_user_id);
                }

                if (type === "TRANSFER") {
                    senderUserId = parseUserId(row.sender_user_id);
                    receiverUserId = parseUserId(row.receiver_user_id);

                    if (senderUserId === receiverUserId) {
                        throw new Error("Cannot transfer money to yourself");
                    }
                }

                acceptedRows.push({
                    rowNumber: row.rowNumber || index + 1,
                    key,
                    type,
                    amountCents,
                    senderUserId,
                    receiverUserId,
                    description: String(
                        row.description || "CSV transaction import"
                    ).trim().slice(0, 255)
                });

            } catch (error) {
                errors.push({
                    row: row.rowNumber || index + 1,
                    message: error.message
                });
            }
        });

        if (acceptedRows.length === 0) {
            await connection.rollback();

            return {
                imported: 0,
                failed: errors.length,
                errors
            };
        }

        // Check for previously processed idempotency keys
        const keys = acceptedRows.map(row => row.key);

        const [existingKeys] = await connection.query(
            `SELECT idempotency_key
             FROM transactions
             WHERE idempotency_key IN (?)`,
            [keys]
        );

        const existingSet = new Set(
            existingKeys.map(item => item.idempotency_key)
        );

        const newRows = [];

        for (const row of acceptedRows) {
            if (existingSet.has(row.key)) {
                errors.push({
                    row: row.rowNumber,
                    message: "Transaction already processed"
                });
            } else {
                newRows.push(row);
            }
        }

        if (newRows.length === 0) {
            await connection.rollback();

            return {
                imported: 0,
                failed: errors.length,
                errors
            };
        }

        // Collect every wallet's user ID needed by this batch
        const userIds = [
            ...new Set(
                newRows.flatMap(row => [
                    row.senderUserId,
                    row.receiverUserId
                ].filter(Boolean))
            )
        ];

        // Lock all affected wallet rows in a consistent order
        const [wallets] = await connection.query(
            `SELECT id, user_id, balance, status
             FROM wallets
             WHERE user_id IN (?)
             ORDER BY id ASC
             FOR UPDATE`,
            [userIds]
        );

        const walletByUser = new Map(
            wallets.map(wallet => [String(wallet.user_id), wallet])
        );

        const workingBalances = new Map();

        wallets.forEach(wallet => {
            const balance = moneyToCents(wallet.balance);

            workingBalances.set(String(wallet.id), balance);
        });

        const transactionValues = [];
        const ledgerValues = [];
        const references = [];

        let imported = 0;

        // Apply each valid transaction to in-memory batch balances
        for (const row of newRows) {
            try {
                const sender = row.senderUserId
                    ? walletByUser.get(row.senderUserId)
                    : null;

                const receiver = row.receiverUserId
                    ? walletByUser.get(row.receiverUserId)
                    : null;

                if (
                    (row.senderUserId && !sender) ||
                    (row.receiverUserId && !receiver)
                ) {
                    throw new Error("Sender or receiver wallet not found");
                }

                if (
                    (sender && sender.status !== "ACTIVE") ||
                    (receiver && receiver.status !== "ACTIVE")
                ) {
                    throw new Error("Wallet is not active");
                }

                const reference = uuidv4();

                // Debit sender
                if (sender) {
                    const senderId = String(sender.id);
                    const senderBalance = workingBalances.get(senderId);

                    if (senderBalance < row.amountCents) {
                        throw new Error("Insufficient wallet balance");
                    }

                    const newBalance = senderBalance - row.amountCents;

                    workingBalances.set(senderId, newBalance);

                    ledgerValues.push({
                        reference,
                        walletId: sender.id,
                        entryType: "DEBIT",
                        amount: centsToDecimal(row.amountCents),
                        balanceAfter: centsToDecimal(newBalance)
                    });
                }

                // Credit receiver
                if (receiver) {
                    const receiverId = String(receiver.id);
                    const receiverBalance = workingBalances.get(receiverId);

                    const newBalance = receiverBalance + row.amountCents;

                    workingBalances.set(receiverId, newBalance);

                    ledgerValues.push({
                        reference,
                        walletId: receiver.id,
                        entryType: "CREDIT",
                        amount: centsToDecimal(row.amountCents),
                        balanceAfter: centsToDecimal(newBalance)
                    });
                }

                transactionValues.push([
                    reference,
                    row.key,
                    sender ? sender.id : null,
                    receiver ? receiver.id : null,
                    row.type,
                    centsToDecimal(row.amountCents),
                    "SUCCESS",
                    row.description
                ]);

                references.push(reference);
                imported++;

            } catch (error) {
                errors.push({
                    row: row.rowNumber,
                    message: error.message
                });
            }
        }

        if (transactionValues.length === 0) {
            await connection.rollback();

            return {
                imported: 0,
                failed: errors.length,
                errors
            };
        }

        // Bulk insert transaction records
        await connection.query(
            `INSERT INTO transactions
             (reference, idempotency_key, sender_wallet_id,
              receiver_wallet_id, type, amount, status, description)
             VALUES ?`,
            [transactionValues]
        );

        // Retrieve transaction IDs using their unique references
        const [insertedTransactions] = await connection.query(
            `SELECT id, reference
             FROM transactions
             WHERE reference IN (?)`,
            [references]
        );

        const transactionIdByReference = new Map(
            insertedTransactions.map(item => [
                item.reference,
                item.id
            ])
        );

        // Bulk insert ledger records
        const ledgerInsertValues = ledgerValues.map(entry => [
            transactionIdByReference.get(entry.reference),
            entry.walletId,
            entry.entryType,
            entry.amount,
            entry.balanceAfter
        ]);

        await connection.query(
            `INSERT INTO ledger
             (transaction_id, wallet_id, entry_type, amount, balance_after)
             VALUES ?`,
            [ledgerInsertValues]
        );

        // Save final wallet balances
        for (const [walletId, balance] of workingBalances.entries()) {
            const wallet = wallets.find(
                item => String(item.id) === walletId
            );

            if (wallet) {
                await connection.query(
                    `UPDATE wallets SET balance = ? WHERE id = ?`,
                    [centsToDecimal(balance), wallet.id]
                );
            }
        }

        await connection.commit();

        return {
            imported,
            failed: errors.length,
            errors
        };

    } catch (error) {
        await connection.rollback();
        throw error;

    } finally {
        connection.release();
    }
};


// EXPORT SERVICE FUNCTIONS
module.exports = {
    transferMoney,
    getTransactionHistory,
    importTransactionBatch
};
