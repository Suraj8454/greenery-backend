const router = require('express').Router();

const auth = require('../../middleware/authMiddleware');
const crm = require('../../controllers/crmController');

// Customer cart sync
router.post('/sync', auth, crm.syncCart);

module.exports = router;