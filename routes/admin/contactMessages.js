// const r=require('express').Router(); const admin=require('../../middleware/adminMiddleware'); const c=require('../../controllers/storeController'); r.get('/',admin,c.contactMessages); r.post('/:id/status',admin,c.updateContactMessage); r.post('/:id/delete',admin,c.deleteContactMessage); module.exports=r;



const router = require('express').Router();
const admin = require('../../middleware/adminMiddleware');
const store = require('../../controllers/storeController');
const crm = require('../../controllers/crmController');

router.get('/', admin, store.contactMessages);

// Keep this route before /:id/status.
router.post('/:id/convert', admin, crm.convertEnquiryToLead);

router.post('/:id/status', admin, store.updateContactMessage);
router.post('/:id/delete', admin, store.deleteContactMessage);

module.exports = router;
