# Nifty Exit Bot - Getting Started

## 🚀 Quick Launch

1.  **Start the Dashboard Server**:
    ```bash
    node server.js
    ```
2.  **Access the UI**:
    Open [http://localhost:5000/dashboard](http://localhost:5000/dashboard) in your browser.

## 🖥️ Using the Dashboard

- **Daily Login**: Click the **"Login to Upstox"** button on the dashboard to refresh your access token.
- **Bot Controls**: Use the **"Start Bot"**, **"Stop Bot"**, and **"Restart"** buttons to manage the background process via PM2.
- **Real-time Monitoring**: The log viewer on the left shows live updates directly from the bot.

## 📊 CLI Monitoring (Optional)
You can still use PM2 commands in the terminal:
- `npx pm2 status`
- `npx pm2 logs NiftyExitBot`
- `npx pm2 monit`

## 🛠 Features Implemented
- **Glassmorphism UI**: High-end modern design.
- **WebSocket Logs**: Streams `bot.log` directly to the browser.
- **One-Click Controls**: Integrated PM2 process management.
- **Auto-Reconnect**: The bot logic remains robust and handles disconnects.
