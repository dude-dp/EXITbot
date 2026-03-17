require('dotenv').config();
const express = require('express');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { Server } = require('socket.io');
const pm2 = require('pm2');
const TailFile = require('tail-file');
const logger = require('./logger');
const Database = require('better-sqlite3');

const db = new Database('orders.db');

// Persistent PM2 Connection
pm2.connect(err => {
    if (err) logger.error('PM2 connect error: ' + err.message);
    else logger.info('Connected to PM2');
});

// Initialize schema
db.prepare(`
    CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT,
        symbol TEXT,
        type TEXT,
        side TEXT,
        qty INTEGER,
        price REAL,
        entryPrice REAL,
        orderId TEXT UNIQUE,
        status TEXT
    )
`).run();

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 5000;
const STATE = "nifty_bot_state_987654";
const BOT_APP_NAME = 'NiftyExitBot';
const LOG_FILE = path.join(__dirname, 'bot.log');

app.use(express.json());
app.use(express.static('public'));

// Ensure log file exists for tailing
if (!fs.existsSync(LOG_FILE)) {
    fs.writeFileSync(LOG_FILE, '');
}

/**
 * Robustly update .env file with new key-value pairs (UPSERT)
 * @param {Object} updates 
 */
function updateEnv(updates) {
    const envPath = path.join(__dirname, '.env');
    let lines = [];
    if (fs.existsSync(envPath)) {
        lines = fs.readFileSync(envPath, 'utf8').split('\n');
    }

    const newLines = [...lines];
    for (const [key, value] of Object.entries(updates)) {
        const index = newLines.findIndex(line => line.startsWith(`${key}=`));
        if (index !== -1) {
            newLines[index] = `${key}=${value}`;
        } else {
            newLines.push(`${key}=${value}`);
        }
    }

    fs.writeFileSync(envPath, newLines.join('\n').trim() + '\n');
    // Reload env
    require('dotenv').config({ override: true });
}

// --- Routes ---

app.get('/dashboard', (req, res) => {
    res.sendFile(path.join(__dirname, 'public/index.html'));
});

app.get('/auth/upstox', (req, res) => {
    const apiKey = process.env.API_KEY;
    const redirectUri = process.env.REDIRECT_URI;
    logger.info(`Auth redirect requested. API_KEY: ${apiKey ? 'Set' : 'MISSING'}, REDIRECT_URI: ${redirectUri}`);
    
    if (!apiKey || !redirectUri) {
        return res.status(500).send('API_KEY or REDIRECT_URI missing in .env');
    }

    const url = `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${apiKey}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${STATE}`;
    res.redirect(url);
});
app.get('/token-info', (req, res) => {
    const token = process.env.ACCESS_TOKEN || null;
    try {
        const envPath = path.join(__dirname, '.env');
        if (!fs.existsSync(envPath)) return res.json({ token: null, age: 0, setAt: '—', isStale: true });
        
        const stat = fs.statSync(envPath);
        const mtime = stat.mtime;
        
        // IST helper for comparison
        const getISTDateStr = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
        
        const mtimeDate = getISTDateStr(mtime);
        const nowDate = getISTDateStr(new Date());
        const isStale = mtimeDate !== nowDate;
        const ageMin = Math.floor((Date.now() - stat.mtimeMs) / 60000);

        res.json({
            token,
            age: ageMin,
            setAt: mtime.toISOString().slice(11, 16) + ' IST',
            setAtDate: mtimeDate,
            isStale
        });
    } catch (e) {
        logger.error(`Error getting token info: ${e.message}`);
        res.json({ token, age: 0, setAt: '—', isStale: true });
    }
});

app.get('/orders', (req, res) => {
    const date = req.query.date || new Date().toISOString().split('T')[0];
    try {
        const orders = db.prepare('SELECT * FROM orders WHERE ts LIKE ? ORDER BY ts DESC')
            .all(`${date}%`);
        res.json(orders);
    } catch (e) {
        logger.error(`Error fetching orders: ${e.message}`);
        res.status(500).json({ status: 'error', error: e.message });
    }
});

