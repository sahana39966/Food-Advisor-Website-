const express = require('express');
const mysql = require('mysql2/promise');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DB_CFG = {
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || 'Naturerains@1234',
};
const PORT = process.env.PORT || 3000;
let pool;
const sessions = new Map(); 


const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const checkPw = (pw, stored) => {
  const [salt, h] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), crypto.scryptSync(pw, salt, 32));
};
const str = (v, max, min = 1) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const int = (v, lo, hi) => Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi;
const emailOk = (e) => str(e, 120) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    if (e.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'That already exists.' });
    console.error(e);
    res.status(500).json({ error: 'Server error. Please try again.' });
  });
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

const auth = (...roles) => (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const u = sessions.get(token);
  if (!u) return bad(res, 'Please log in first.', 401);
  if (roles.length && !roles.includes(u.role)) return bad(res, 'You do not have permission to do that.', 403);
  req.user = u;
  req.token = token;
  next();
};
const startSession = (user) => {
  const token = crypto.randomBytes(32).toString('hex');
  const u = { id: user.id, name: user.name, email: user.email, role: user.role };
  sessions.set(token, u);
  return { token, user: u };
};
const ownsRestaurant = async (userId, rid) =>
  (await pool.query('SELECT id FROM restaurants WHERE id=? AND owner_id=?', [rid, userId]))[0].length > 0;

// Automatically calculate restaurant category from average dish price
async function updateRestaurantPriceLevel(restaurantId) {
  const [[result]] = await pool.query(
    'SELECT AVG(price) AS averagePrice, COUNT(*) AS dishCount FROM dishes WHERE restaurant_id=?',
    [restaurantId]
  );

  // Keep the temporary category as Mid-range until a menu exists
  if (Number(result.dishCount) === 0) return;

  const average = Number(result.averagePrice);

  let level;
  if (average <= 25) {
    level = 1; // Budget
  } else if (average <= 50) {
    level = 2; // Mid-range
  } else {
    level = 3; // Fine dining
  }

  await pool.query(
    'UPDATE restaurants SET price_level=? WHERE id=?',
    [level, restaurantId]
  );
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Auth & profile
app.post('/api/register', wrap(async (req, res) => {
  const { name, email, password, role } = req.body;
  if (!str(name, 80, 2)) return bad(res, 'Enter your name (2+ characters).');
  if (!emailOk(email)) return bad(res, 'Enter a valid email address.');
  if (!str(password, 100, 8)) return bad(res, 'Password must be at least 8 characters.');
  if (!['customer', 'owner'].includes(role)) return bad(res, 'Choose an account type.');
  const [r] = await pool.query('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)',
    [name.trim(), email.trim().toLowerCase(), hashPw(password), role]);
  res.json(startSession({ id: r.insertId, name: name.trim(), email: email.trim().toLowerCase(), role }));
}));

app.post('/api/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  if (!emailOk(email) || !str(password, 100)) return bad(res, 'Enter your email and password.');
  const [rows] = await pool.query('SELECT * FROM users WHERE email=?', [email.trim().toLowerCase()]);
  const u = rows[0];
  if (!u || !checkPw(password, u.password_hash)) return bad(res, 'Email or password is incorrect.', 401);
  if (u.blocked) return bad(res, 'This account has been blocked. Contact an administrator.', 403);
  res.json(startSession(u));
}));

app.post('/api/logout', auth(), (req, res) => { sessions.delete(req.token); res.json({ ok: true }); });

app.put('/api/me', auth(), wrap(async (req, res) => {
  const { name, email, password } = req.body;
  if (!str(name, 80, 2)) return bad(res, 'Enter your name (2+ characters).');
  if (!emailOk(email)) return bad(res, 'Enter a valid email address.');
  if (password && !str(password, 100, 8)) return bad(res, 'New password must be at least 8 characters.');
  await pool.query('UPDATE users SET name=?, email=? WHERE id=?', [name.trim(), email.trim().toLowerCase(), req.user.id]);
  if (password) await pool.query('UPDATE users SET password_hash=? WHERE id=?', [hashPw(password), req.user.id]);
  Object.assign(req.user, { name: name.trim(), email: email.trim().toLowerCase() });
  res.json({ user: req.user });
}));



