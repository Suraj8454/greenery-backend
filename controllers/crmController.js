
const db = require('../config/db');
const ejs = require('ejs');
const path = require('path');

const STATUSES = [
  'New',
  'Contacted',
  'Interested',
  'Follow-up',
  'Converted',
  'Lost'
];

const TYPES = ['Call', 'WhatsApp', 'Email', 'Meeting'];

const safe = (value, max = 4000) =>
  String(value ?? '').trim().slice(0, max);

const validId = value => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const adminName = req => safe(req.admin?.email || 'Admin', 150);

async function renderAdmin(res, view, page, data = {}) {
  const body = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', `${view}.ejs`),
    data
  );

  return res.render('layouts/admin', { page, body });
}

async function addActivity(conn, leadId, type, note, admin = 'Admin') {
  await conn.query(
    `INSERT INTO lead_activities
     (lead_id, activity_type, note, created_by)
     VALUES (?, ?, ?, ?)`,
    [leadId, safe(type, 80), safe(note), safe(admin, 150)]
  );
}

// =====================================
// PENDING CARTS
// =====================================

exports.pendingCarts = async (req, res) => {
  try {
    const [carts] = await db.query(`
      SELECT
        cs.*,
        u.name AS customer_name,
        u.email AS customer_email,
        u.phone AS customer_phone,
        COUNT(ci.id) AS item_count,
        COALESCE(SUM(ci.price * ci.quantity), 0) AS cart_total
      FROM cart_sessions cs
      JOIN users u ON u.id = cs.user_id
      LEFT JOIN cart_items ci ON ci.cart_session_id = cs.id
      WHERE cs.status = 'Pending'
      GROUP BY cs.id, u.name, u.email, u.phone
      ORDER BY cs.updated_at DESC
    `);

    const [items] = await db.query(`
      SELECT ci.*,
        p.name AS current_product_name,
        p.img AS current_product_image
      FROM cart_items ci
      JOIN cart_sessions cs ON cs.id = ci.cart_session_id
      LEFT JOIN products p ON p.id = ci.product_id
      WHERE cs.status = 'Pending'
      ORDER BY ci.id
    `);

    const grouped = new Map();

    for (const item of items) {
      if (!grouped.has(String(item.cart_session_id))) {
        grouped.set(String(item.cart_session_id), []);
      }
      grouped.get(String(item.cart_session_id)).push(item);
    }

    carts.forEach(cart => {
      cart.items = grouped.get(String(cart.id)) || [];
    });

    return renderAdmin(res, 'pending-carts', 'pendingCarts', { carts });
  } catch (error) {
    console.error('Pending carts:', error);
    return res.status(500).send('Unable to load pending carts.');
  }
};

// =====================================
// CUSTOMER CART SYNC
// =====================================

