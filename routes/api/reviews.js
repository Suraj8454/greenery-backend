
// const router = require('express').Router();

// const controller = require('../../controllers/reviewController');
// const auth = require('../../middleware/authMiddleware');

// // Email link can be checked without login.
// router.get('/token/:token', controller.getReviewByToken);

// // Review submission requires customer login.
// router.post('/token/:token', auth, controller.submitReview);

// module.exports = router;





const router = require('express').Router();

const controller = require('../../controllers/reviewController');
const auth = require('../../middleware/authMiddleware');

// Public approved reviews.
router.get('/product/:productId', controller.getProductReviews);

// Logged-in customer review status.
router.get('/product/:productId/mine', auth, controller.getMyProductReviewStatus);

// Login popup reminders.
router.get('/reminders/pending', auth, controller.getPendingReminders);
router.patch('/reminders/:id', auth, controller.updateReminder);

// Email / WhatsApp review link.
router.get('/token/:token', controller.getReviewByToken);
router.post('/token/:token', auth, controller.submitReview);

// Login popup / product page submission.
router.post('/order-item/:orderItemId', auth, controller.submitReviewForOrderItem);

module.exports = router;


