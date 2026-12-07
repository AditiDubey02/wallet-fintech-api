
require('dotenv').config();

const db = require('./config/db');
const redis = require('./config/redis');

const PORT = process.env.PORT || 5000;

async function startServer() {
    try {
        // Connect to MySQL
        await db.query('SELECT 1');
        console.log('MySQL connected successfully');

        // Connect to Redis
        await redis.connect();
        console.log('Redis connected successfully');

        // Import Express app only after connections are ready
        const app = require('./app');

        // Start Express server
        app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
        });

    } catch (error) {
        console.error('Server startup failed:', error);

        if (redis.isOpen) {
            await redis.quit();
        }

        process.exit(1);
    }
}

startServer();
