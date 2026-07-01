const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database('./assets.db');

db.serialize(() => {
    // Users Table
    db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE,
        password TEXT
    )`);

    // Portfolio Ledger Table
    db.run(`CREATE TABLE IF NOT EXISTS portfolio (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT,
        coin_id TEXT,
        amount REAL,
        buy_price REAL,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(username) REFERENCES users(username)
    )`);

    // Price Alerts Table
    db.run(`CREATE TABLE IF NOT EXISTS alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT,
        coin_id TEXT,
        target_price REAL,
        condition TEXT,
        is_active INTEGER DEFAULT 1,
        FOREIGN KEY(username) REFERENCES users(username)
    )`);
});

// Helper function to auto-populate 5 initial portfolio assets for a user
function seedUserPortfolio(username) {
    db.get(`SELECT COUNT(*) as count FROM portfolio WHERE username = ?`, [username], (err, row) => {
        if (err || row.count > 0) return; // Already has data, don't overwrite

        const initialAssets = [
            { id: 'bitcoin', amount: 0.25, buyPrice: 58000 },
            { id: 'ethereum', amount: 1.5, buyPrice: 2800 },
            { id: 'solana', amount: 12.0, buyPrice: 110 },
            { id: 'ripple', amount: 500, buyPrice: 0.55 },
            { id: 'cardano', amount: 1200, buyPrice: 0.45 }
        ];

        const stmt = db.prepare(`INSERT INTO portfolio (username, coin_id, amount, buy_price) VALUES (?, ?, ?, ?)`);
        initialAssets.forEach(asset => {
            stmt.run(username, asset.id, asset.amount, asset.buyPrice);
        });
        stmt.finalize();
        console.log(`🌱 Seeded 5 starter portfolio assets permanently for user: ${username}`);
    });
}

module.exports = {
    db,
    seedUserPortfolio
};