exports.syncCart = async (req, res) => {
  const userId = validId(req.user?.id);
  const items = Array.isArray(req.body.items) ? req.body.items : [];

  if (!userId) {
    return res.status(401).json({
      success: false,
      error: 'Login required.'
    });
  }

  if (items.length > 100) {
    return res.status(400).json({
      success: false,
      error: 'Too many cart items.'
    });
  }

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT id, status
       FROM cart_sessions
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 1 FOR UPDATE`,
      [userId]
    );

    let cart = rows[0] || null;
    let cartId = cart?.id || null;

    if (cart?.status === 'Converted') {
      cartId = null;
    }

    if (!cartId && items.length) {
      const [result] = await conn.query(
        `INSERT INTO cart_sessions (user_id, status)
         VALUES (?, 'Pending')`,
        [userId]
      );
      cartId = result.insertId;
    }

    if (!cartId) {
      await conn.commit();
      return res.json({ success: true, status: 'Cleared' });
    }

    if (cart && Number(cart.id) === Number(cartId)) {
      await conn.query(
        'DELETE FROM cart_items WHERE cart_session_id = ?',
        [cartId]
      );
    }

    let subtotal = 0;
    let validItems = 0;

    for (const item of items) {
      const productId = validId(item.id);
      const quantity = Math.max(
        1,
        Math.min(100, Math.floor(Number(item.qty) || 1))
      );

      if (!productId) continue;

      const [products] = await conn.query(
        `SELECT id, name, price, img, sku
         FROM products
         WHERE id = ? AND is_active = 1`,
        [productId]
      );

      if (!products.length) continue;

      const p = products[0];
      const price = Number(p.price || 0);

      subtotal += price * quantity;
      validItems++;

      await conn.query(
        `INSERT INTO cart_items
         (cart_session_id, product_id, product_name,
          product_image, sku, price, quantity, selected_color)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          cartId,
          p.id,
          p.name,
          p.img || '',
          p.sku || '',
          price,
          quantity,
          safe(item.selectedColor, 100)
        ]
      );
    }

    const status = validItems ? 'Pending' : 'Cleared';

    await conn.query(
      `UPDATE cart_sessions
       SET status = ?, subtotal = ?, updated_at = NOW()
       WHERE id = ?`,
      [status, subtotal, cartId]
    );

    await conn.commit();

    return res.json({
      success: true,
      cartId,
      status,
      subtotal
    });
  } catch (error) {
    if (conn) await conn.rollback();
    console.error('Cart sync:', error);

    return res.status(500).json({
      success: false,
      error: 'Unable to sync cart.'
    });
  } finally {
    conn?.release();
  }
};

// =====================================
// CONVERT CART TO LEAD
// =====================================

exports.convertCartToLead = async (req, res) => {
  const cartId = validId(req.params.id);
  if (!cartId) return res.status(400).send('Invalid cart ID.');

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT cs.*, u.name, u.email, u.phone
       FROM cart_sessions cs
       JOIN users u ON u.id = cs.user_id
       WHERE cs.id = ?
       FOR UPDATE`,
      [cartId]
    );

    const cart = rows[0];

    if (!cart) {
      await conn.rollback();
      return res.status(404).send('Cart not found.');
    }

    const [existing] = await conn.query(
      'SELECT id FROM leads WHERE cart_session_id = ?',
      [cartId]
    );

    if (existing.length) {
      await conn.query(
        `UPDATE cart_sessions
         SET status = 'Converted', lead_id = ?
         WHERE id = ?`,
        [existing[0].id, cartId]
      );

      await conn.commit();
      return res.redirect(`/admin/leads/${existing[0].id}`);
    }

    if (cart.status !== 'Pending') {
      await conn.rollback();
      return res.status(409).send('Cart is not pending.');
    }

    const [items] = await conn.query(
      `SELECT product_name, quantity, price, selected_color
       FROM cart_items
       WHERE cart_session_id = ?`,
      [cartId]
    );

    const summary = items.map(item =>
      `${item.product_name} x ${item.quantity}` +
      `${item.selected_color ? ' (' + item.selected_color + ')' : ''}` +
      ` - Rs. ${(Number(item.price) * Number(item.quantity)).toFixed(2)}`
    ).join('\n');

    const requirement =
      `Pending cart value: Rs. ${Number(cart.subtotal).toFixed(2)}\n` +
      `Products:\n${summary || 'No products'}`;

    const [result] = await conn.query(
      `INSERT INTO leads
       (name, phone, email, requirement, source,
        cart_session_id, status)
       VALUES (?, ?, ?, ?, 'Pending Cart', ?, 'New')`,
      [
        cart.name || 'Website Customer',
        cart.phone || '',
        cart.email || '',
        requirement,
        cartId
      ]
    );

    const leadId = result.insertId;

    await conn.query(
      `UPDATE cart_sessions
       SET status = 'Converted', lead_id = ?, updated_at = NOW()
       WHERE id = ?`,
      [leadId, cartId]
    );

    await addActivity(
      conn,
      leadId,
      'Lead created',
      `Converted from Pending Cart #${cartId}.`,
      adminName(req)
    );

    await conn.commit();
    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    if (conn) await conn.rollback();
    console.error('Convert cart:', error);

    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).send('Lead already exists for this cart.');
    }

    return res.status(500).send('Unable to convert cart.');
  } finally {
    conn?.release();
  }
};

