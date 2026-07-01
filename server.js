const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const axios = require('axios');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
// Change to:
const { db, seedUserPortfolio } = require('./database');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = 3000;
const JWT_SECRET = 'super_secret_crypto_key_123';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- AUTHENTICATION & TRANSACTION ROUTING ---
app.post('/api/register', async (req, res) => {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'Missing inputs' });
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        db.run(`INSERT INTO users (username, password) VALUES (?, ?)`, [username, hashedPassword], function(err) {
            if (err) return res.status(400).json({ error: 'User exists' });

            // AUTO-POPULATE 5 POWER DATA POINTS PERMANENTLY HERE:
            seedUserPortfolio(username);

            res.status(201).json({ message: 'Success' });
        });
    } catch (e) { res.status(500).json({ error: 'Server error' }); }
});

app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    db.get(`SELECT * FROM users WHERE username = ?`, [username], async (err, user) => {
        if (err || !user || !(await bcrypt.compare(password, user.password))) {
            return res.status(401).json({ error: 'Invalid logins' });
        }
        const token = jwt.sign({ username }, JWT_SECRET, { expiresIn: '2h' });
        res.json({ token, username });
    });
});

// Create Transaction
app.post('/api/portfolio', (req, res) => {
    const token = req.headers['authorization']?.split(' ')[1];
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const { id, amount, buyPrice } = req.body;
        db.run(`INSERT INTO portfolio (username, coin_id, amount, buy_price) VALUES (?, ?, ?, ?)`,
            [decoded.username, id.toLowerCase().trim(), parseFloat(amount), parseFloat(buyPrice)],
            async function() {
                res.status(201).json({ message: 'Saved' });
                await broadcastUserData(decoded.username);
            }
        );
    } catch { res.status(403).json({ error: 'Expired' }); }
});

// Feature 5: Delete/Wipe specific entry from individual Ledger
app.delete('/api/portfolio/:id', (req, res) => {
    const token = req.headers['authorization']?.split(' ')[1];
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        db.run(`DELETE FROM portfolio WHERE id = ? AND username = ?`, [req.params.id, decoded.username], async function() {
            res.json({ message: 'Removed' });
            await broadcastUserData(decoded.username);
        });
    } catch { res.status(403).json({ error: 'Forbidden' }); }
});

// Feature 3: Create Price Alert Request Endpoints
app.post('/api/alerts', (req, res) => {
    const token = req.headers['authorization']?.split(' ')[1];
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const { id, targetPrice, condition } = req.body;
        db.run(`INSERT INTO alerts (username, coin_id, target_price, condition) VALUES (?, ?, ?, ?)`,
            [decoded.username, id.toLowerCase().trim(), parseFloat(targetPrice), condition],
            async function() {
                res.status(210).json({ message: 'Alert Armed' });
                await broadcastUserData(decoded.username);
            }
        );
    } catch { res.status(403).json({ error: 'Auth failed' }); }
});

// Feature 1: Historical 7-Day Chart API passthrough proxy fetcher
app.get('/api/charts/:id', async (req, res) => {
    try {
        const response = await axios.get(`https://api.coingecko.com/api/v3/coins/${req.params.id}/market_chart?vs_currency=usd&days=7&interval=daily`);
        const historicalPrices = response.data.prices.map(p => p[1]); // Extract actual closing cost index positions
        res.json(historicalPrices);
    } catch {
        res.status(500).json([0,0,0,0,0,0,0]);
    }
});

// --- CORE ANALYTICS AND STREAMING SYSTEMS ---
let userCurrencies = {}; // Keeps track of active fiat preference per socket channel connection ({ username: 'usd' })

async function broadcastUserData(username) {
    const fiat = userCurrencies[username] || 'usd';
    
    db.all(`SELECT * FROM portfolio WHERE username = ?`, [username], (err, rows) => {
        if (err) return;
        
        db.all(`SELECT * FROM alerts WHERE username = ? AND is_active = 1`, [username], async (err, alertRows) => {
            const userCoinIds = rows.map(r => r.coin_id);
            const defaultTop10 = ['bitcoin', 'ethereum', 'tether', 'binancecoin', 'solana', 'ripple', 'usd-coin', 'staked-ether', 'dogecoin', 'cardano'];
            const combinedIds = Array.from(new Set([...defaultTop10, ...userCoinIds])).join(',');

            if (!combinedIds) return;

            try {
                // Feature 2: Fetch Multi-Currency data fields
                const marketUrl = `https://api.coingecko.com/api/v3/simple/price?ids=${combinedIds}&vs_currencies=${fiat}&include_24hr_change=true`;
                const marketRes = await axios.get(marketUrl);
                const livePrices = marketRes.data;

                // Process Sidebar top 10 tickers
                const top10 = defaultTop10.map(id => ({
                    id,
                    price: livePrices[id]?.[fiat] || 0,
                    change24h: livePrices[id]?.[`${fiat}_24h_change`] || 0
                }));

                // Process portfolio analysis data array mappings
                const portfolio = rows.map(asset => {
                    const currentPrice = livePrices[asset.coin_id]?.[fiat] || 0;
                    const totalCost = asset.amount * asset.buy_price; // Original local transaction currency standard
                    const currentValue = asset.amount * currentPrice;
                    return {
                        id: asset.id,
                        coinId: asset.coin_id,
                        amount: asset.amount,
                        buyPrice: asset.buy_price,
                        currentPrice,
                        currentValue,
                        profitLoss: currentValue - totalCost,
                        profitLossPercentage: totalCost > 0 ? ((currentValue - totalCost) / totalCost) * 100 : 0
                    };
                });

                // Feature 3: Live Background Trigger Evaluation Check Loops 
                alertRows.forEach(alert => {
                    const currentLiveVal = livePrices[alert.coin_id]?.[fiat] || 0;
                    let triggered = false;
                    if (alert.condition === 'ABOVE' && currentLiveVal >= alert.target_price) triggered = true;
                    if (alert.condition === 'BELOW' && currentLiveVal <= alert.target_price) triggered = true;

                    if (triggered) {
                        io.to(username).emit('alertTriggered', { id: alert.id, coinId: alert.coin_id, price: alert.target_price, condition: alert.condition });
                        db.run(`UPDATE alerts SET is_active = 0 WHERE id = ?`, [alert.id]); // Disable trigger once fired
                    }
                });

                io.to(username).emit('dashboardUpdate', { top10, portfolio, fiat });

            } catch (err) { console.error("Streaming payload failed: ", err.message); }
        });
    });
}

io.on('connection', (socket) => {
    const token = socket.handshake.auth.token;
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const username = decoded.username;
        socket.join(username);
        
        if(!userCurrencies[username]) userCurrencies[username] = 'usd';

        // Capture incoming client toggle preference streams
        socket.on('changeCurrency', async (newFiat) => {
            userCurrencies[username] = newFiat;
            await broadcastUserData(username);
        });

        broadcastUserData(username);
    } catch { socket.disconnect(); }
});

setInterval(() => {
    const activeRooms = Array.from(io.sockets.adapter.rooms.keys());
    activeRooms.forEach(username => {
        db.get(`SELECT username FROM users WHERE username = ?`, [username], (err, row) => {
            if (row) broadcastUserData(username);
        });
    });
}, 15000);

server.listen(PORT, () => console.log(`🚀 Advanced Crypto App running on http://localhost:${PORT}`));