/* =====================================================================
   WARKOP SERURUPUT — SERVER
   Penghubung pesanan Pelanggan <-> Admin (semua perangkat).
   Tanpa dependensi: cukup  `node server.js`  (Node.js 16+)
   ===================================================================== */
const http   = require('http');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const os     = require('os');

const PORT      = process.env.PORT || 3000;
const ROOT      = __dirname;
const DATA_FILE = path.join(ROOT, 'data.json');

const STATUSES     = ['menunggu_bayar', 'diproses', 'selesai', 'batal'];
const PAY_STATUSES = ['belum', 'menunggu', 'lunas'];
const METHODS      = ['bsi', 'bri'];

/* ---------------------------------------------------------------------
   DATA AWAL
   --------------------------------------------------------------------- */
const DEFAULT_MENUS = [
    { id:'m1',  name:'Toraja Sesean Sapan',        desc:'Aroma rempah & coklat, dari ketinggian Sesean.', price:25000, image:'01_toraja_sesean_sapan.jpg' },
    { id:'m2',  name:'Kopi Palopo Malino',         desc:'Sejuknya Malino, rasanya bold dan bersih.',      price:22000, image:'02_kopi_palopo_malino.jpg' },
    { id:'m3',  name:'Luwak Toraja Himalaya',      desc:'Premium, smooth, tidak asam. Langka.',          price:45000, image:'03_luwak_toraja_himalaya.jpg' },
    { id:'m4',  name:'Arabika Enrekang Daeng',     desc:'Signature Daeng, manis gula aren & fruity.',    price:28000, image:'04_arabika_enrekang_daeng.jpg' },
    { id:'m5',  name:'Sulotco Sulawesi Espresso',  desc:'Espresso khas Sulawesi, kental dan pekat.',     price:20000, image:'05_sulotco_sulawesi_espresso.jpg' },
    { id:'m6',  name:'Robusta Pinrang Highlander', desc:'Pahitnya pas, untuk yang suka kopi kuat.',      price:18000, image:'06_robusta_pinrang_highlander.jpg' },
    { id:'m7',  name:'Kopi Balla Etnik Toraja',    desc:'Diseduh di rumah adat, rasa budaya Toraja.',    price:30000, image:'07_kopi_balla_etnik_toraja.jpg' },
    { id:'m8',  name:'Mamasa Honey Process',       desc:'Manis alami madu, proses honey yang langka.',   price:32000, image:'08_mamasa_honey_process.jpg' },
    { id:'m9',  name:'Tana Toraja Saluka',         desc:'Rasa cokelat pekat',                            price:23000, image:'09_tana_toraja_saluka.jpg' },
    { id:'m10', name:'Kapal Phinisi Ice Blend',    desc:'Es kopi segar vanilla',                         price:24000, image:'10_kapal_phinisi_ice_blend.jpg' },
    { id:'m11', name:'Kopi Selayar Oceanic',       desc:'Biji kopi pesisir Pulau Selayar',               price:26000, image:'11_kopi_selayar_oceanic.jpg' },
    { id:'m12', name:'Kaledupa Robusta',           desc:'Robusta dari Kepulauan Wakatobi',               price:21000, image:'12_kaledupa_robusta.jpg' }
];

const DEFAULT_SETTINGS = {
    bsiName:     'BSI',
    bsiAccount:  '7331717163',
    bsiHolder:   'Warkop Seruput',
    bankName:    'BRI',
    bankAccount: '760301019913538',
    bankHolder:  'Warkop Seruput',
    waNumber:    '6282355551946'
};

/* ---------------------------------------------------------------------
   PASSWORD (scrypt + salt)
   --------------------------------------------------------------------- */
function hashPassword(pw) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(pw, salt, 32).toString('hex');
    return salt + ':' + hash;
}
function verifyPassword(pw, stored) {
    const [salt, hash] = String(stored).split(':');
    if (!salt || !hash) return false;
    const test = crypto.scryptSync(pw, salt, 32);
    const real = Buffer.from(hash, 'hex');
    return real.length === test.length && crypto.timingSafeEqual(real, test);
}

