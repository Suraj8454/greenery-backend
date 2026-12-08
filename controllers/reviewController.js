
const crypto = require('crypto');
const db = require('../config/db');

const hashToken = (token) =>
  crypto.createHash('sha256').update(token).digest('hex');

const errorResponse = (res, status, message) =>
  res.status(status).json({ success: false, error: message });

/**
 * Check whether this customer has already reviewed this product.
 * Rule: one review per user + product, regardless of order or channel.
 */
async function hasUserReviewedProduct(connection, userId, productId) {
  const [rows] = await connection.query(
    `SELECT id
     FROM product_reviews
     WHERE user_id = ? AND product_id = ?
     LIMIT 1`,
    [userId, productId]
  );

  return rows.length > 0;
}

/**
 * After successful submission, close every reminder for this user's product.
 * This invalidates all email/WhatsApp links and removes login popup reminders.
 */
async function markProductReviewSubmitted(connection, userId, productId) {
  await connection.query(
    `UPDATE review_reminders rr
     INNER JOIN order_items oi ON oi.id = rr.order_item_id
     SET rr.reminder_status = 'submitted',
         rr.next_reminder_at = NULL,
         rr.dismissed_at = NULL,
         rr.email_token_hash = NULL,
         rr.email_token_expires_at = NULL
     WHERE rr.user_id = ?
       AND oi.product_id = ?`,
    [userId, productId]
  );
}

/**
 * Shared review validation.
 */
function validateReview(body) {
  const rating = Number(body.rating);
  const title = String(body.title || '').trim();
  const review = String(body.review || '').trim();

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { error: 'Please select a rating between 1 and 5.' };
  }

  if (review.length < 5 || review.length > 5000) {
    return { error: 'Review must contain between 5 and 5000 characters.' };
  }

  if (title.length > 180) {
    return { error: 'Review title cannot exceed 180 characters.' };
  }

  return { rating, title, review };
}

/**
 * GET /api/reviews/token/:token
 * Validate email/WhatsApp review link.
 */