app.get('/api/restaurants', wrap(async (req, res) => {
const {
    q = '',
    cuisine = '',
    location = '',
    minRating = 0,
    minDishPrice = 0,
    maxDishPrice = 100000,
    priceLevel = '',
    sort = 'rating'
} = req.query;

const selectedPriceLevel =
    priceLevel === '' ? 0 : Number(priceLevel);

if (![0, 1, 2, 3].includes(selectedPriceLevel)) {
    return bad(res, 'Invalid price category.');
}

  const minPrice = Number(minDishPrice);
  const maxPrice = Number(maxDishPrice);

  if (
    !Number.isFinite(minPrice) ||
    !Number.isFinite(maxPrice) ||
    minPrice < 0 ||
    maxPrice < minPrice
  ) {
    return bad(res, 'Enter a valid dish price range.');
  }

  const like = (s) => `%${s}%`;

  const order = {
    rating: 'avg_rating DESC, review_count DESC',
    name: 'r.name ASC',
    price: '(SELECT MIN(d.price) FROM dishes d WHERE d.restaurant_id = r.id) ASC, avg_rating DESC'
  }[sort] || 'avg_rating DESC';

  const [rows] = await pool.query(
    `SELECT r.*, ROUND(COALESCE(AVG(v.rating),0),1) AS avg_rating,
       COUNT(v.id) AS review_count
     FROM restaurants r
     LEFT JOIN reviews v ON v.restaurant_id = r.id
     WHERE (r.name LIKE ? OR r.description LIKE ?
       OR EXISTS (
         SELECT 1 FROM dishes d
         WHERE d.restaurant_id = r.id AND d.name LIKE ?
       ))
       AND r.cuisine LIKE ?
       AND r.location LIKE ?
       AND (? = 0 OR r.price_level = ?)
       AND (
         (? = 0 AND ? = 100000)
         OR EXISTS (
           SELECT 1 FROM dishes d
           WHERE d.restaurant_id = r.id
           AND d.price BETWEEN ? AND ?
         )
       )
     GROUP BY r.id
     HAVING avg_rating >= ?
     ORDER BY ${order}`,
    [
      like(q), like(q), like(q),
     like(cuisine), like(location),
      selectedPriceLevel, selectedPriceLevel,
      minPrice, maxPrice, minPrice, maxPrice,
      Number(minRating) || 0
    ]
  );

  res.json(rows);
}));


app.get('/api/restaurants/:id', wrap(async (req, res) => {
  const [[r]] = await pool.query(
    `SELECT r.*, u.name AS owner_name, ROUND(COALESCE(AVG(v.rating),0),1) AS avg_rating, COUNT(v.id) AS review_count
     FROM restaurants r JOIN users u ON u.id = r.owner_id LEFT JOIN reviews v ON v.restaurant_id = r.id
     WHERE r.id=? GROUP BY r.id`, [req.params.id]);
  if (!r) return bad(res, 'Restaurant not found.', 404);
  const [dishes] = await pool.query('SELECT * FROM dishes WHERE restaurant_id=? ORDER BY name', [r.id]);
  const [reviews] = await pool.query(
    `SELECT v.*, u.name AS author FROM reviews v JOIN users u ON u.id=v.user_id
     WHERE v.restaurant_id=? ORDER BY v.created_at DESC`, [r.id]);
  res.json({ ...r, dishes, reviews });
}));

const restaurantBody = (b) =>
  str(b.name, 100, 2) &&
  str(b.cuisine, 60) &&
  str(b.location, 100) &&
  (!b.description || str(b.description, 2000));

const RMSG = 'Name, cuisine and location are required.';

