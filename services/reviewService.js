
const crypto = require('crypto');
const db = require('../config/db');
const { sendMail } = require('./mailService');

const hashToken = (token) =>
  crypto.createHash('sha256').update(token).digest('hex');

const escapeHtml = (value) =>
  String(value || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[char]);

function getFrontendUrl() {
  const base = (process.env.FRONTEND_URL || '').trim().replace(/\/+$/, '');

  if (!/^https?:\/\/[^/\s]+$/i.test(base)) {
    throw new Error(`Invalid FRONTEND_URL: "${base}"`);
  }

  return base;
}

const createDeliveryReviewRequests = async (orderId) => {
  const [rows] = await db.query(
    `SELECT
       o.id AS order_id,
       o.user_id,
       o.customer_name,
       o.customer_email,
       oi.id AS order_item_id,
       oi.product_id,
       oi.product_name
     FROM orders o
     INNER JOIN order_items oi ON oi.order_id = o.id
     WHERE o.id = ?
       AND LOWER(o.status) = 'delivered'
       AND o.user_id IS NOT NULL`,
    [orderId]
  );

  const frontendUrl = getFrontendUrl();

  for (const item of rows) {
    // One reminder per order item.
    await db.query(
      `INSERT IGNORE INTO review_reminders
       (order_item_id, user_id, reminder_status)
       VALUES (?, ?, 'pending')`,
      [item.order_item_id, item.user_id]
    );

    // If customer already reviewed this product in any order,
    // close all reminders and do not send another invitation.
    const [existingReviews] = await db.query(
      `SELECT id
       FROM product_reviews
       WHERE user_id = ? AND product_id = ?
       LIMIT 1`,
      [item.user_id, item.product_id]
    );

    if (existingReviews.length) {
      await db.query(
        `UPDATE review_reminders rr
         INNER JOIN order_items oi ON oi.id = rr.order_item_id
         SET rr.reminder_status = 'submitted',
             rr.next_reminder_at = NULL,
             rr.email_token_hash = NULL,
             rr.email_token_expires_at = NULL
         WHERE rr.user_id = ? AND oi.product_id = ?`,
        [item.user_id, item.product_id]
      );
      continue;
    }

    const [reminders] = await db.query(
      `SELECT *
       FROM review_reminders
       WHERE order_item_id = ? AND user_id = ?
       LIMIT 1`,
      [item.order_item_id, item.user_id]
    );

    const reminder = reminders[0];

    if (
      !reminder ||
      reminder.email_sent_at ||
      ['submitted', 'dismissed'].includes(reminder.reminder_status)
    ) {
      continue;
    }

    // If email address is missing, reminder remains available in login popup.
    if (!item.customer_email) continue;

    const token = crypto.randomBytes(32).toString('hex');
    const reviewUrl = `${frontendUrl}/review/${token}`;

    await db.query(
      `UPDATE review_reminders
       SET email_token_hash = ?,
           email_token_expires_at = DATE_ADD(NOW(), INTERVAL 30 DAY),
           email_sent_at = NOW()
       WHERE id = ?`,
      [hashToken(token), reminder.id]
    );

    try {
      await sendMail({
        to: item.customer_email,
        subject: `How was your ${item.product_name}? Share your review`,
        text: `Your order has been delivered. Review ${item.product_name}: ${reviewUrl}`,
        html: `
          <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:28px;color:#26352c">
            <h2 style="color:#1a3c2e">Thank you for shopping with Cityscape Greenery Pvt Ltd!</h2>
            <p>Hello ${escapeHtml(item.customer_name || 'Customer')},</p>
            <p>Your order has been delivered. We would love to know what you think about:</p>
            <h3>${escapeHtml(item.product_name)}</h3>
            <a href="${reviewUrl}" style="display:inline-block;background:#1a3c2e;color:#fff;padding:14px 22px;text-decoration:none;border-radius:8px">
              Write a Review
            </a>
            <p style="margin-top:24px;font-size:12px;color:#68756c">
              This review link is valid for 30 days. Please log in using your registered account before submitting.
            </p>
          </div>
        `
      });
    } catch (error) {
      await db.query(
        `UPDATE review_reminders
         SET email_sent_at = NULL
         WHERE id = ?`,
        [reminder.id]
      );

      console.error('Review email failed:', error.message);
    }
  }
};

module.exports = { createDeliveryReviewRequests };