exports.getReviewByToken = async (req, res) => {
  try {
    const token = String(req.params.token || '');

    if (!token || token.length > 200) {
      return errorResponse(res, 400, 'Invalid review link.');
    }

    const tokenHash = hashToken(token);

    const [rows] = await db.query(
      `SELECT
         rr.id AS reminder_id,
         rr.user_id,
         rr.order_item_id,
         rr.reminder_status,
         oi.order_id,
         oi.product_id,
         oi.product_name,
         oi.price,
         oi.qty,
         oi.image,
         p.name AS current_product_name,
         p.img AS product_image,
         o.status AS order_status
       FROM review_reminders rr
       INNER JOIN order_items oi ON oi.id = rr.order_item_id
       INNER JOIN orders o ON o.id = oi.order_id
       LEFT JOIN products p ON p.id = oi.product_id
       WHERE rr.email_token_hash = ?
         AND rr.email_token_expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );

    if (!rows.length) {
      return errorResponse(res, 404, 'This review link is invalid or has expired.');
    }

    const item = rows[0];

    if (String(item.order_status).toLowerCase() !== 'delivered') {
      return errorResponse(res, 403, 'You can review this product after delivery.');
    }

    if (item.reminder_status === 'submitted') {
      return errorResponse(res, 409, 'You have already submitted a review for this product.');
    }

    if (item.reminder_status === 'dismissed') {
      return errorResponse(res, 403, 'This review invitation is no longer active.');
    }

    const alreadyReviewed = await hasUserReviewedProduct(
      db,
      item.user_id,
      item.product_id
    );

    if (alreadyReviewed) {
      return errorResponse(res, 409, 'You have already submitted a review for this product.');
    }

    return res.json({
      success: true,
      review: {
        orderItemId: item.order_item_id,
        productId: item.product_id,
        productName: item.current_product_name || item.product_name,
        image: item.product_image || item.image,
        price: item.price,
        quantity: item.qty,
        orderId: item.order_id
      }
    });
  } catch (error) {
    console.error('Get review token error:', error);
    return errorResponse(res, 500, 'Unable to load this review link.');
  }
};

/**
 * GET /api/reviews/product/:productId
 * Public approved reviews.
 */
exports.getProductReviews = async (req, res) => {
  try {
    const productId = Number(req.params.productId);

    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 400, 'Invalid product.');
    }

    const [reviews] = await db.query(
      `SELECT
         r.id,
         r.rating,
         r.title,
         r.review,
         r.created_at,
         u.name AS customer_name
       FROM product_reviews r
       LEFT JOIN users u ON u.id = r.user_id
       WHERE r.product_id = ?
         AND r.status = 'approved'
       ORDER BY r.created_at DESC`,
      [productId]
    );

    const total = reviews.length;
    const average = total
      ? reviews.reduce((sum, item) => sum + Number(item.rating), 0) / total
      : 0;

    const breakdown = [5, 4, 3, 2, 1].map((star) => ({
      star,
      count: reviews.filter((item) => Number(item.rating) === star).length
    }));

    return res.json({
      success: true,
      reviews,
      summary: {
        total,
        average: Number(average.toFixed(1)),
        breakdown
      }
    });
  } catch (error) {
    console.error('Get product reviews error:', error);
    return errorResponse(res, 500, 'Unable to load reviews.');
  }
};

/**
 * GET /api/reviews/product/:productId/mine
 * Requires login. Tells frontend if current customer already reviewed product.
 */
exports.getMyProductReviewStatus = async (req, res) => {
  try {
    const userId = Number(req.user.id);
    const productId = Number(req.params.productId);

    if (!Number.isInteger(productId) || productId <= 0) {
      return errorResponse(res, 400, 'Invalid product.');
    }

    const [rows] = await db.query(
  `SELECT
     pr.id,
     pr.status,
     pr.rating,
     pr.title,
     pr.review,
     pr.created_at
   FROM product_reviews pr
   WHERE pr.user_id = ? AND pr.product_id = ?
   LIMIT 1`,
  [userId, productId]
);

if (rows.length) {
  return res.json({
    success: true,
    alreadyReviewed: true,
    review: rows[0],
    orderItemId: null,
    message: 'You have already submitted a review for this product.'
  });
}

const [eligibleItems] = await db.query(
  `SELECT
     oi.id AS order_item_id,
     oi.order_id
   FROM order_items oi
   INNER JOIN orders o ON o.id = oi.order_id
   WHERE o.user_id = ?
     AND oi.product_id = ?
     AND LOWER(o.status) = 'delivered'
   ORDER BY o.created_at DESC
   LIMIT 1`,
  [userId, productId]
);

return res.json({
  success: true,
  alreadyReviewed: false,
  review: null,
  orderItemId: eligibleItems[0]?.order_item_id || null,
  canReview: eligibleItems.length > 0,
  message: eligibleItems.length
    ? ''
    : 'You can review this product after purchasing and receiving it.'
});
  } catch (error) {
    console.error('My product review status error:', error);
    return errorResponse(res, 500, 'Unable to check review status.');
  }
};

/**
 * GET /api/reviews/reminders/pending
 * Requires login. Login popup reminders.
 */
exports.getPendingReminders = async (req, res) => {
  try {
    const userId = Number(req.user.id);

    const [items] = await db.query(
      `SELECT
         rr.id AS reminder_id,
         rr.order_item_id,
         oi.product_id,
         oi.product_name,
         oi.image,
         oi.price,
         oi.qty,
         o.id AS order_id
       FROM review_reminders rr
       INNER JOIN order_items oi ON oi.id = rr.order_item_id
       INNER JOIN orders o ON o.id = oi.order_id
       WHERE rr.user_id = ?
         AND rr.reminder_status IN ('pending', 'later')
         AND (rr.next_reminder_at IS NULL OR rr.next_reminder_at <= NOW())
         AND LOWER(o.status) = 'delivered'
         AND NOT EXISTS (
           SELECT 1
           FROM product_reviews pr
           WHERE pr.user_id = rr.user_id
             AND pr.product_id = oi.product_id
         )
       ORDER BY o.created_at ASC
       LIMIT 10`,
      [userId]
    );

    return res.json({ success: true, items });
  } catch (error) {
    console.error('Pending review reminders error:', error);
    return errorResponse(res, 500, 'Unable to load reminders.');
  }
};

/**
 * PATCH /api/reviews/reminders/:id
 * action = later | dismissed
 */
exports.updateReminder = async (req, res) => {
  try {
    const userId = Number(req.user.id);
    const reminderId = Number(req.params.id);
    const action = req.body.action;

    if (!Number.isInteger(reminderId) || reminderId <= 0) {
      return errorResponse(res, 400, 'Invalid reminder.');
    }

    if (!['later', 'dismissed'].includes(action)) {
      return errorResponse(res, 400, 'Invalid action.');
    }

    const [result] = await db.query(
      `UPDATE review_reminders
       SET reminder_status = ?,
           next_reminder_at = CASE
             WHEN ? = 'later' THEN DATE_ADD(NOW(), INTERVAL 1 DAY)
             ELSE NULL
           END,
           dismissed_at = CASE
             WHEN ? = 'dismissed' THEN NOW()
             ELSE NULL
           END
       WHERE id = ? AND user_id = ?
         AND reminder_status IN ('pending', 'later')`,
      [action, action, action, reminderId, userId]
    );

    if (!result.affectedRows) {
      return errorResponse(res, 404, 'Reminder not found or no longer active.');
    }

    return res.json({ success: true, message: 'Reminder updated.' });
  } catch (error) {
    console.error('Update reminder error:', error);
    return errorResponse(res, 500, 'Unable to update reminder.');
  }
};

/**
 * Shared transaction-based submission.
 * Used by email token and logged-in popup/product page.
 */
async function createReview({
  userId,
  orderItemId,
  rating,
  title,
  review
}) {
  const connection = await db.getConnection();

  try {
    await connection.beginTransaction();

    const [rows] = await connection.query(
      `SELECT
         oi.id AS order_item_id,
         oi.order_id,
         oi.product_id,
         o.status AS order_status,
         o.user_id
       FROM order_items oi
       INNER JOIN orders o ON o.id = oi.order_id
       WHERE oi.id = ?
         AND o.user_id = ?
       LIMIT 1
       FOR UPDATE`,
      [orderItemId, userId]
    );

    if (!rows.length) {
      const error = new Error('This order item does not belong to your account.');
      error.status = 404;
      throw error;
    }

    const item = rows[0];

    if (String(item.order_status).toLowerCase() !== 'delivered') {
      const error = new Error('Only delivered products can be reviewed.');
      error.status = 403;
      throw error;
    }

    const [existing] = await connection.query(
      `SELECT id
       FROM product_reviews
       WHERE user_id = ? AND product_id = ?
       LIMIT 1`,
      [userId, item.product_id]
    );

    if (existing.length) {
      const error = new Error('You have already submitted a review for this product.');
      error.status = 409;
      throw error;
    }

    await connection.query(
      `INSERT INTO product_reviews
       (order_id, order_item_id, user_id, product_id, rating, title, review, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [
        item.order_id,
        orderItemId,
        userId,
        item.product_id,
        rating,
        title || null,
        review
      ]
    );

    await markProductReviewSubmitted(
      connection,
      userId,
      item.product_id
    );

    await connection.commit();

    return item;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('Review transaction rollback error:', rollbackError);
    }

    if (error.code === 'ER_DUP_ENTRY') {
      error.status = 409;
      error.message = 'You have already submitted a review for this product.';
    }

    throw error;
  } finally {
    connection.release();
  }
}