// =====================================
// CONTACT ENQUIRY CONVERSION
// =====================================

exports.convertEnquiryToLead = async (req, res) => {
  const enquiryId = validId(req.params.id);
  if (!enquiryId) return res.status(400).send('Invalid enquiry ID.');

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT * FROM contact_messages WHERE id = ? FOR UPDATE',
      [enquiryId]
    );

    const enquiry = rows[0];

    if (!enquiry) {
      await conn.rollback();
      return res.status(404).send('Enquiry not found.');
    }

    const [existing] = await conn.query(
      'SELECT id FROM leads WHERE contact_message_id = ?',
      [enquiryId]
    );

    if (existing.length) {
      await conn.query(
        `UPDATE contact_messages SET status = 'Resolved' WHERE id = ?`,
        [enquiryId]
      );

      await conn.commit();
      return res.redirect(`/admin/leads/${existing[0].id}`);
    }

    if (!enquiry.phone) {
      await conn.rollback();
      return res.status(400).send(
        'Phone number is missing. Add a phone number before conversion.'
      );
    }

    const [result] = await conn.query(
      `INSERT INTO leads
       (name, phone, email, requirement, source,
        contact_message_id, status)
       VALUES (?, ?, ?, ?, 'Website Contact', ?, 'New')`,
      [
        enquiry.name || 'Website Customer',
        enquiry.phone,
        enquiry.email || '',
        enquiry.message || '',
        enquiryId
      ]
    );

    const leadId = result.insertId;

    await conn.query(
      `UPDATE contact_messages
       SET status = 'Resolved',
           admin_note = CONCAT(
             COALESCE(admin_note, ''),
             ' | Converted to Lead #',
             ?
           )
       WHERE id = ?`,
      [leadId, enquiryId]
    );

    await addActivity(
      conn,
      leadId,
      'Lead created',
      `Converted from Contact Enquiry #${enquiryId}. Original message: ${enquiry.message || ''}`,
      adminName(req)
    );

    await conn.commit();
    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    if (conn) await conn.rollback();
    console.error('Convert enquiry:', error);

    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).send('Enquiry already converted.');
    }

    return res.status(500).send('Unable to convert enquiry.');
  } finally {
    conn?.release();
  }
};

// =====================================
// LEADS LIST, SEARCH AND FILTERS
// =====================================

exports.leads = async (req, res) => {
  try {
    const search = safe(req.query.search, 100);
    const status = STATUSES.includes(req.query.status)
      ? req.query.status
      : '';

    let sql = `
      SELECT l.*,
        (SELECT COUNT(*) FROM lead_followups f
         WHERE f.lead_id = l.id
         AND f.status = 'Scheduled'
         AND f.due_at < NOW()) AS overdue_count,
        (SELECT MIN(f.due_at) FROM lead_followups f
         WHERE f.lead_id = l.id
         AND f.status = 'Scheduled') AS next_followup
      FROM leads l
      WHERE 1=1
    `;

    const params = [];

    if (status) {
      sql += ' AND l.status = ?';
      params.push(status);
    }

    if (search) {
      sql += ` AND (
        l.name LIKE ? OR l.phone LIKE ?
        OR l.email LIKE ? OR l.requirement LIKE ?
      )`;
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    sql += ' ORDER BY l.updated_at DESC';

    const [leads] = await db.query(sql, params);

    const [counts] = await db.query(`
      SELECT status, COUNT(*) AS total
      FROM leads GROUP BY status
    `);

    const countMap = {};
    counts.forEach(c => countMap[c.status] = Number(c.total));

    return renderAdmin(res, 'leads', 'leads', {
      leads,
      statuses: STATUSES,
      countMap,
      search,
      selectedStatus: status
    });
  } catch (error) {
    console.error('Leads:', error);
    return res.status(500).send('Unable to load leads.');
  }
};

// =====================================
// MANUAL LEAD
// =====================================

exports.createLead = async (req, res) => {
  const name = safe(req.body.name, 150);
  const phone = safe(req.body.phone, 40);
  const email = safe(req.body.email, 255);
  const requirement = safe(req.body.requirement);

  if (!name || !phone) {
    return res.status(400).send('Name and phone are required.');
  }

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [result] = await conn.query(
      `INSERT INTO leads
       (name, phone, email, requirement, source, status)
       VALUES (?, ?, ?, ?, 'Manual', 'New')`,
      [name, phone, email, requirement]
    );

    await addActivity(
      conn,
      result.insertId,
      'Lead created',
      'Manually created by admin.',
      adminName(req)
    );

    await conn.commit();
    return res.redirect(`/admin/leads/${result.insertId}`);
  } catch (error) {
    if (conn) await conn.rollback();
    console.error(error);
    return res.status(500).send('Unable to create lead.');
  } finally {
    conn?.release();
  }
};

