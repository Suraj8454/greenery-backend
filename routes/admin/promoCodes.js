// const r=require('express').Router(); const admin=require('../../middleware/adminMiddleware'); const c=require('../../controllers/storeController'); r.get('/',admin,c.adminPromos); r.get('/new',admin,c.promoForm); r.get('/:id/edit',admin,c.promoForm); r.post('/',admin,c.createPromo); r.post('/:id/toggle',admin,c.togglePromo); r.post('/:id/delete',admin,c.deletePromo); r.post('/:id/edit',admin,c.updatePromo); r.post('/:id',admin,c.updatePromo); module.exports=r;


const r = require('express').Router();

const admin = require('../../middleware/adminMiddleware');
const c = require('../../controllers/storeController');

// Promo code listing
r.get('/', admin, c.adminPromos);

// Separate create form
r.get('/new', admin, c.promoForm);

// Separate edit form
r.get('/:id/edit', admin, c.promoForm);

// Create promo code
r.post('/', admin, c.createPromo);

// Toggle active/inactive
r.post('/:id/toggle', admin, c.togglePromo);

// Delete promo code
r.post('/:id/delete', admin, c.deletePromo);

// Update promo code
r.post('/:id', admin, c.updatePromo);

module.exports = r;
