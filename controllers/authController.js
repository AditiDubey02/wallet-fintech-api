
const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// USER REGISTRATION
exports.register = async (req, res) => {
    const { name, email, password } = req.body || {};

    // Validate input
    if (
        typeof name !== 'string' || !name.trim() ||
        typeof email !== 'string' || !email.trim() ||
        typeof password !== 'string' || password.length < 8
    ) {
        return res.status(400).json({
            success: false,
            message: 'Name, valid email and password of at least 8 characters are required'
        });
    }

    try {
        const [existingUser] = await db.execute(
            'SELECT id FROM users WHERE email = ?',
            [email.trim()]
        );

        if (existingUser.length > 0) {
            return res.status(409).json({
                success: false,
                message: 'Email already registered'
            });
        }

        const hashedPassword = await bcrypt.hash(
            password,
            Number(process.env.BCRYPT_ROUNDS || 12)
        );

        const connection = await db.getConnection();

        try {
            await connection.beginTransaction();

            const [user] = await connection.execute(
                `INSERT INTO users (name, email, password)
                 VALUES (?, ?, ?)`,
                [name.trim(), email.trim().toLowerCase(), hashedPassword]
            );

            await connection.execute(
                `INSERT INTO wallets (user_id, balance)
                 VALUES (?, 0.00)`,
                [user.insertId]
            );

            await connection.commit();

            return res.status(201).json({
                success: true,
                message: 'User registered successfully',
                userId: user.insertId
            });

        } catch (error) {
            await connection.rollback();

            if (error.code === 'ER_DUP_ENTRY') {
                return res.status(409).json({
                    success: false,
                    message: 'Email already registered'
                });
            }

            throw error;

        } finally {
            connection.release();
        }

    } catch (error) {
        console.error('Registration error:', error);

        return res.status(500).json({
            success: false,
            message: 'Registration failed'
        });
    }
};


// USER LOGIN
exports.login = async (req, res) => {
    const { email, password } = req.body || {};

    if (
        typeof email !== 'string' || !email.trim() ||
        typeof password !== 'string' || !password
    ) {
        return res.status(400).json({
            success: false,
            message: 'Email and password are required'
        });
    }

    try {
        const [users] = await db.execute(
            `SELECT * FROM users
             WHERE email = ? AND deleted_at IS NULL`,
            [email.trim().toLowerCase()]
        );

        if (users.length === 0) {
            return res.status(401).json({
                success: false,
                message: 'Invalid email or password'
            });
        }

        const user = users[0];

        const isPasswordValid = await bcrypt.compare(
            password,
            user.password
        );

        if (!isPasswordValid) {
            return res.status(401).json({
                success: false,
                message: 'Invalid email or password'
            });
        }

        if (!process.env.JWT_SECRET) {
            throw new Error('JWT_SECRET is not configured');
        }

        const token = jwt.sign(
            {
                id: user.id,
                email: user.email,
                role: user.role
            },
            process.env.JWT_SECRET,
            {
                expiresIn: process.env.JWT_EXPIRES_IN || '1h'
            }
        );

        return res.status(200).json({
            success: true,
            message: 'Login successful',
            token,
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role
            }
        });

    } catch (error) {
        console.error('Login error:', error);

        return res.status(500).json({
            success: false,
            message: 'Login failed'
        });
    }
};
