
const express = require('express');
const router = express.Router();

const authController = require('../controllers/authController');
const { authenticateUser } = require('../middleware/auth');

const { loginLimiter } = require('../middleware/rateLimiter');

// Registration
router.post('/register', authController.register);

// Login with rate limiting
router.post('/login', loginLimiter, authController.login);

// Protected test route
router.get('/me', authenticateUser, (req, res) => {
    res.status(200).json({
        success: true,
        message: 'Authenticated successfully',
        user: req.user
    });
});

module.exports = router;
