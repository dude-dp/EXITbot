const pm2 = require('pm2');
const path = require('path');

const BOT_APP_NAME = 'NiftyExitBot';

pm2.connect((err) => {
    if (err) {
        console.error('Connection error:', err);
        process.exit(1);
    }

    console.log('Connected to PM2');

    pm2.describe(BOT_APP_NAME, (err, list) => {
        if (err) {
            console.error('Describe error:', err);
            pm2.disconnect();
            return;
        }

        console.log('List count:', list.length);
        const bot = list.find(app => app.name === BOT_APP_NAME);
        if (bot) {
            console.log('Bot status:', bot.pm2_env.status);
            console.log('Attempting to stop...');
            pm2.stop(BOT_APP_NAME, (err) => {
                if (err) console.error('Stop error:', err);
                else console.log('Stop success');
                pm2.disconnect();
            });
        } else {
            console.log('Bot not found in list');
            pm2.disconnect();
        }
    });
});
