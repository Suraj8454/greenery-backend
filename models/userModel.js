


const db = require('../config/db');

module.exports = {
  findByPhone: async (phone) => {
    const [rows] = await db.query(
      'SELECT * FROM users WHERE phone = ? LIMIT 1',
      [phone]
    );
    return rows[0] || null;
  },

  findByEmail: async (email) => {
    const [rows] = await db.query(
      'SELECT * FROM users WHERE email = ? LIMIT 1',
      [email]
    );
    return rows[0] || null;
  },

  // Mobile number se user create ya existing user return.
  findOrCreateByPhone: async (phone) => {
    let user = await module.exports.findByPhone(phone);

    if (user) return user;

    const placeholderEmail = `${phone}@users.cityscapegreenery.com`;

    await db.query(
      `INSERT IGNORE INTO users (name, email, phone)
       VALUES (?, ?, ?)`,
      ['Customer', placeholderEmail, phone]
    );

    user = await module.exports.findByPhone(phone);

    if (!user) {
      throw new Error('Unable to create customer account.');
    }

    return user;
  },

  updateName: async (id, name) => {
    await db.query(
      'UPDATE users SET name = ? WHERE id = ?',
      [name, id]
    );
  },

  create: async ({ name, email, phone }) => {
    const [result] = await db.query(
      'INSERT INTO users (name, email, phone) VALUES (?, ?, ?)',
      [name, email, phone]
    );
    return result.insertId;
  },

  findAll: async () => {
    const [rows] = await db.query(
      `SELECT id, name, email, phone, created_at
       FROM users
       ORDER BY created_at DESC`
    );
    return rows;
  },

  findById: async (id) => {
    const [rows] = await db.query(
      'SELECT id, name, email, phone, created_at FROM users WHERE id = ?',
      [id]
    );
    return rows[0] || null;
  },
};