app.get('/market-status', (req, res) => {
    try {
        const now = new Date();
        const istStr = now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' });
        const ist = new Date(istStr);
        
        const h = ist.getHours();
        const m = ist.getMinutes();
        const currentTimeInMins = h * 60 + m;
        
        const openTime = 9 * 60 + 15;  // 09:15
        const closeTime = 15 * 60 + 30; // 15:30
        
        let status = 'CLOSED';
        let countdown = '';
        
        if (currentTimeInMins < openTime) {
            const diff = openTime - currentTimeInMins;
            countdown = `Opens in ${Math.floor(diff / 60)}h ${diff % 60}m`;
        } else if (currentTimeInMins < closeTime) {
            status = 'OPEN';
            const diff = closeTime - currentTimeInMins;
            countdown = `Closes in ${Math.floor(diff / 60)}h ${diff % 60}m`;
        } else {
            countdown = 'Market Closed';
        }
        
        res.json({ status, countdown });
    } catch (e) {
        res.status(500).json({ status: 'ERROR', countdown: '—' });
    }
});

app.get('/order-status/:id', (req, res) => {
    const orderId = req.params.id;
    const token = process.env.ACCESS_TOKEN;
    if (!token) return res.status(401).json({ error: 'Unauthorized' });

    axios.get(`https://api.upstox.com/v2/order/details?order_id=${orderId}`, {
        headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${token}` }
    })
    .then(response => {
        const data = response.data.data;
        const details = Array.isArray(data) ? data[0] : data;
        
        if (details && details.status === 'completed') {
            try {
                const stmt = db.prepare('UPDATE orders SET price = ?, status = ? WHERE orderId = ?');
                stmt.run(details.average_price, 'COMPLETED', orderId);
            } catch (e) {
                logger.error(`Failed to update order in DB: ${e.message}`);
            }
        }
        res.json(details);
    })
    .catch(error => {
        logger.error(`Upstox order detail error: ${error.message}`);
        res.status(error.response?.status || 500).json({ error: error.message });
    });
});

app.post('/config', (req, res) => {
    const allowed = ['EXIT_OFFSET', 'SYMBOL_FILTER', 'ORDER_TAG', 'ORDER_VALIDITY', 'CLEANUP_INTERVAL', 'IS_AMO'];
    try {
        const filteredUpdates = {};
        for (const [k, v] of Object.entries(req.body)) {
            if (allowed.includes(k)) filteredUpdates[k] = v;
        }
        
        updateEnv(filteredUpdates);
        logger.info(`Config updated: ${Object.keys(filteredUpdates).join(', ')}`);
        res.json({ success: true });
    } catch (error) {
        logger.error(`Error saving config: ${error.message}`);
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/callback', async (req, res) => {
    const { code, state } = req.query;
    if (state !== STATE) return res.status(400).send('Invalid state.');
    if (!code) return res.status(400).send('No code received.');

    try {
        const response = await axios.post('https://api.upstox.com/v2/login/authorization/token',
            new URLSearchParams({
                code: code,
                client_id: process.env.API_KEY,
                client_secret: process.env.API_SECRET,
                redirect_uri: process.env.REDIRECT_URI,
                grant_type: 'authorization_code',
            }).toString(),
            { headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' } }
        );

        const { access_token } = response.data;
        if (access_token) {
            updateEnv({ ACCESS_TOKEN: access_token });
            logger.info('Access token obtained and saved to .env');
            res.redirect('/dashboard');
        } else {
            res.status(500).send('Failed to get access token.');
        }
    } catch (error) {
        const errorDetail = error.response ? JSON.stringify(error.response.data) : error.message;
        logger.error(`Error during token exchange: ${errorDetail}`);
        res.status(500).send(`Auth Error: ${errorDetail}. Check your API credentials and REDIRECT_URI matching.`);
    }
});

// --- API for Control ---

app.get('/status', (req, res) => {
    pm2.describe(BOT_APP_NAME, (err, list) => {
        if (err) return res.status(500).json({ status: 'error', error: err.message });
        const bot = list.find(app => app.name === BOT_APP_NAME);
        res.json({ status: bot ? bot.pm2_env.status : 'stopped' });
    });
});

app.post('/control', (req, res) => {
    const { action } = req.body;
    logger.info(`Dashboard request: ${action} ${BOT_APP_NAME}`);

    pm2.describe(BOT_APP_NAME, (err, list) => {
        if (err) {
            logger.error(`PM2 describe error: ${err.message}`);
            return res.status(500).json({ success: false, error: err.message });
        }

        const bot = list.find(app => app.name === BOT_APP_NAME);

        const handleResult = (err, proc) => {
            if (err) {
                logger.error(`PM2 ${action} error: ${JSON.stringify(err)}`);
                return res.status(500).json({ success: false, error: err.msg || err.message || JSON.stringify(err) });
            }
            logger.info(`PM2 ${action} success for ${BOT_APP_NAME}`);
            io.emit('status', action === 'stop' ? 'stopped' : 'online');
            res.json({ success: true });
        };

        if (action === 'start') {
            if (bot) {
                pm2.restart(bot.pm_id, handleResult);
            } else {
                pm2.start(path.join(__dirname, 'ecosystem.config.js'), handleResult);
            }
        } else if (bot) {
            // Use ID for more reliable control
            const target = bot.pm_id;
            if (action === 'stop') pm2.stop(target, handleResult);
            else if (action === 'restart') pm2.restart(target, handleResult);
        } else {
            res.status(404).json({ success: false, error: 'Bot process not found' });
        }
    });
});

// --- WebSocket & Log Tailing ---

const tail = new TailFile(LOG_FILE);
tail.on('line', (line) => {
    io.emit('log', line);

    // Log-based Event Bus: Parse structured events from bot.js
    if (line.includes('EVENT_ORDER:')) {
        try {
            const jsonStr = line.split('EVENT_ORDER:')[1];
            const orderData = JSON.parse(jsonStr);
            
            // Persist to SQLite
            saveOrderToDb(orderData);
            
            io.emit('order', orderData);
        } catch (e) {
            logger.error(`Error parsing EVENT_ORDER: ${e.message}`);
        }
    }
});

function saveOrderToDb(order) {
    try {
        const stmt = db.prepare(`
            INSERT OR REPLACE INTO orders (ts, symbol, type, side, qty, price, entryPrice, orderId, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(
            order.ts,
            order.symbol,
            order.type,
            order.side,
            order.qty,
            order.price,
            order.entryPrice || 0,
            order.orderId,
            order.status
        );
    } catch (e) {
        logger.error(`Database save error: ${e.message}`);
    }
}
tail.on('error', (err) => {
    logger.error(`Tail error: ${err.message}`);
});
tail.start();

io.on('connection', (socket) => {
    logger.info('Dashboard client connected');

    // Send last 50 lines on connection
    const lines = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(l => l).slice(-50);
    lines.forEach(line => socket.emit('log', line));

    // Send last 100 orders from SQLite history
    try {
        const history = db.prepare('SELECT * FROM orders ORDER BY ts DESC LIMIT 100').all();
        history.reverse().forEach(order => socket.emit('order', order));
    } catch (e) {
        logger.error(`Error loading order history: ${e.message}`);
    }
});

// Global status heartbeat (prevent PM2 RPC saturation)
setInterval(() => {
    pm2.describe(BOT_APP_NAME, (err, list) => {
        if (err) return;
        const bot = list.find(app => app.name === BOT_APP_NAME);
        const status = bot ? bot.pm2_env.status : 'stopped';
        io.emit('status', status);
    });
}, 5000);

server.listen(PORT, () => {
    logger.info(`Dashboard server running at http://localhost:${PORT}/dashboard`);
});
