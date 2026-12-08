const router=require('express').Router();
const { createDeliveryReviewRequests } = require('../../services/reviewService');
 const admin=require('../../middleware/adminMiddleware'); 
 const db=require('../../config/db'); const ejs=require('ejs'); const path=require('path'); const Order=require('../../models/orderModel');
async function render(res,view,page,data){const body=await ejs.renderFile(path.join(__dirname,'../../views/admin',view+'.ejs'),data);return res.render('layouts/admin',{page,body});}
router.get('/',admin,async(_req,res)=>{const orders=await Order.findAll();return render(res,'orders','orders',{orders});});
router.get('/:id/invoice.pdf',admin,async(req,res)=>{try{const [rows]=await db.query(`SELECT o.*,COALESCE(o.customer_name,u.name) AS customer_name,COALESCE(o.customer_email,u.email) AS user_email,COALESCE(o.phone,u.phone) AS user_phone FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.id=?`,[req.params.id]);if(!rows.length)return res.status(404).send('Order not found');const order=rows[0];const [items]=await db.query('SELECT * FROM order_items WHERE order_id=?',[order.id]);const [settings]=await db.query("SELECT setting_key,setting_value FROM site_settings WHERE setting_key IN ('brand_name','brand_tagline','contact_email','mobile_number','address','primary_color','accent_color')");const store=Object.fromEntries(settings.map(x=>[x.setting_key,x.setting_value]));const {buildInvoicePdf}=require('../../utils/invoicePdf');const pdf=buildInvoicePdf(order,items,store);res.setHeader('Content-Type','application/pdf');res.setHeader('Content-Disposition',`attachment; filename=\"Cityscape-Invoice-CG-${String(order.id).padStart(6,'0')}.pdf\"`);res.setHeader('Content-Length',pdf.length);res.end(pdf);}catch(e){console.error('Invoice generation failed:',e);res.status(500).send('Unable to generate invoice PDF.');}});
router.get('/:id',admin,async(req,res)=>{const [rows]=await db.query(`SELECT o.*,COALESCE(o.customer_name,u.name) AS customer_name,COALESCE(o.customer_email,u.email) AS user_email,COALESCE(o.phone,u.phone) AS user_phone FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.id=?`,[req.params.id]);if(!rows.length)return res.status(404).send('Order not found');const order=rows[0];const [items]=await db.query('SELECT * FROM order_items WHERE order_id=?',[order.id]);const [timeline]=await db.query('SELECT * FROM order_timeline WHERE order_id=? ORDER BY created_at ASC',[order.id]);return render(res,'order-detail','orders',{order,items,timeline,querySaved:req.query.saved==='1'});});
// router.post('/:id/status',admin,async(req,res)=>{const allowed=['Confirmed','Processing','Packed','Shipped','Out for Delivery','Delivered','Cancelled'];const status=allowed.includes(req.body.status)?req.body.status:'Confirmed';const expected=req.body.expected_delivery_date||null;const payment=req.body.payment_status||'Pending';const note=String(req.body.note||'').slice(0,500);await db.query('UPDATE orders SET status=?, expected_delivery_date=?, payment_status=? WHERE id=?',[status,expected,payment,req.params.id]);await db.query('INSERT INTO order_timeline(order_id,status,note) VALUES(?,?,?)',[req.params.id,status,note]);return res.redirect('/admin/orders/'+req.params.id+'?saved=1');});
router.post('/:id/status', admin, async (req, res) => {
  try {
    const allowed = [
      'Confirmed',
      'Processing',
      'Packed',
      'Shipped',
      'Out for Delivery',
      'Delivered',
      'Cancelled'
    ];

    const status = allowed.includes(req.body.status)
      ? req.body.status
      : 'Confirmed';

    const expected = req.body.expected_delivery_date || null;
    const payment = req.body.payment_status || 'Pending';
    const note = String(req.body.note || '').slice(0, 500);

    const [existingRows] = await db.query(
      'SELECT status FROM orders WHERE id = ? LIMIT 1',
      [req.params.id]
    );

    if (!existingRows.length) {
      return res.status(404).send('Order not found');
    }

    const previousStatus = existingRows[0].status;

    await db.query(
      `UPDATE orders
       SET status = ?,
           expected_delivery_date = ?,
           payment_status = ?
       WHERE id = ?`,
      [status, expected, payment, req.params.id]
    );

    await db.query(
      'INSERT INTO order_timeline(order_id,status,note) VALUES(?,?,?)',
      [req.params.id, status, note]
    );

    // Send review invitation only when status changes to Delivered.
    if (status === 'Delivered' && previousStatus !== 'Delivered') {
      await createDeliveryReviewRequests(req.params.id);
    }

    return res.redirect('/admin/orders/' + req.params.id + '?saved=1');
  } catch (error) {
    console.error('Order status update failed:', error);
    return res.status(500).send('Unable to update order status.');
  }
});
module.exports=router;
