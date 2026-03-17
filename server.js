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

// --- Routes ---

app.get('/dashboard', (req, res) => {
    res.sendFile(path.join(__dirname, 'public/index.html'));
});

app.get('/', (req, res) => {
    const url = `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${process.env.API_KEY}&redirect_uri=${process.env.REDIRECT_URI}&state=${STATE}`;
    res.send(`<h1>Nifty Exit Bot Auth</h1><p>Click <a href="${url}">here</a> to login with Upstox.</p>`);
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
            let envContent = fs.readFileSync(path.join(__dirname, '.env'), 'utf8');
            envContent = envContent.replace(/ACCESS_TOKEN=.*/, `ACCESS_TOKEN=${access_token}`);
            fs.writeFileSync(path.join(__dirname, '.env'), envContent);
            logger.info('Access token obtained and saved to .env');
            res.redirect('/dashboard');
        } else {
            res.status(500).send('Failed to get access token.');
        }
    } catch (error) {
        logger.error(`Error during token exchange: ${error.message}`);
        res.status(500).send(`Error: ${error.message}`);
    }
});

// --- API for Control ---

app.get('/status', (req, res) => {
    pm2.connect((err) => {
        if (err) return res.status(500).json({ status: 'error', error: err.message });
        pm2.describe(BOT_APP_NAME, (err, list) => {
            pm2.disconnect();
            if (err) return res.status(500).json({ status: 'error', error: err.message });
            const bot = list.find(app => app.name === BOT_APP_NAME);
            res.json({ status: bot ? bot.pm2_env.status : 'stopped' });
        });
    });
});

app.post('/control', (req, res) => {
    const { action } = req.body;
    logger.info(`Dashboard request: ${action} ${BOT_APP_NAME}`);

    pm2.connect((err) => {
        if (err) {
            logger.error(`PM2 connect error: ${err.message}`);
            return res.status(500).json({ success: false, error: err.message });
        }
        
        pm2.describe(BOT_APP_NAME, (err, list) => {
            if (err) {
                logger.error(`PM2 describe error: ${err.message}`);
                pm2.disconnect();
                return res.status(500).json({ success: false, error: err.message });
            }

            const bot = list.find(app => app.name === BOT_APP_NAME);
            
            const handleResult = (err, proc) => {
                pm2.disconnect();
                if (err) {
                    logger.error(`PM2 ${action} error: ${JSON.stringify(err)}`);
                    return res.status(500).json({ success: false, error: err.msg || err.message || JSON.stringify(err) });
                }
                logger.info(`PM2 ${action} success for ${BOT_APP_NAME}`);
                io.emit('status', action === 'stop' ? 'stopped' : 'online');
                res.json({ success: true });
            };

            if (action === 'start') {
                pm2.start(path.join(__dirname, 'ecosystem.config.js'), handleResult);
            } else if (bot) {
                // Use ID for more reliable control
                const target = bot.pm_id;
                if (action === 'stop') pm2.stop(target, handleResult);
                else if (action === 'restart') pm2.restart(target, handleResult);
            } else {
                pm2.disconnect();
                res.status(404).json({ success: false, error: 'Bot process not found' });
            }
        });
    });
});

// --- WebSocket & Log Tailing ---

const tail = new TailFile(LOG_FILE);
tail.on('line', (line) => {
    io.emit('log', line);
});
tail.on('error', (err) => {
    logger.error(`Tail error: ${err.message}`);
});
tail.start();

io.on('connection', (socket) => {
    logger.info('Dashboard client connected');
    
    // Send last 50 lines on connection
    const lines = fs.readFileSync(LOG_FILE, 'utf8').split('\n').filter(l => l).slice(-50);
    lines.forEach(line => socket.emit('log', line));

    // Periodic status heartbeat
    const statusInterval = setInterval(() => {
        pm2.connect((err) => {
            if (err) return;
            pm2.describe(BOT_APP_NAME, (err, list) => {
                pm2.disconnect();
                if (err) return;
                const bot = list.find(app => app.name === BOT_APP_NAME);
                socket.emit('status', bot ? bot.pm2_env.status : 'stopped');
            });
        });
    }, 5000);

    socket.on('disconnect', () => {
        clearInterval(statusInterval);
    });
});

server.listen(PORT, () => {
    logger.info(`Dashboard server running at http://localhost:${PORT}/dashboard`);
});
