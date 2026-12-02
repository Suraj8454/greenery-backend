// const r=require('express').Router(); const admin=require('../../middleware/adminMiddleware'); const c=require('../../controllers/storeController'); r.get('/',admin,c.adminPromos); r.get('/new',admin,c.promoForm); r.get('/:id/edit',admin,c.promoForm); r.post('/',admin,c.createPromo); r.post('/:id/toggle',admin,c.togglePromo); r.post('/:id/delete',admin,c.deletePromo); r.post('/:id/edit',admin,c.updatePromo); r.post('/:id',admin,c.updatePromo); module.exports=r;

const r = require('express').Router();
const admin = require('../../middleware/adminMiddleware');
const c = require('../../controllers/storeController');

r.get('/', admin, c.adminPromos);
r.get('/new', admin, c.promoForm);
r.get('/:id/edit', admin, c.promoForm);

// Debug middleware
r.post('/', admin, (req, res, next) => {
  console.log("PROMO POST HIT");
  console.log("CONTENT TYPE:", req.headers['content-type']);
  console.log("BODY:", req.body);
  next();
}, c.createPromo);

r.post('/:id/toggle', admin, c.togglePromo);
r.post('/:id/delete', admin, c.deletePromo);
r.post('/:id/edit', admin, c.updatePromo);
r.post('/:id', admin, c.updatePromo);

module.exports = r;