/* ---------------------------------------------------------------------
   DATABASE (file JSON)
   --------------------------------------------------------------------- */
let db;

function loadDb() {
    try {
        db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch (e) {
        db = null;
    }
    if (!db) {
        db = {
            version: 1,
            orderSeq: 1,
            users: [
                { username: 'admin',     password: hashPassword('admin123'),     name: 'Admin Warkop',    role: 'admin' },
                { username: 'pelanggan', password: hashPassword('pelanggan123'), name: 'Pelanggan Setia', role: 'customer' }
            ],
            menus: DEFAULT_MENUS,
            orders: [],
            settings: DEFAULT_SETTINGS,
            sessions: {}
        };
        saveDb(false);
    }
}

function saveDb(bump = true) {
    if (bump) db.version++;
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, DATA_FILE);
}

/* ---------------------------------------------------------------------
   HELPER HTTP
   --------------------------------------------------------------------- */
function send(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store'
    });
    res.end(body);
}

class HttpError extends Error {
    constructor(code, msg) { super(msg); this.code = code; }
}

function readBody(req, limit = 4 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', c => {
            size += c.length;
            if (size > limit) { reject(new HttpError(413, 'Data terlalu besar')); req.destroy(); return; }
            chunks.push(c);
        });
        req.on('end', () => {
            if (!chunks.length) return resolve({});
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch (e) { reject(new HttpError(400, 'Format data tidak valid')); }
        });
        req.on('error', reject);
    });
}

function getUser(req) {
    const h = req.headers['authorization'] || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    if (!token) return null;
    const username = db.sessions[token];
    if (!username) return null;
    return db.users.find(u => u.username === username) || null;
}

function requireUser(user) {
    if (!user) throw new HttpError(401, 'Silakan masuk terlebih dahulu');
    return user;
}
function requireAdmin(user) {
    requireUser(user);
    if (user.role !== 'admin') throw new HttpError(403, 'Hanya admin yang boleh melakukan ini');
    return user;
}

const publicUser = u => ({ username: u.username, name: u.name, role: u.role });
const str = (v, max) => String(v ?? '').trim().slice(0, max);

/* ---------------------------------------------------------------------
   API
   --------------------------------------------------------------------- */
