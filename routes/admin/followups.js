
const router = require('express').Router();
const admin = require('../../middleware/adminMiddleware');
const crm = require('../../controllers/crmController');

router.get('/', admin, crm.followups);

module.exports = router;
