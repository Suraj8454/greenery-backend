// const router = require('express').Router();
// const c = require('../../controllers/orderController');
// const auth = require('../../middleware/authMiddleware');

// router.post('/', auth, c.place);
// router.get('/', auth, c.myOrders);

// module.exports = router;



const router = require('express').Router();

const controller = require('../../controllers/orderController');
const auth = require('../../middleware/authMiddleware');

// Customer orders
router.post('/', auth, controller.place);
router.get('/', auth, controller.myOrders);

// Razorpay
router.post(
  '/razorpay/create',
  auth,
  controller.createRazorpayOrder
);

router.post(
  '/razorpay/verify',
  auth,
  controller.verifyRazorpayPayment
);

module.exports = router;