app.post('/api/restaurants', auth('owner'), wrap(async (req, res) => {
  const b = req.body;
  if (!restaurantBody(b)) return bad(res, RMSG);

  const [r] = await pool.query(
    'INSERT INTO restaurants (owner_id,name,cuisine,location,price_level,description) VALUES (?,?,?,?,?,?)',
    [req.user.id, b.name.trim(), b.cuisine.trim(), b.location.trim(), 2, (b.description || '').trim()]
  );

  res.json({ id: r.insertId });
}));

app.put('/api/restaurants/:id', auth('owner'), wrap(async (req, res) => {
  const b = req.body;
  if (!restaurantBody(b)) return bad(res, RMSG);

  const [r] = await pool.query(
    'UPDATE restaurants SET name=?,cuisine=?,location=?,description=? WHERE id=? AND owner_id=?',
    [b.name.trim(), b.cuisine.trim(), b.location.trim(), (b.description || '').trim(), req.params.id, req.user.id]
  );

  if (!r.affectedRows) return bad(res, 'You can only edit your own restaurants.', 403);

  res.json({ ok: true });
}));

app.delete('/api/restaurants/:id', auth('owner', 'admin'), wrap(async (req, res) => {
  const owner = req.user.role === 'admin' || (await ownsRestaurant(req.user.id, req.params.id));
  if (!owner) return bad(res, 'You can only delete your own restaurants.', 403);
  await pool.query('DELETE FROM restaurants WHERE id=?', [req.params.id]);
  res.json({ ok: true });
}));

app.get('/api/my/restaurants', auth('owner'), wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT r.*, ROUND(COALESCE(AVG(v.rating),0),1) AS avg_rating, COUNT(v.id) AS review_count
     FROM restaurants r LEFT JOIN reviews v ON v.restaurant_id=r.id WHERE r.owner_id=? GROUP BY r.id`, [req.user.id]);
  res.json(rows);
}));


const dishBody = (b) =>
  str(b.name, 100) &&
  (!b.description || str(b.description, 300)) &&
  Number.isFinite(Number(b.price)) &&
  Number(b.price) >= 0 &&
  Number(b.price) < 100000 &&
  ['calories', 'protein', 'carbohydrates', 'fat'].every((field) =>
    b[field] == null || b[field] === '' ||
    (Number.isFinite(Number(b[field])) && Number(b[field]) >= 0)
  ) &&
  validAllergens(b.allergens);
  const nutritionValues = (b) =>
  ['calories', 'protein', 'carbohydrates', 'fat'].map((field) =>
    b[field] == null || b[field] === '' ? null : Number(b[field])
  );
  const ALLOWED_ALLERGENS = [
  'Cereals containing gluten',
  'Crustaceans',
  'Eggs',
  'Fish',
  'Peanuts',
  'Soybeans',
  'Milk',
  'Nuts',
  'Celery',
  'Mustard',
  'Sesame',
  'Sulphur dioxide and sulphites',
  'Lupin',
  'Molluscs'
];

const validAllergens = (allergens) =>
  allergens == null ||
  (
    Array.isArray(allergens) &&
    allergens.length <= ALLOWED_ALLERGENS.length &&
    allergens.every((a) => ALLOWED_ALLERGENS.includes(a)) &&
    new Set(allergens).size === allergens.length
  );

const allergenValues = (allergens) =>
  JSON.stringify(allergens || []);
app.post('/api/restaurants/:id/dishes', auth('owner'), wrap(async (req, res) => {
  if (!(await ownsRestaurant(req.user.id, req.params.id))) return bad(res, 'You can only manage your own menu.', 403);
  const b = req.body;
  if (!dishBody(b)) return bad(res, 'Dish needs a name and a valid price.');
await pool.query(
  `INSERT INTO dishes
   (restaurant_id, name, description, price, calories, protein,
    carbohydrates, fat, allergens)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [
    req.params.id,
    b.name.trim(),
    (b.description || '').trim(),
    Number(b.price),
    ...nutritionValues(b),
    allergenValues(b.allergens)
  ]
);