/**
 * POST /api/reviews/token/:token
 * Email/WhatsApp link submission. Customer must be logged in.
 */
exports.submitReview = async (req, res) => {
  try {
    const token = String(req.params.token || '');
    const userId = Number(req.user.id);
    const validation = validateReview(req.body);

    if (!token || token.length > 200) {
      return errorResponse(res, 400, 'Invalid review link.');
    }

    if (validation.error) {
      return errorResponse(res, 400, validation.error);
    }

    const tokenHash = hashToken(token);
    const [rows] = await db.query(
      `SELECT
         rr.id,
         rr.user_id,
         rr.order_item_id,
         rr.reminder_status,
         oi.product_id,
         rr.email_token_expires_at
       FROM review_reminders rr
       INNER JOIN order_items oi ON oi.id = rr.order_item_id
       WHERE rr.email_token_hash = ?
         AND rr.email_token_expires_at > NOW()
       LIMIT 1`,
      [tokenHash]
    );

    if (!rows.length) {
      return errorResponse(res, 404, 'This review link is invalid or has expired.');
    }

    const reminder = rows[0];

    if (Number(reminder.user_id) !== userId) {
      return errorResponse(res, 403, 'Please log in with the account linked to this order.');
    }

    if (reminder.reminder_status === 'dismissed') {
      return errorResponse(res, 403, 'This review invitation is no longer active.');
    }

    await createReview({
      userId,
      orderItemId: Number(reminder.order_item_id),
      ...validation
    });

    return res.status(201).json({
      success: true,
      message: 'Thank you! Your review has been submitted for approval.'
    });
  } catch (error) {
    if (error.status) {
      return errorResponse(res, error.status, error.message);
    }

    console.error('Email/token review submission error:', error);
    return errorResponse(res, 500, 'Unable to submit your review.');
  }
};

/**
 * POST /api/reviews/order-item/:orderItemId
 * Login popup and product page submission.
 */
exports.submitReviewForOrderItem = async (req, res) => {
  try {
    const userId = Number(req.user.id);
    const orderItemId = Number(req.params.orderItemId);
    const validation = validateReview(req.body);

    if (!Number.isInteger(orderItemId) || orderItemId <= 0) {
      return errorResponse(res, 400, 'Invalid order item.');
    }

    if (validation.error) {
      return errorResponse(res, 400, validation.error);
    }

    await createReview({
      userId,
      orderItemId,
      ...validation
    });

    return res.status(201).json({
      success: true,
      message: 'Thank you! Your review has been submitted for approval.'
    });
  } catch (error) {
    if (error.status) {
      return errorResponse(res, error.status, error.message);
    }

    console.error('Popup/product review submission error:', error);
    return errorResponse(res, 500, 'Unable to submit your review.');
  }
};
