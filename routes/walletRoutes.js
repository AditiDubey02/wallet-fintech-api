
const express = require('express');
const router = express.Router();

const { transactionLimiter } = require("../middleware/rateLimiter");
const walletController = require('../controllers/walletController');
const transactionController = require('../controllers/transactionController');

const { authenticateUser } = require('../middleware/auth');

// Protect all wallet routes
router.use(authenticateUser);

// View wallet
router.get('/', walletController.getWallet);

// Deposit money
router.post('/deposit', walletController.deposit);

// Withdraw money
router.post('/withdraw', walletController.withdraw);

// Transfer money to another user's wallet
router.post('/transfer', transactionController.transferMoney);

// View transaction history
router.get('/transactions', transactionController.getTransactionHistory);

module.exports = router;
