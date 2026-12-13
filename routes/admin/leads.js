
const router = require('express').Router();
const admin = require('../../middleware/adminMiddleware');
const crm = require('../../controllers/crmController');

router.get('/', admin, crm.leads);
router.post('/', admin, crm.createLead);

router.post('/from-enquiry/:id', admin, crm.convertEnquiryToLead);

router.get('/followups/today', admin, crm.followups);

router.get('/:id', admin, crm.leadDetail);
router.post('/:id/status', admin, crm.updateLead);
router.post('/:id/notes', admin, crm.addLeadNote);

router.post('/:id/activity', admin, crm.logCommunication);

router.post('/:id/followups', admin, crm.addFollowup);

router.post(
  '/:id/followups/:followupId/complete',
  admin,
  crm.completeFollowup
);

router.post(
  '/:id/followups/:followupId/reschedule',
  admin,
  crm.rescheduleFollowup
);

module.exports = router;
