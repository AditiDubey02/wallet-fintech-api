
const transactionService = require('../services/transactionService');

// TRANSFER MONEY
const transferMoney = async (req, res, next) => {
    try {
        const senderUserId = req.user.id;
        const { receiverUserId, amount } = req.body || {};
        const idempotencyKey = req.headers['idempotency-key'];

        if (
            !receiverUserId ||
            !amount ||
            !idempotencyKey
        ) {
            return res.status(400).json({
                success: false,
                message: 'receiverUserId, amount and Idempotency-Key are required'
            });
        }

        const result = await transactionService.transferMoney(
            senderUserId,
            receiverUserId,
            String(amount),
            idempotencyKey
        );

        return res.status(200).json({
            success: true,
            ...result
        });

    } catch (error) {
        next(error);
    }
};


// GET TRANSACTION HISTORY
const getTransactionHistory = async (req, res, next) => {
    try {
        const userId = req.user.id;

        const result = await transactionService.getTransactionHistory(
            userId,
            req.query
        );

        return res.status(200).json({
            success: true,
            transactions: result.transactions,
            pagination: result.pagination
        });

    } catch (error) {
        next(error);
    }
};


// EXPORT CONTROLLER FUNCTIONS
module.exports = {
    transferMoney,
    getTransactionHistory
};