// =====================================
// LEAD DETAILS
// =====================================

exports.leadDetail = async (req, res) => {
  const leadId = validId(req.params.id);
  if (!leadId) return res.status(400).send('Invalid lead ID.');

  try {
    const [rows] = await db.query(
      'SELECT * FROM leads WHERE id = ?',
      [leadId]
    );

    if (!rows.length) return res.status(404).send('Lead not found.');

    const [followups] = await db.query(
      `SELECT * FROM lead_followups
       WHERE lead_id = ?
       ORDER BY due_at DESC, id DESC`,
      [leadId]
    );

    const [activities] = await db.query(
      `SELECT * FROM lead_activities
       WHERE lead_id = ?
       ORDER BY created_at DESC, id DESC`,
      [leadId]
    );

    const [enquiry] = await db.query(
      `SELECT * FROM contact_messages
       WHERE id = ?`,
      [rows[0].contact_message_id || 0]
    );

    return renderAdmin(res, 'lead-detail', 'leads', {
      lead: rows[0],
      followups,
      activities,
      enquiry: enquiry[0] || null,
      statuses: STATUSES
    });
  } catch (error) {
    console.error('Lead detail:', error);
    return res.status(500).send('Unable to load lead.');
  }
};

// =====================================
// UPDATE STATUS
// =====================================

exports.updateLead = async (req, res) => {
  const leadId = validId(req.params.id);
  const status = safe(req.body.status, 30);

  if (!leadId || !STATUSES.includes(status)) {
    return res.status(400).send('Invalid lead or status.');
  }

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT status FROM leads WHERE id = ? FOR UPDATE',
      [leadId]
    );

    if (!rows.length) {
      await conn.rollback();
      return res.status(404).send('Lead not found.');
    }

    const oldStatus = rows[0].status;

    await conn.query(
      'UPDATE leads SET status = ?, updated_at = NOW() WHERE id = ?',
      [status, leadId]
    );

    if (oldStatus !== status) {
      await addActivity(
        conn,
        leadId,
        'Status changed',
        `${oldStatus} → ${status}`,
        adminName(req)
      );
    }

    await conn.commit();
    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    if (conn) await conn.rollback();
    console.error(error);
    return res.status(500).send('Unable to update status.');
  } finally {
    conn?.release();
  }
};

// =====================================
// ADD PRIVATE NOTE / CALL / WHATSAPP
// =====================================

exports.addLeadNote = async (req, res) => {
  const leadId = validId(req.params.id);
  const note = safe(req.body.note);

  if (!leadId || !note) {
    return res.status(400).send('Valid lead and note required.');
  }

  try {
    const [rows] = await db.query(
      'SELECT id FROM leads WHERE id = ?',
      [leadId]
    );

    if (!rows.length) return res.status(404).send('Lead not found.');

    await db.query(
      `INSERT INTO lead_activities
       (lead_id, activity_type, note, created_by)
       VALUES (?, 'Private note', ?, ?)`,
      [leadId, note, adminName(req)]
    );

    await db.query(
      'UPDATE leads SET updated_at = NOW() WHERE id = ?',
      [leadId]
    );

    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    console.error(error);
    return res.status(500).send('Unable to save note.');
  }
};

