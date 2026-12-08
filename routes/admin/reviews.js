
const router = require('express').Router();
const crypto = require('crypto');
const path = require('path');
const ejs = require('ejs');

const admin = require('../../middleware/adminMiddleware');
const db = require('../../config/db');
const { sendMail } = require('../../services/mailService');

const hashToken = (token) =>
  crypto.createHash('sha256').update(token).digest('hex');

async function render(res, view, page, data) {
  const body = await ejs.renderFile(
    path.join(__dirname, '../../views/admin', `${view}.ejs`),
    data
  );

  return res.render('layouts/admin', { page, body });
}

function getFrontendUrl() {
  const base = (process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');

  if (!/^https?:\/\/[^/\s]+$/i.test(base)) {
    throw new Error('Invalid FRONTEND_URL in .env');
  }

  return base;
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);
}

async function getOrderItemForInvitation(orderItemId) {
  const [rows] = await db.query(
    `SELECT
       oi.id AS order_item_id,
       oi.order_id,
       oi.product_id,
       oi.product_name,
       o.user_id,
       o.status AS order_status,
       COALESCE(o.customer_name, u.name) AS customer_name,
       COALESCE(o.customer_email, u.email) AS customer_email,
       COALESCE(o.phone, u.phone) AS customer_phone,
       rr.id AS reminder_id
     FROM order_items oi
     INNER JOIN orders o ON o.id = oi.order_id
     LEFT JOIN users u ON u.id = o.user_id
     LEFT JOIN review_reminders rr
       ON rr.order_item_id = oi.id AND rr.user_id = o.user_id
     WHERE oi.id = ?
     LIMIT 1`,
    [orderItemId]
  );

  return rows[0] || null;
}

async function ensureReminder(item) {
  if (!item.user_id) {
    throw new Error('This order is not linked to a customer account.');
  }

  if (!item.reminder_id) {
    await db.query(
      `INSERT IGNORE INTO review_reminders
       (order_item_id, user_id, reminder_status)
       VALUES (?, ?, 'pending')`,
      [item.order_item_id, item.user_id]
    );
  }

  const [rows] = await db.query(
    `SELECT id
     FROM review_reminders
     WHERE order_item_id = ? AND user_id = ?
     LIMIT 1`,
    [item.order_item_id, item.user_id]
  );

  if (!rows.length) {
    throw new Error('Unable to create review reminder.');
  }

  return rows[0].id;
}

async function checkAlreadyReviewed(userId, productId) {
  const [rows] = await db.query(
    `SELECT id
     FROM product_reviews
     WHERE user_id = ? AND product_id = ?
     LIMIT 1`,
    [userId, productId]
  );

  return rows.length > 0;
}

async function createShareToken(item, reminderId) {
  const token = crypto.randomBytes(32).toString('hex');

  await db.query(
    `UPDATE review_reminders
     SET reminder_status = 'pending',
         next_reminder_at = NULL,
         dismissed_at = NULL,
         email_token_hash = ?,
         email_token_expires_at = DATE_ADD(NOW(), INTERVAL 30 DAY)
     WHERE id = ?`,
    [hashToken(token), reminderId]
  );

  return `${getFrontendUrl()}/review/${token}`;
}

