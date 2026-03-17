require('dotenv').config();
const UpstoxClient = require('upstox-js-sdk');
const WebSocket = require('ws');
const logger = require('./logger');

// Initialize Upstox SDK
const defaultClient = UpstoxClient.ApiClient.instance;
const OAUTH2 = defaultClient.authentications['OAUTH2'];

/**
 * Round price to nearest 0.05 tick
 * @param {number} price 
 * @returns {number}
 */
const roundToTick = (price) => {
    return Math.round(price * 20) / 20;
};

// Duplicate Guard: Store processed order IDs
const processedOrders = new Set();
const CLEANUP_INTERVAL = 10 * 60 * 1000; // 10 minutes

// Cleanup duplicate guard periodically
setInterval(() => {
    logger.info('Cleaning up processed orders cache...');
    processedOrders.clear();
}, CLEANUP_INTERVAL);

/**
 * Place a SELL LIMIT order for Nifty exit
 * @param {Object} originalOrder 
 */
async function placeExitOrder(originalOrder) {
    const apiInstance = new UpstoxClient.OrderApi();
    const body = new UpstoxClient.PlaceOrderRequest();
    
    const exitPrice = roundToTick(originalOrder.average_price + 3.0);
    
    body.quantity = originalOrder.quantity;
    body.product = originalOrder.product;
    body.validity = 'DAY';
    body.price = exitPrice;
    body.tag = 'NiftyExitBot';
    body.instrument_token = originalOrder.instrument_token;
    body.order_type = 'LIMIT';
    body.transaction_type = 'SELL';
    body.disclosed_quantity = 0;
    body.trigger_price = 0;
    body.is_amo = false;

    try {
        // Wrap in Promise to avoid superagent .end() vs .then() conflict
        const response = await new Promise((resolve, reject) => {
            apiInstance.placeOrder(body, '3.0', (error, data, response) => {
                if (error) reject(error);
                else resolve(data);
            });
        });
        logger.info(`Placed EXIT order for ID: ${originalOrder.order_id}. New Order ID: ${response.data.order_id}. Target: ${exitPrice}`);
    } catch (error) {
        logger.error(`Failed to place exit order for ${originalOrder.order_id}: ${error.message}`);
    }
}

/**
 * Initialize Portfolio Stream
 */
async function initPortfolioStream() {
    if (!process.env.ACCESS_TOKEN) {
        logger.error('ACCESS_TOKEN is missing. Please run auth_server.js first.');
        process.exit(1);
    }

    OAUTH2.accessToken = process.env.ACCESS_TOKEN;
    const websocketApi = new UpstoxClient.WebsocketApi();

    try {
        // Wrap in Promise to avoid superagent .end() vs .then() conflict
        const authResponse = await new Promise((resolve, reject) => {
            websocketApi.getPortfolioStreamFeedAuthorize('3.0', (error, data, response) => {
                if (error) reject(error);
                else resolve(data);
            });
        });
        
        // Note: Field name is authorizedRedirectUri in response data
        const wsUrl = authResponse?.data?.authorizedRedirectUri;
        
        if (!wsUrl) {
            throw new Error(`Auth response missing URL: ${JSON.stringify(authResponse)}`);
        }

        const ws = new WebSocket(wsUrl);

        ws.on('open', () => {
            logger.info('Connected to Portfolio Stream WebSocket');
        });

        ws.on('message', (data) => {
            const message = JSON.parse(data.toString());
            handlePortfolioMessage(message);
        });

        ws.on('error', (error) => {
            logger.error(`WebSocket Error: ${error.message}`);
        });

        ws.on('close', () => {
            logger.warn('WebSocket Connection Closed. Attempting to reconnect in 5 seconds...');
            setTimeout(initPortfolioStream, 5000);
        });

    } catch (error) {
        logger.error(`Failed to authorize Portfolio stream: ${error.message}`);
        setTimeout(initPortfolioStream, 10000);
    }
}

/**
 * Handle incoming portfolio messages
 * @param {Object} message 
 */
function handlePortfolioMessage(message) {
    // We only care about 'order' updates
    if (message.update_type !== 'order') return;

    const order = message.data;

    // Filter for Filled BUY orders in NIFTY
    // Note: instrument_token for NIFTY varies, we'll check common patterns or segments
    const isNifty = order.trading_symbol.includes('NIFTY');
    const isFilled = order.status === 'filled';
    const isBuy = order.transaction_type === 'BUY';

    if (isNifty && isFilled && isBuy) {
        if (processedOrders.has(order.order_id)) {
            logger.debug(`Skipping duplicate order: ${order.order_id}`);
            return;
        }

        processedOrders.add(order.order_id);
        logger.info(`Detected new manual entry: ${order.trading_symbol} @ ${order.average_price}. Qty: ${order.quantity}`);
        placeExitOrder(order);
    }
}

logger.info('Starting Nifty Exit Bot...');
initPortfolioStream();