await updateRestaurantPriceLevel(req.params.id);

res.json({ ok: true });
}));
app.put('/api/dishes/:id', auth('owner'), wrap(async (req, res) => {
  const b = req.body;
  if (!dishBody(b)) return bad(res, 'Dish needs a name and a valid price.');
const [r] = await pool.query(
  `UPDATE dishes d
   JOIN restaurants r ON r.id = d.restaurant_id
   SET d.name=?, d.description=?, d.price=?,
       d.calories=?, d.protein=?, d.carbohydrates=?, d.fat=?,
       d.allergens=?
   WHERE d.id=? AND r.owner_id=?`,
  [
    b.name.trim(),
    (b.description || '').trim(),
    Number(b.price),
    ...nutritionValues(b),
    allergenValues(b.allergens),
    req.params.id,
    req.user.id
  ]
);
  if (!r.affectedRows) return bad(res, 'You can only manage your own menu.', 403);
  const [[dish]] = await pool.query(
  'SELECT restaurant_id FROM dishes WHERE id=?',
  [req.params.id]
);

await updateRestaurantPriceLevel(dish.restaurant_id);
  res.json({ ok: true });
}));
app.delete('/api/dishes/:id', auth('owner'), wrap(async (req, res) => {
  const [[dish]] = await pool.query(
    `SELECT d.restaurant_id FROM dishes d
     JOIN restaurants r ON r.id=d.restaurant_id
     WHERE d.id=? AND r.owner_id=?`,
    [req.params.id, req.user.id]
  );

  if (!dish) return bad(res, 'You can only manage your own menu.', 403);

  await pool.query('DELETE FROM dishes WHERE id=?', [req.params.id]);

  await updateRestaurantPriceLevel(dish.restaurant_id);

  res.json({ ok: true });
}));


const reviewBody = (b) => int(b.rating, 1, 5) && (!b.comment || str(b.comment, 1000));
app.post('/api/restaurants/:id/reviews', auth('customer'), wrap(async (req, res) => {
  const b = req.body;
  if (!reviewBody(b)) return bad(res, 'Choose a rating from 1 to 5. Comments can be up to 1000 characters.');
  const [[ex]] = await pool.query('SELECT id FROM restaurants WHERE id=?', [req.params.id]);
  if (!ex) return bad(res, 'Restaurant not found.', 404);
  try {
    await pool.query('INSERT INTO reviews (restaurant_id,user_id,rating,comment) VALUES (?,?,?,?)',
      [req.params.id, req.user.id, b.rating, (b.comment || '').trim()]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return bad(res, 'You already reviewed this restaurant. Edit your review instead.', 409);
    throw e;
  }
  res.json({ ok: true });
}));
app.put('/api/reviews/:id', auth('customer'), wrap(async (req, res) => {
  if (!reviewBody(req.body)) return bad(res, 'Choose a rating from 1 to 5.');
  const [r] = await pool.query('UPDATE reviews SET rating=?, comment=? WHERE id=? AND user_id=?',
    [req.body.rating, (req.body.comment || '').trim(), req.params.id, req.user.id]);
  if (!r.affectedRows) return bad(res, 'You can only edit your own reviews.', 403);
  res.json({ ok: true });
}));
app.delete('/api/reviews/:id', auth('customer', 'admin'), wrap(async (req, res) => {
  const [r] = req.user.role === 'admin'
    ? await pool.query('DELETE FROM reviews WHERE id=?', [req.params.id])
    : await pool.query('DELETE FROM reviews WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
  if (!r.affectedRows) return bad(res, 'Review not found or not yours.', 403);
  res.json({ ok: true });
}));
app.get('/api/my/reviews', auth('customer'), wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT v.*, r.name AS restaurant FROM reviews v JOIN restaurants r ON r.id=v.restaurant_id
     WHERE v.user_id=? ORDER BY v.created_at DESC`, [req.user.id]);
  res.json(rows);
}));


app.get('/api/admin/users', auth('admin'), wrap(async (req, res) => {
  const [rows] = await pool.query('SELECT id,name,email,role,blocked,created_at FROM users ORDER BY created_at DESC');
  res.json(rows);
}));
app.patch('/api/admin/users/:id', auth('admin'), wrap(async (req, res) => {
  if (Number(req.params.id) === req.user.id) return bad(res, 'You cannot block your own account.');
  await pool.query('UPDATE users SET blocked=? WHERE id=? AND role<>"admin"', [req.body.blocked ? 1 : 0, req.params.id]);
  if (req.body.blocked) for (const [t, u] of sessions) if (u.id === Number(req.params.id)) sessions.delete(t);
  res.json({ ok: true });
}));
app.delete('/api/admin/users/:id', auth('admin'), wrap(async (req, res) => {
  if (Number(req.params.id) === req.user.id) return bad(res, 'You cannot delete your own account.');
  await pool.query('DELETE FROM users WHERE id=? AND role<>"admin"', [req.params.id]);
  for (const [t, u] of sessions) if (u.id === Number(req.params.id)) sessions.delete(t);
  res.json({ ok: true });
}));
app.get('/api/admin/reviews', auth('admin'), wrap(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT v.*, r.name AS restaurant, u.name AS author FROM reviews v
     JOIN restaurants r ON r.id=v.restaurant_id JOIN users u ON u.id=v.user_id ORDER BY v.created_at DESC LIMIT 100`);
  res.json(rows);
}));