// Reviews table + invitation list.
router.get('/', admin, async (req, res) => {
  try {
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitOptions = [10, 25, 50];
    const limit = limitOptions.includes(Number(req.query.limit))
      ? Number(req.query.limit)
      : 10;

    const status = ['pending', 'approved', 'rejected'].includes(req.query.status)
      ? req.query.status
      : '';

    const search = String(req.query.search || '').trim();

    const conditions = [];
    const params = [];

    if (status) {
      conditions.push('r.status = ?');
      params.push(status);
    }

    if (search) {
      conditions.push(`(
        u.name LIKE ? OR
        u.email LIKE ? OR
        p.name LIKE ? OR
        r.review LIKE ? OR
        r.title LIKE ?
      )`);

      const term = `%${search}%`;
      params.push(term, term, term, term, term);
    }

    const where = conditions.length
      ? `WHERE ${conditions.join(' AND ')}`
      : '';

    const [[countRow]] = await db.query(
      `SELECT COUNT(*) AS total
       FROM product_reviews r
       LEFT JOIN users u ON u.id = r.user_id
       LEFT JOIN products p ON p.id = r.product_id
       ${where}`,
      params
    );

    const total = Number(countRow.total || 0);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * limit;

    const [reviews] = await db.query(
      `SELECT
         r.id,
         r.order_id,
         r.order_item_id,
         r.user_id,
         r.product_id,
         r.rating,
         r.title,
         r.review,
         r.status,
         r.created_at,
         u.name AS customer_name,
         u.email AS customer_email,
         u.phone AS customer_phone,
         p.name AS product_name
       FROM product_reviews r
       LEFT JOIN users u ON u.id = r.user_id
       LEFT JOIN products p ON p.id = r.product_id
       ${where}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const [counts] = await db.query(`
      SELECT
        COUNT(*) AS total,
        COALESCE(SUM(status = 'pending'), 0) AS pending,
        COALESCE(SUM(status = 'approved'), 0) AS approved,
        COALESCE(SUM(status = 'rejected'), 0) AS rejected
      FROM product_reviews
    `);

    const [invitations] = await db.query(`
      SELECT
        oi.id AS order_item_id,
        oi.order_id,
        oi.product_id,
        oi.product_name,
        o.created_at AS order_date,
        COALESCE(o.customer_name, u.name) AS customer_name,
        COALESCE(o.customer_email, u.email) AS customer_email,
        COALESCE(o.phone, u.phone) AS customer_phone,
        rr.reminder_status,
        rr.email_sent_at
      FROM orders o
      INNER JOIN order_items oi ON oi.order_id = o.id
      LEFT JOIN users u ON u.id = o.user_id
      LEFT JOIN review_reminders rr
        ON rr.order_item_id = oi.id AND rr.user_id = o.user_id
      WHERE LOWER(o.status) = 'delivered'
        AND o.user_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM product_reviews pr
          WHERE pr.user_id = o.user_id
            AND pr.product_id = oi.product_id
        )
      ORDER BY o.created_at DESC
      LIMIT 100
    `);

    return render(res, 'reviews', 'reviews', {
      reviews,
      invitations,
      counts: counts[0],
      pagination: { page, limit, total, totalPages },
      filters: { status, search },
      query: req.query,
      share: req.query.share || '',
      phone: req.query.phone || '',
      name: req.query.name || '',
      product: req.query.product || ''
    });
  } catch (error) {
    console.error('Admin reviews page error:', error);
    return res.status(500).send('Unable to load reviews.');
  }
});

// Generate a WhatsApp/copy review link.
router.post('/share/:orderItemId', admin, async (req, res) => {
  try {
    const orderItemId = Number(req.params.orderItemId);

    if (!Number.isInteger(orderItemId) || orderItemId <= 0) {
      return res.status(400).send('Invalid order item.');
    }

    const item = await getOrderItemForInvitation(orderItemId);

    if (!item) return res.status(404).send('Order item not found.');

    if (String(item.order_status).toLowerCase() !== 'delivered') {
      return res.status(400).send('Review link is available after delivery.');
    }

    if (await checkAlreadyReviewed(item.user_id, item.product_id)) {
      return res.redirect('/admin/reviews?message=already-reviewed');
    }

    const reminderId = await ensureReminder(item);
    const reviewUrl = await createShareToken(item, reminderId);

    const params = new URLSearchParams({
      share: reviewUrl,
      phone: item.customer_phone || '',
      name: item.customer_name || '',
      product: item.product_name || ''
    });

    return res.redirect(`/admin/reviews?${params.toString()}`);
  } catch (error) {
    console.error('Review share link error:', error);
    return res.status(500).send(error.message || 'Unable to generate review link.');
  }
});

// Send/re-send invitation email manually.
router.post('/email/:orderItemId', admin, async (req, res) => {
  try {
    const orderItemId = Number(req.params.orderItemId);

    if (!Number.isInteger(orderItemId) || orderItemId <= 0) {
      return res.status(400).send('Invalid order item.');
    }

    const item = await getOrderItemForInvitation(orderItemId);

    if (!item) return res.status(404).send('Order item not found.');

    if (String(item.order_status).toLowerCase() !== 'delivered') {
      return res.status(400).send('Order is not delivered.');
    }

    if (!item.customer_email) {
      return res.status(400).send('Customer email is not available.');
    }

    if (await checkAlreadyReviewed(item.user_id, item.product_id)) {
      return res.redirect('/admin/reviews?message=already-reviewed');
    }

    const reminderId = await ensureReminder(item);
    const reviewUrl = await createShareToken(item, reminderId);

    await sendMail({
      to: item.customer_email,
      subject: `Share your review for ${item.product_name}`,
      text: `Hello ${item.customer_name || 'Customer'}, please review ${item.product_name}: ${reviewUrl}`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:28px;color:#26352c">
          <h2 style="color:#1a3c2e">Cityscape Greenery</h2>
          <p>Hello ${escapeHtml(item.customer_name || 'Customer')},</p>
          <p>We would love to hear your experience with <b>${escapeHtml(item.product_name)}</b>.</p>
          <a href="${reviewUrl}" style="display:inline-block;background:#1a3c2e;color:#fff;padding:14px 22px;text-decoration:none;border-radius:8px">
            Write a Review
          </a>
          <p style="margin-top:24px;font-size:12px;color:#68756c">This link is valid for 30 days.</p>
        </div>
      `
    });

    await db.query(
      `UPDATE review_reminders SET email_sent_at = NOW() WHERE id = ?`,
      [reminderId]
    );

    return res.redirect('/admin/reviews?message=email-sent');
  } catch (error) {
    console.error('Admin review email error:', error);
    return res.status(500).send('Unable to send review email.');
  }
});

// Approve or reject. No customer email is sent.
router.post('/:id/status', admin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const status = req.body.status;

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).send('Invalid review ID.');
    }

    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).send('Invalid review status.');
    }

    const [result] = await db.query(
      `UPDATE product_reviews
       SET status = ?
       WHERE id = ?`,
      [status, id]
    );

    if (!result.affectedRows) {
      return res.status(404).send('Review not found.');
    }

    return res.redirect('/admin/reviews?message=updated');
  } catch (error) {
    console.error('Review status update error:', error);
    return res.status(500).send('Unable to update review.');
  }
});

// Delete review. No customer email is sent.
router.post('/:id/delete', admin, async (req, res) => {
  try {
    const id = Number(req.params.id);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).send('Invalid review ID.');
    }

    const [result] = await db.query(
      'DELETE FROM product_reviews WHERE id = ?',
      [id]
    );

    if (!result.affectedRows) {
      return res.status(404).send('Review not found.');
    }

    return res.redirect('/admin/reviews?message=deleted');
  } catch (error) {
    console.error('Delete review error:', error);
    return res.status(500).send('Unable to delete review.');
  }
});

module.exports = router;
