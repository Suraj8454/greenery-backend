
const router = require('express').Router();
const admin = require('../../middleware/adminMiddleware');
const crm = require('../../controllers/crmController');

router.get('/', admin, crm.pendingCarts);
router.post('/:id/convert', admin, crm.convertCartToLead);

module.exports = router;