async function handleApi(req, res, url) {
    const method = req.method;
    const p = url.pathname;
    const user = getUser(req);

    /* ----- AUTH ----- */
    if (method === 'POST' && p === '/api/login') {
        const b = await readBody(req);
        const username = str(b.username, 40).toLowerCase();
        const found = db.users.find(u => u.username === username);
        if (!found || !verifyPassword(String(b.password ?? ''), found.password)) {
            throw new HttpError(401, 'Username atau password salah');
        }
        const token = crypto.randomBytes(24).toString('hex');
        db.sessions[token] = found.username;
        saveDb(false);
        return send(res, 200, { token, user: publicUser(found) });
    }

    if (method === 'POST' && p === '/api/register') {
        const b = await readBody(req);
        const username = str(b.username, 20).toLowerCase();
        const name = str(b.name, 60);
        const password = String(b.password ?? '');
        if (!/^[a-z0-9_.-]{3,20}$/.test(username)) throw new HttpError(400, 'Username 3-20 karakter (huruf, angka, . _ -)');
        if (!name) throw new HttpError(400, 'Nama lengkap wajib diisi');
        if (password.length < 6) throw new HttpError(400, 'Password minimal 6 karakter');
        if (db.users.some(u => u.username === username)) throw new HttpError(400, 'Username sudah dipakai');

        const newUser = { username, password: hashPassword(password), name, role: 'customer' };
        db.users.push(newUser);
        const token = crypto.randomBytes(24).toString('hex');
        db.sessions[token] = username;
        saveDb(false);
        return send(res, 200, { token, user: publicUser(newUser) });
    }

    if (method === 'POST' && p === '/api/logout') {
        const h = req.headers['authorization'] || '';
        const token = h.startsWith('Bearer ') ? h.slice(7) : '';
        if (token && db.sessions[token]) { delete db.sessions[token]; saveDb(false); }
        return send(res, 200, { ok: true });
    }

    /* ----- STATE (dipolling klien tiap beberapa detik) ----- */
    if (method === 'GET' && p === '/api/state') {
        const v = Number(url.searchParams.get('v')) || 0;
        if (v !== 0 && v === db.version) return send(res, 200, { changed: false });

        let orders = [];
        if (user) orders = user.role === 'admin' ? db.orders : db.orders.filter(o => o.user === user.username);
        return send(res, 200, { changed: true, version: db.version, menus: db.menus, settings: db.settings, orders });
    }

    /* ----- PESANAN ----- */
    if (method === 'POST' && p === '/api/orders') {
        requireUser(user);
        const b = await readBody(req);
        if (!Array.isArray(b.items) || !b.items.length || b.items.length > 50) throw new HttpError(400, 'Keranjang kosong');

        const items = [];
        for (const it of b.items) {
            const menu = db.menus.find(m => m.id === it.id);
            const qty = Math.floor(Number(it.qty));
            if (!menu) throw new HttpError(400, 'Ada menu yang sudah tidak tersedia, silakan perbarui keranjang');
            if (!(qty >= 1 && qty <= 99)) throw new HttpError(400, 'Jumlah pesanan tidak valid');
            // Harga SELALU diambil dari server, bukan dari klien
            items.push({ id: menu.id, name: menu.name, price: menu.price, qty });
        }
        const method_ = METHODS.includes(b.method) ? b.method : 'bsi';
        const order = {
            id: 'WS-' + String(db.orderSeq++).padStart(3, '0'),
            user: user.username,
            name: user.name,
            items,
            total: items.reduce((s, i) => s + i.price * i.qty, 0),
            note: str(b.note, 200),
            payment: { method: method_, status: 'belum', proof: null, paidAt: null },
            status: 'menunggu_bayar',
            createdAt: new Date().toISOString()
        };
        db.orders.push(order);
        saveDb();
        return send(res, 201, order);
    }

    const mOrder = p.match(/^\/api\/orders\/([^/]+)$/);
    if (method === 'PATCH' && mOrder) {
        requireUser(user);
        const id = decodeURIComponent(mOrder[1]);
        const order = db.orders.find(o => o.id === id);
        if (!order || (user.role !== 'admin' && order.user !== user.username)) throw new HttpError(404, 'Pesanan tidak ditemukan');
        const b = await readBody(req);
        const now = new Date().toISOString();

        // Pelanggan (atau admin) menandai "Saya Sudah Bayar"
        if (b.action === 'paid') {
            if (order.status === 'batal') throw new HttpError(400, 'Pesanan sudah dibatalkan');
            if (order.payment.status === 'lunas') throw new HttpError(400, 'Pesanan sudah lunas');
            if (b.proof) {
                if (typeof b.proof !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(b.proof) || b.proof.length > 3 * 1024 * 1024) {
                    throw new HttpError(400, 'Bukti pembayaran tidak valid');
                }
                order.payment.proof = b.proof;
            }
            order.payment.status = 'menunggu';
            order.payment.paidAt = now;
        }

        // Perubahan oleh admin
        if (b.paymentStatus !== undefined || b.status !== undefined) {
            requireAdmin(user);
            if (b.paymentStatus !== undefined) {
                if (!PAY_STATUSES.includes(b.paymentStatus)) throw new HttpError(400, 'Status pembayaran tidak valid');
                order.payment.status = b.paymentStatus;
                if (b.paymentStatus === 'lunas') {
                    order.payment.paidAt = order.payment.paidAt || now;
                    if (order.status === 'menunggu_bayar') order.status = 'diproses';
                }
            }
            if (b.status !== undefined) {
                if (!STATUSES.includes(b.status)) throw new HttpError(400, 'Status pesanan tidak valid');
                order.status = b.status;
            }
        }

        order.updatedAt = now;
        saveDb();
        return send(res, 200, order);
    }

    /* ----- MENU (admin) ----- */
    const validMenu = b => {
        const name = str(b.name, 80);
        const desc = str(b.desc, 200);
        const price = Number(b.price);
        const image = str(b.image, 300);
        if (!name) throw new HttpError(400, 'Nama menu wajib diisi');
        if (!(price > 0 && price <= 10000000)) throw new HttpError(400, 'Harga tidak valid');
        return { name, desc, price: Math.round(price), image };
    };

    if (method === 'POST' && p === '/api/menus') {
        requireAdmin(user);
        const menu = Object.assign({ id: 'm' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex') }, validMenu(await readBody(req)));
        db.menus.push(menu);
        saveDb();
        return send(res, 201, menu);
    }

    const mMenu = p.match(/^\/api\/menus\/([^/]+)$/);
    if (mMenu && method === 'PUT') {
        requireAdmin(user);
        const menu = db.menus.find(m => m.id === decodeURIComponent(mMenu[1]));
        if (!menu) throw new HttpError(404, 'Menu tidak ditemukan');
        Object.assign(menu, validMenu(await readBody(req)));
        saveDb();
        return send(res, 200, menu);
    }
    if (mMenu && method === 'DELETE') {
        requireAdmin(user);
        const id = decodeURIComponent(mMenu[1]);
        if (!db.menus.some(m => m.id === id)) throw new HttpError(404, 'Menu tidak ditemukan');
        db.menus = db.menus.filter(m => m.id !== id);
        saveDb();
        return send(res, 200, { ok: true });
    }

    /* ----- PENGATURAN BANK (admin) ----- */
    if (method === 'PUT' && p === '/api/settings') {
        requireAdmin(user);
        const b = await readBody(req);
        for (const k of ['bsiAccount', 'bsiHolder', 'bankAccount', 'bankHolder']) {
            if (b[k] !== undefined) {
                const v = str(b[k], 60);
                if (!v) throw new HttpError(400, 'Semua data bank wajib diisi');
                db.settings[k] = v;
            }
        }
        saveDb();
        return send(res, 200, db.settings);
    }

    throw new HttpError(404, 'Endpoint tidak ditemukan');
}

/* ---------------------------------------------------------------------
   FILE STATIS
   --------------------------------------------------------------------- */
const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.js':   'application/javascript; charset=utf-8',
    '.jpg':  'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
    '.webp': 'image/webp', '.gif':  'image/gif',  '.svg': 'image/svg+xml',
    '.ico':  'image/x-icon'
};
const BLOCKED = new Set(['server.js']);

function serveStatic(req, res, url) {
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(ROOT, rel));
    const ext = path.extname(file).toLowerCase();

    if (!file.startsWith(ROOT + path.sep) || !MIME[ext] || BLOCKED.has(path.basename(file))) {
        res.writeHead(404); return res.end('Not found');
    }
    fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end('Not found'); }
        const headers = { 'Content-Type': MIME[ext] };
        if (['.html', '.css', '.js'].includes(ext)) headers['Cache-Control'] = 'no-cache';
        res.writeHead(200, headers);
        res.end(data);
    });
}

/* ---------------------------------------------------------------------
   START
   --------------------------------------------------------------------- */
loadDb();

http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
        else serveStatic(req, res, url);
    } catch (err) {
        if (err instanceof HttpError) return send(res, err.code, { error: err.message });
        console.error(err);
        send(res, 500, { error: 'Terjadi kesalahan pada server' });
    }
}).listen(PORT, '0.0.0.0', () => {
    console.log('\n☕ Warkop Seruput berjalan!');
    console.log(`   Komputer ini : http://localhost:${PORT}`);
    for (const list of Object.values(os.networkInterfaces())) {
        for (const i of list) if (i.family === 'IPv4' && !i.internal) console.log(`   Perangkat lain (satu WiFi): http://${i.address}:${PORT}`);
    }
    console.log('\n   Admin     : admin / admin123');
    console.log('   Pelanggan : pelanggan / pelanggan123\n');
});