exports.logCommunication = async (req, res) => {
  const leadId = validId(req.params.id);
  const type = safe(req.body.type, 30);
  const result = safe(req.body.result, 100);
  const note = safe(req.body.note);

  const allowedResults = [
    'Connected', 'Not Answered', 'Busy',
    'Replied', 'No Reply', 'Email Sent',
    'Meeting Completed', 'Other'
  ];

  if (!leadId || !TYPES.includes(type) || !allowedResults.includes(result)) {
    return res.status(400).send('Invalid communication details.');
  }

  try {
    const [rows] = await db.query(
      'SELECT id FROM leads WHERE id = ?',
      [leadId]
    );

    if (!rows.length) return res.status(404).send('Lead not found.');

    await db.query(
      `INSERT INTO lead_activities
       (lead_id, activity_type, note, created_by)
       VALUES (?, ?, ?, ?)`,
      [
        leadId,
        `${type} - ${result}`,
        note || `${type} result: ${result}`,
        adminName(req)
      ]
    );

    await db.query(
      'UPDATE leads SET updated_at = NOW() WHERE id = ?',
      [leadId]
    );

    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    console.error(error);
    return res.status(500).send('Unable to save communication result.');
  }
};

// =====================================
// SCHEDULE FOLLOW-UP
// =====================================

exports.addFollowup = async (req, res) => {
  const leadId = validId(req.params.id);
  const dueAt = safe(req.body.due_at, 30);
  const type = safe(req.body.type, 30);
  const note = safe(req.body.note);

  if (!leadId || !TYPES.includes(type) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dueAt) ||
    Number.isNaN(new Date(dueAt).getTime())) {
    return res.status(400).send('Invalid follow-up details.');
  }

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [leads] = await conn.query(
      'SELECT id FROM leads WHERE id = ? FOR UPDATE',
      [leadId]
    );

    if (!leads.length) {
      await conn.rollback();
      return res.status(404).send('Lead not found.');
    }

    await conn.query(
      `INSERT INTO lead_followups
       (lead_id, due_at, followup_type, note, status, created_by)
       VALUES (?, ?, ?, ?, 'Scheduled', ?)`,
      [
        leadId,
        dueAt.replace('T', ' ') + ':00',
        type,
        note,
        adminName(req)
      ]
    );

    await conn.query(
      `UPDATE leads SET status = 'Follow-up', updated_at = NOW()
       WHERE id = ? AND status NOT IN ('Converted', 'Lost')`,
      [leadId]
    );

    await addActivity(
      conn,
      leadId,
      'Follow-up scheduled',
      `${type} on ${dueAt.replace('T', ' ')}. ${note}`,
      adminName(req)
    );

    await conn.commit();
    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    if (conn) await conn.rollback();
    console.error(error);
    return res.status(500).send('Unable to schedule follow-up.');
  } finally {
    conn?.release();
  }
};

// =====================================
// RESCHEDULE FOLLOW-UP
// =====================================

