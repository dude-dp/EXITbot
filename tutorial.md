## Run the auth server:
    
    node auth_server.js

1. Open your browser and go to http://localhost:5000.
2. Click the login link, authenticate with your Upstox credentials.
3. Once you see the "Success!" message, the ACCESS_TOKEN is automatically saved to your .env file.
4. You can stop the auth server (Ctrl+C).

## Run the Bot
You can run the bot directly for testing or use PM2 for production.

#### Testing:

    node bot.js

#### Production (PM2):

    npx pm2 start ecosystem.config.js

## 📊 Monitoring & Controls

## Check if the bot is running:

    npx pm2 status

## View real-time logs (very useful for debugging):

    npx pm2 logs NiftyExitBot

## Dashboard view:
    
    npx pm2 monit

## Stop the bot:
    
    npx pm2 stop NiftyExitBot

## Restart the bot:
    
    npx pm2 restart NiftyExitBot

## ----------------------------------------------------------------------------

🛠 Features Implemented
Portfolio Stream Listener: Listens for 'filled' BUY orders on NIFTY instruments using Upstox WebSocket API.
Tick-Precise Math: Uses 
roundToTick
 (0.05 increments) to calculate the exit price ($AvgPrice + 3.0$).
Duplicate Guard: Prevents multiple exit orders for the same entry using an in-memory Set.
Auto-Reconnect: Robust WebSocket handling that reconnects if the connection drops.
Logging: Comprehensive audit trail in bot.log and console.
📁 Project Structure
bot.js
: Main logic for WebSocket and order placement.
auth_server.js
: OAuth2 flow handler (Express).
logger.js
: Centralized logging utility.
.env
: Configuration and tokens.
ecosystem.config.js
: PM2 configuration.