async function seed() {
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM users');
  if (n) return;
  const mk = async (name, email, pw, role) =>
    (await pool.query('INSERT INTO users (name,email,password_hash,role) VALUES (?,?,?,?)', [name, email, hashPw(pw), role]))[0].insertId;
  await mk('Site Admin', 'admin@foodadvisor.local', 'Admin123!', 'admin');
  const owner = await mk('Maya Owner', 'owner@foodadvisor.local', 'Owner123!', 'owner');
  const cust = await mk('Sam Customer', 'customer@foodadvisor.local', 'Customer123!', 'customer');
  const add = async (n, c, l, p, d, dishes) => {
    const id = (await pool.query('INSERT INTO restaurants (owner_id,name,cuisine,location,price_level,description) VALUES (?,?,?,?,?,?)', [owner, n, c, l, p, d]))[0].insertId;
    for (const [dn, dd, pr] of dishes) await pool.query('INSERT INTO dishes (restaurant_id,name,description,price) VALUES (?,?,?,?)', [id, dn, dd, pr]);
    return id;
  };
  const a = await add('Saffron Table', 'Indian', 'City Centre', 2, 'Slow-cooked curries and fresh tandoor breads.',
    [['Lamb Rogan Josh', 'Kashmiri chilli, yoghurt', 14.5], ['Garlic Naan', 'Baked to order', 3.5]]);
  await add('Harbour Noodle Bar', 'Japanese', 'Riverside', 1, 'Ramen and quick lunch bowls.',
    [['Tonkotsu Ramen', 'Pork broth, soft egg', 11], ['Veg Gyoza', 'Pan-fried', 6]]);
  await add('Olive & Ember', 'Italian', 'Old Market', 3, 'Wood-fired pizza and house-made pasta.',
    [['Margherita', 'San Marzano, fior di latte', 12], ['Tagliatelle Ragu', '8-hour beef ragu', 16]]);
  await pool.query('INSERT INTO reviews (restaurant_id,user_id,rating,comment) VALUES (?,?,?,?)', [a, cust, 5, 'Best rogan josh in town.']);
  console.log('Seeded demo data (admin@foodadvisor.local / Admin123!).');
}

(async () => {
  const init = await mysql.createConnection({ ...DB_CFG, multipleStatements: true });
  await init.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  await init.end();
  pool = mysql.createPool({ ...DB_CFG, database: 'foodadvisor', connectionLimit: 10 });
  await seed();
  app.listen(PORT, () => console.log(`Food Advisor running at http://localhost:${PORT}`));
})().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