exports.rescheduleFollowup = async (req, res) => {
  const leadId = validId(req.params.id);
  const followupId = validId(req.params.followupId);
  const dueAt = safe(req.body.due_at, 30);
  const note = safe(req.body.note);

  if (!leadId || !followupId ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dueAt) ||
    Number.isNaN(new Date(dueAt).getTime())) {
    return res.status(400).send('Invalid reschedule details.');
  }

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT * FROM lead_followups
       WHERE id = ? AND lead_id = ? FOR UPDATE`,
      [followupId, leadId]
    );

    if (!rows.length || rows[0].status !== 'Scheduled') {
      await conn.rollback();
      return res.status(404).send('Scheduled follow-up not found.');
    }

    await conn.query(
      `UPDATE lead_followups
       SET due_at = ?, note = ?
       WHERE id = ? AND lead_id = ?`,
      [
        dueAt.replace('T', ' ') + ':00',
        note,
        followupId,
        leadId
      ]
    );

    await addActivity(
      conn,
      leadId,
      'Follow-up rescheduled',
      `New date: ${dueAt.replace('T', ' ')}. ${note}`,
      adminName(req)
    );

    await conn.commit();
    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    if (conn) await conn.rollback();
    console.error(error);
    return res.status(500).send('Unable to reschedule.');
  } finally {
    conn?.release();
  }
};

// =====================================
// COMPLETE FOLLOW-UP
// =====================================

exports.completeFollowup = async (req, res) => {
  const leadId = validId(req.params.id);
  const followupId = validId(req.params.followupId);
  const outcome = safe(req.body.outcome);

  if (!leadId || !followupId) {
    return res.status(400).send('Invalid follow-up.');
  }

  let conn;

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    const [rows] = await conn.query(
      `SELECT * FROM lead_followups
       WHERE id = ? AND lead_id = ? FOR UPDATE`,
      [followupId, leadId]
    );

    if (!rows.length) {
      await conn.rollback();
      return res.status(404).send('Follow-up not found.');
    }

    if (rows[0].status !== 'Completed') {
      await conn.query(
        `UPDATE lead_followups
         SET status = 'Completed',
             outcome = ?,
             completed_at = NOW()
         WHERE id = ?`,
        [outcome, followupId]
      );

      await addActivity(
        conn,
        leadId,
        'Follow-up completed',
        `${rows[0].followup_type}: ${outcome || 'Completed'}`,
        adminName(req)
      );
    }

    await conn.commit();
    return res.redirect(`/admin/leads/${leadId}`);
  } catch (error) {
    if (conn) await conn.rollback();
    console.error(error);
    return res.status(500).send('Unable to complete follow-up.');
  } finally {
    conn?.release();
  }
};

// =====================================
// GLOBAL FOLLOW-UP PAGE
// =====================================

exports.followups = async (req, res) => {
  try {
    const filter = ['today', 'pending', 'overdue', 'upcoming', 'completed']
      .includes(req.query.filter)
      ? req.query.filter
      : 'today';

    
let condition = "f.status = 'Scheduled'";

if (filter === 'pending') {
  condition = "f.status = 'Scheduled'";
} else if (filter === 'today') {
  condition += ' AND DATE(f.due_at) = CURDATE()';
} else if (filter === 'overdue') {
  condition += ' AND f.due_at < NOW()';
} else if (filter === 'upcoming') {
  condition += ' AND DATE(f.due_at) > CURDATE()';
} else if (filter === 'completed') {
  condition = "f.status = 'Completed'";
}


    const [followups] = await db.query(`
      SELECT f.*, l.name AS lead_name, l.phone,
        l.email, l.id AS lead_id,
        CASE
          WHEN f.status = 'Completed' THEN 'completed'
          WHEN DATE(f.due_at) = CURDATE() THEN 'today'
          WHEN f.due_at < NOW() THEN 'overdue'
          ELSE 'upcoming'
        END AS due_group
      FROM lead_followups f
      JOIN leads l ON l.id = f.lead_id
      WHERE ${condition}
      ORDER BY f.due_at ASC
    `);

    const [counts] = await db.query(`
      SELECT
        SUM(status = 'Scheduled' AND DATE(due_at) = CURDATE()) AS today_count,
        SUM(status = 'Scheduled' AND due_at < NOW()) AS overdue_count,
        SUM(status = 'Scheduled' AND DATE(due_at) > CURDATE()) AS upcoming_count,
        SUM(status = 'Completed') AS completed_count
      FROM lead_followups
    `);

    return renderAdmin(res, 'followups', 'followups', {
      followups,
      counts: counts[0],
      filter
    });
  } catch (error) {
    console.error('Follow-ups:', error);
    return res.status(500).send('Unable to load follow-ups.');
  }
};

exports.STATUSES = STATUSES;
