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

const processedOrders = new Map(); // order_id -> timestamp

// Configuration from .env
const EXIT_OFFSET = parseFloat(process.env.EXIT_OFFSET || '3.0');
const SYMBOL_FILTER = process.env.SYMBOL_FILTER || 'NIFTY';
const ORDER_TAG = process.env.ORDER_TAG || 'NiftyExitBot';
const ORDER_VALIDITY = process.env.ORDER_VALIDITY || 'DAY';
const CLEANUP_INTERVAL = parseInt(process.env.CLEANUP_INTERVAL || '10') * 60 * 1000;

// Cleanup duplicate guard: evict entries older than CLEANUP_INTERVAL
setInterval(() => {
    const now = Date.now();
    let count = 0;
    for (const [id, ts] of processedOrders.entries()) {
        if (now - ts > CLEANUP_INTERVAL) {
            processedOrders.delete(id);
            count++;
        }
    }
    if (count > 0) logger.debug(`Evicted ${count} old entries from processed orders cache.`);
}, 60 * 1000); // Check every minute

/**
 * Place a SELL LIMIT order for Nifty exit
 * @param {Object} originalOrder 
 */
async function placeExitOrder(originalOrder) {
    const apiInstance = new UpstoxClient.OrderApi();
    const body = new UpstoxClient.PlaceOrderRequest();

    const exitPrice = roundToTick(originalOrder.average_price + EXIT_OFFSET);

    body.quantity = originalOrder.quantity;
    body.product = originalOrder.product;
    body.validity = ORDER_VALIDITY;
    body.price = exitPrice;
    body.tag = ORDER_TAG;
    body.instrument_token = originalOrder.instrument_token;
    body.order_type = 'LIMIT';
    body.transaction_type = 'SELL';
    body.disclosed_quantity = Number(0);
    body.trigger_price = Number(0);
    body.is_amo = process.env.IS_AMO === 'true';

    try {
        // Wrap in Promise to avoid superagent .end() vs .then() conflict
        const response = await new Promise((resolve, reject) => {
            apiInstance.placeOrder(body, '3.0', (error, data, response) => {
                if (error) reject(error);
                else resolve(data);
            });
        });
        logger.info(`Placed EXIT order for ID: ${originalOrder.order_id}. New Order ID: ${response.data.order_id}. Target: ${exitPrice}`);

        // Log-based Event Bus for dashboard
        logger.info(`EVENT_ORDER:${JSON.stringify({
            ts: new Date().toISOString().slice(0, 19).replace('T', ' '),
            symbol: originalOrder.trading_symbol,
            type: 'SELL', side: 'exit',
            qty: originalOrder.quantity,
            price: exitPrice,
            entryPrice: originalOrder.average_price,
            orderId: response.data.order_id,
            status: 'PENDING'
        })}`);
    } catch (error) {
        logger.error(`Failed to place exit order for ${originalOrder.order_id}: ${error.message}`);
    }
}

/**
 * Initialize Portfolio Stream
 */
async function initPortfolioStream() {
    require('dotenv').config({ override: true });

    if (!process.env.ACCESS_TOKEN) {
        logger.error('ACCESS_TOKEN is missing. Please run auth_server.js first.');
        setTimeout(initPortfolioStream, 10000);
        return;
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
            try {
                const message = JSON.parse(data.toString());
                handlePortfolioMessage(message);
            } catch (error) {
                logger.error(`Error parsing or handling WebSocket message: ${error.message}`);
                logger.debug(`Raw message data: ${data.toString()}`);
            }
        });

        ws.on('error', (error) => {
            logger.error(`WebSocket Error: ${error.message}`);
        });

        ws.on('close', () => {
            logger.warn('WebSocket Connection Closed. Attempting to reconnect in 5 seconds...');
            setTimeout(initPortfolioStream, 5000);
        });

    } catch (error) {
        const detail = error.response?.text || error.message;
        logger.error(`Failed to authorize Portfolio stream: ${detail}`);
        if (detail.includes('401') || detail.toLowerCase().includes('unauthorized')) {
            logger.error('CRITICAL: Your ACCESS_TOKEN is invalid or expired. Please Login via Dashboard again.');
        }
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
    const isNifty = order.trading_symbol.includes(SYMBOL_FILTER);
    const isFilled = order.status === 'filled';
    const isBuy = order.transaction_type === 'BUY';

    if (isNifty && isFilled && isBuy) {
        if (processedOrders.has(order.order_id)) {
            logger.debug(`Skipping duplicate order: ${order.order_id}`);
            return;
        }

        processedOrders.set(order.order_id, Date.now());
        logger.info(`Detected new manual entry: ${order.trading_symbol} @ ${order.average_price}. Qty: ${order.quantity}`);
        placeExitOrder(order);
    }
}

logger.info('Starting Nifty Exit Bot...');
initPortfolioStream();
