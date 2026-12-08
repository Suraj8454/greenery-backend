// const Order = require('../models/orderModel');
// const db = require('../config/db');

// exports.place = async (req, res) => {
//   try {
//     const { items, address, paymentMethod, promoCode } = req.body;
//     if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'Your cart is empty.' });
//     if (!address?.address || !address?.city || !address?.pincode || !address?.phone) return res.status(400).json({ error: 'Complete your delivery address.' });

//     // Rebuild the cart from database prices; never trust price/total sent by the browser.
//     const verifiedItems = [];
//     let subtotal = 0;
//     for (const item of items) {
//       const qty = Math.floor(Number(item.qty));
//       if (!Number.isInteger(qty) || qty < 1 || qty > 100) return res.status(400).json({ error: 'Invalid item quantity.' });
//       const [rows] = await db.query('SELECT id, name, price, img, color_options, stock_quantity, is_active FROM products WHERE id = ? LIMIT 1', [item.id]);
//       if (!rows[0] || Number(rows[0].is_active) !== 1) return res.status(400).json({ error: `Product ${item.id} is no longer available.` });
//       const product = rows[0];
//       if (Number(product.stock_quantity) < qty) return res.status(400).json({ error: `${product.name} has only ${product.stock_quantity} item(s) in stock.` });
//       const price = Number(product.price);
//       let selectedColor = null;
//       if (item.selectedColor || item.colorName) {
//         let options = [];
//         try { options = JSON.parse(product.color_options || '[]'); } catch {}
//         const requestedHex = String(item.selectedColor || '').toLowerCase();
//         const requestedName = String(item.colorName || '').trim().toLowerCase();
//         const normalisedOptions = options.map(c => {
//           if (c && typeof c === 'object') return { name: String(c.name || ''), hex: String(c.hex || '') };
//           const [name, hex] = String(c || '').split(':');
//           return { name: name.trim(), hex: (hex || '').trim() };
//         });
//         const match = normalisedOptions.find(c => (requestedHex && String(c.hex || '').toLowerCase() === requestedHex) || (requestedName && String(c.name || '').trim().toLowerCase() === requestedName));
//         if (!match) return res.status(400).json({ error: `Please select a valid colour for ${product.name}.` });
//         selectedColor = { name: String(match.name || ''), hex: String(match.hex || '') };
//       }
//       subtotal += price * qty;
//       verifiedItems.push({ id: product.id, name: product.name, price, qty, img: product.img, selectedColor });
//     }

//     const [settingRows] = await db.query("SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN ('free_shipping_threshold','shipping_fee')");
//     const settings = Object.fromEntries(settingRows.map(s => [s.setting_key, Number(s.setting_value)]));
//     const freeShippingThreshold = Number.isFinite(settings.free_shipping_threshold) ? settings.free_shipping_threshold : 1999;
//     const shippingFee = Number.isFinite(settings.shipping_fee) ? settings.shipping_fee : 99;
//     const shipping = subtotal >= freeShippingThreshold ? 0 : shippingFee;
//     let discount = 0; let promoId = null;
//     if (promoCode) {
//       const [promos] = await db.query("SELECT * FROM promo_codes WHERE UPPER(code)=? AND is_active=1 AND (expires_at IS NULL OR expires_at > NOW()) AND (usage_limit IS NULL OR used_count < usage_limit) LIMIT 1", [String(promoCode).trim().toUpperCase()]);
//       const promo = promos[0];
//       if (!promo) return res.status(400).json({ error: 'Promo code is invalid or expired.' });
//       if (subtotal < Number(promo.min_order || 0)) return res.status(400).json({ error: `Minimum order value for this code is ₹${promo.min_order}.` });
//       discount = promo.discount_type === 'flat' ? Number(promo.discount_value) : subtotal * Number(promo.discount_value) / 100;
//       if (promo.discount_type === 'percent' && promo.max_discount) discount = Math.min(discount, Number(promo.max_discount));
//       discount = Math.max(0, Math.min(subtotal, Math.round(discount * 100) / 100));
//       promoId = promo.id;
//     }
//     const total = Math.max(0, subtotal + shipping - discount);
//     const orderId = await Order.create(req.user.id, address, paymentMethod || 'cod', subtotal, shipping, total, verifiedItems);
//     await db.query('UPDATE orders SET discount=?, promo_code=?, customer_name=COALESCE(?,customer_name), customer_email=(SELECT email FROM users WHERE id=?) WHERE id=?',[discount,promoCode?String(promoCode).trim().toUpperCase():null,address.name||null,req.user.id,orderId]);
//     if (promoId) await db.query('UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ?', [promoId]);
//     res.status(201).json({ success: true, orderId, subtotal, shipping, discount, total });
//   } catch (err) {
//     if (err.message.startsWith('INSUFFICIENT_STOCK:')) { const [, name, available] = err.message.split(':'); return res.status(400).json({ error: `${name} has only ${available} item(s) in stock.` }); }
//     if (err.message.startsWith('PRODUCT_UNAVAILABLE:')) return res.status(400).json({ error: 'One of the products is no longer available.' });
//     console.error('Place order failed:', err.message);
//     res.status(500).json({ error: 'Unable to place order. Please try again.' });
//   }
// };

// exports.myOrders = async (req, res) => {
//   try { const orders = await Order.findByUser(req.user.id); res.json(orders); }
//   catch (err) { res.status(500).json({ error: 'Unable to load your orders.' }); }
// };



const crypto = require('crypto');
const Razorpay = require('razorpay');
const User = require('../models/userModel');

const Order = require('../models/orderModel');
const db = require('../config/db');

// const razorpay = new Razorpay({
//   key_id: process.env.RAZORPAY_KEY_ID,
//   key_secret: process.env.RAZORPAY_KEY_SECRET
// });

const razorpayKeyId = process.env.RAZORPAY_KEY_ID;
const razorpayKeySecret = process.env.RAZORPAY_KEY_SECRET;

if (!razorpayKeyId || !razorpayKeySecret) {
  console.error('[Razorpay] Missing API credentials.');
}

const razorpay = new Razorpay({
  key_id: razorpayKeyId,
  key_secret: razorpayKeySecret
});

// ========================================
// CALCULATE ORDER FROM DATABASE
// ========================================

async function calculateOrder(req) {
  const { items, address, promoCode } = req.body;

  if (!Array.isArray(items) || !items.length) {
    throw new Error('Your cart is empty.');
  }

  // if (
  //   !address?.address ||
  //   !address?.city ||
  //   !address?.pincode ||
  //   !address?.phone
  // ) {
  //   throw new Error('Complete your delivery address.');
  // }

  if (
  !address?.name?.trim() ||
  !address?.address?.trim() ||
  !address?.city?.trim() ||
  !address?.state?.trim() ||
  !address?.pincode?.trim() ||
  !address?.phone?.trim()
) {
  throw new Error('Please complete all delivery details.');
}

if (!/^[6-9]\d{9}$/.test(String(address.phone))) {
  throw new Error('Enter a valid 10 digit mobile number.');
}

if (!/^\d{6}$/.test(String(address.pincode))) {
  throw new Error('Enter a valid 6 digit pincode.');
}



// Order phone must match the logged-in mobile number.
if (String(address.phone) !== String(req.user.phone)) {
  throw new Error('Delivery mobile number must match your login number.');
}

// Validate customer email for order updates and review invitations.
const customerEmail = String(address.email || '')
  .trim()
  .toLowerCase();

if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
  throw new Error('Please enter a valid email address for delivery updates and product reviews.');
}

address.email = customerEmail;

  const verifiedItems = [];
  let subtotal = 0;

  for (const item of items) {
    const qty = Math.floor(Number(item.qty));

    if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
      throw new Error('Invalid item quantity.');
    }

    const [rows] = await db.query(
      `SELECT
        id,
        name,
        price,
        img,
        color_options,
        stock_quantity,
        is_active
       FROM products
       WHERE id = ?
       LIMIT 1`,
      [item.id]
    );

    const product = rows[0];

    if (!product || Number(product.is_active) !== 1) {
      throw new Error(
        `Product ${item.id} is no longer available.`
      );
    }

    if (Number(product.stock_quantity) < qty) {
      throw new Error(
        `${product.name} has only ${product.stock_quantity} item(s) in stock.`
      );
    }

    const price = Number(product.price);

    let selectedColor = null;

    if (item.selectedColor || item.colorName) {
      let options = [];

      try {
        options = JSON.parse(product.color_options || '[]');
      } catch {
        options = [];
      }

      const requestedHex = String(
        item.selectedColor || ''
      ).toLowerCase();

      const requestedName = String(
        item.colorName || ''
      ).trim().toLowerCase();

      const normalizedOptions = options.map((color) => {
        if (color && typeof color === 'object') {
          return {
            name: String(color.name || ''),
            hex: String(color.hex || '')
          };
        }

        const [name, hex] = String(color || '').split(':');

        return {
          name: name.trim(),
          hex: (hex || '').trim()
        };
      });

      const match = normalizedOptions.find((color) => {
        return (
          (requestedHex &&
            String(color.hex || '').toLowerCase() === requestedHex) ||
          (requestedName &&
            String(color.name || '').trim().toLowerCase() === requestedName)
        );
      });

      if (!match) {
        throw new Error(
          `Please select a valid colour for ${product.name}.`
        );
      }

      selectedColor = {
        name: String(match.name || ''),
        hex: String(match.hex || '')
      };
    }

    subtotal += price * qty;

    verifiedItems.push({
      id: product.id,
      name: product.name,
      price,
      qty,
      img: product.img,
      selectedColor
    });
  }

  // Shipping settings from database.
  const [settingRows] = await db.query(
    `SELECT setting_key, setting_value
     FROM site_settings
     WHERE setting_key IN (
       'free_shipping_threshold',
       'shipping_fee'
     )`
  );

  const settings = Object.fromEntries(
    settingRows.map((setting) => [
      setting.setting_key,
      Number(setting.setting_value)
    ])
  );

  const freeShippingThreshold = Number.isFinite(
    settings.free_shipping_threshold
  )
    ? settings.free_shipping_threshold
    : 1999;

  const shippingFee = Number.isFinite(settings.shipping_fee)
    ? settings.shipping_fee
    : 99;

  const shipping =
    subtotal >= freeShippingThreshold ? 0 : shippingFee;

  // Promo code validation.
  let discount = 0;
  let promoId = null;
  let normalizedPromoCode = null;

  if (promoCode) {
    normalizedPromoCode = String(promoCode)
      .trim()
      .toUpperCase();

    const [promos] = await db.query(
      `SELECT *
       FROM promo_codes
       WHERE UPPER(code) = ?
       AND is_active = 1
       AND (expires_at IS NULL OR expires_at > NOW())
       AND (usage_limit IS NULL OR used_count < usage_limit)
       LIMIT 1`,
      [normalizedPromoCode]
    );

    const promo = promos[0];

    if (!promo) {
      throw new Error('Promo code is invalid or expired.');
    }

    if (subtotal < Number(promo.min_order || 0)) {
      throw new Error(
        `Minimum order value for this code is ₹${promo.min_order}.`
      );
    }

    discount =
      promo.discount_type === 'flat'
        ? Number(promo.discount_value)
        : (subtotal * Number(promo.discount_value)) / 100;

    if (
      promo.discount_type === 'percent' &&
      promo.max_discount
    ) {
      discount = Math.min(
        discount,
        Number(promo.max_discount)
      );
    }

    discount = Math.max(
      0,
      Math.min(
        subtotal,
        Math.round(discount * 100) / 100
      )
    );

    promoId = promo.id;
  }

  const total = Math.max(
    0,
    Math.round((subtotal + shipping - discount) * 100) / 100
  );

  return {
    items: verifiedItems,
    address,
    subtotal,
    shipping,
    discount,
    total,
    promoId,
    promoCode: normalizedPromoCode
  };
}

// ========================================
// SAVE DISCOUNT AND CUSTOMER DETAILS
// ========================================

// async function saveOrderDetails(orderId, userId, data) {
//   await db.query(
//     `UPDATE orders
//      SET discount = ?,
//          promo_code = ?,
//          customer_name = COALESCE(?, customer_name),
//          customer_email = (
//            SELECT email FROM users WHERE id = ?
//          )
//      WHERE id = ?`,
//     [
//       data.discount,
//       data.promoCode,
//       data.address.name || null,
//       userId,
//       orderId
//     ]
//   );
// }

async function saveOrderDetails(orderId, userId, data) {
  await db.query(
    `UPDATE orders
     SET discount = ?,
         promo_code = ?,
         customer_name = ?,
         customer_email = ?,
         state = ?
     WHERE id = ?`,
    [
      data.discount,
      data.promoCode,
      data.address.name.trim(),
      data.address.email,
      data.address.state.trim(),
      orderId
    ]
  );

  // Keep customer name updated in users table.
  await User.updateName(userId, data.address.name.trim());
}

// ========================================
// PROMO USAGE
// ========================================

async function increasePromoUsage(promoId) {
  if (!promoId) return;

  await db.query(
    `UPDATE promo_codes
     SET used_count = used_count + 1
     WHERE id = ?`,
    [promoId]
  );
}

// ========================================
// COD ORDER
// POST /api/orders
// ========================================

exports.place = async (req, res) => {
  try {
    const data = await calculateOrder(req);

    const orderId = await Order.create(
      req.user.id,
      data.address,
      'cod',
      data.subtotal,
      data.shipping,
      data.total,
      data.items,
      'Confirmed',
      'Pending'
    );

    await saveOrderDetails(orderId, req.user.id, data);

    await increasePromoUsage(data.promoId);

    return res.status(201).json({
      success: true,
      orderId,
      paymentMethod: 'cod',
      paymentStatus: 'Pending',
      subtotal: data.subtotal,
      shipping: data.shipping,
      discount: data.discount,
      total: data.total
    });
  } catch (error) {
    console.error('COD order failed:', error.message);

    return res.status(400).json({
      error: error.message || 'Unable to place order.'
    });
  }
};

// ========================================
// CREATE RAZORPAY ORDER
// POST /api/orders/razorpay/create
// ========================================

exports.createRazorpayOrder = async (req, res) => {
  try {
    if (
      !process.env.RAZORPAY_KEY_ID ||
      !process.env.RAZORPAY_KEY_SECRET
    ) {
      return res.status(500).json({
        error: 'Razorpay credentials are not configured.'
      });
    }

    const data = await calculateOrder(req);

    if (data.total <= 0) {
      return res.status(400).json({
        error: 'Payment amount must be greater than zero.'
      });
    }

    // Create order at Razorpay.
    const razorpayOrder = await razorpay.orders.create({
      amount: Math.round(data.total * 100),
      currency: 'INR',
      receipt: `cityscape_${Date.now()}_${req.user.id}`,
      notes: {
        user_id: String(req.user.id)
      }
    });

    // Create local pending order.
    const orderId = await Order.create(
      req.user.id,
      data.address,
      'razorpay',
      data.subtotal,
      data.shipping,
      data.total,
      data.items,
      'Pending',
      'Pending',
      razorpayOrder.id
    );

    await saveOrderDetails(orderId, req.user.id, data);

    return res.status(201).json({
      success: true,
      orderId,
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      key: process.env.RAZORPAY_KEY_ID,
      customer: {
        name: data.address.name || '',
        contact: data.address.phone || ''
      }
    });
  } catch (error) {
    console.error('Razorpay order creation failed:', error.message);

    return res.status(400).json({
      error: error.message || 'Unable to initialize payment.'
    });
  }
};

// ========================================
// VERIFY RAZORPAY PAYMENT
// POST /api/orders/razorpay/verify
// ========================================

exports.verifyRazorpayPayment = async (req, res) => {
  try {
    const {
      orderId,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature
    } = req.body;

    if (
      !orderId ||
      !razorpay_order_id ||
      !razorpay_payment_id ||
      !razorpay_signature
    ) {
      return res.status(400).json({
        error: 'Missing Razorpay payment details.'
      });
    }

    const [rows] = await db.query(
      `SELECT *
       FROM orders
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
      [orderId, req.user.id]
    );

    const order = rows[0];

    if (!order) {
      return res.status(404).json({
        error: 'Order not found.'
      });
    }

    if (order.payment_method !== 'razorpay') {
      return res.status(400).json({
        error: 'This is not a Razorpay order.'
      });
    }

    if (order.payment_status === 'Paid') {
      if (order.razorpay_payment_id !== razorpay_payment_id) {
        return res.status(400).json({
          error: 'This order has already been paid.'
        });
      }

      return res.json({
        success: true,
        orderId: order.id,
        message: 'Payment already verified.'
      });
    }

    if (order.razorpay_order_id !== razorpay_order_id) {
      return res.status(400).json({
        error: 'Razorpay order does not match.'
      });
    }

    // Verify Razorpay signature.
    const expectedSignature = crypto
      .createHmac(
        'sha256',
        process.env.RAZORPAY_KEY_SECRET
      )
      .update(
        `${razorpay_order_id}|${razorpay_payment_id}`
      )
      .digest('hex');

    const receivedBuffer = Buffer.from(
      razorpay_signature,
      'hex'
    );

    const expectedBuffer = Buffer.from(
      expectedSignature,
      'hex'
    );

    if (
      receivedBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(
        receivedBuffer,
        expectedBuffer
      )
    ) {
      return res.status(400).json({
        error: 'Payment signature verification failed.'
      });
    }

    // Fetch payment directly from Razorpay.
    const payment = await razorpay.payments.fetch(
      razorpay_payment_id
    );

    if (
      payment.order_id !== razorpay_order_id ||
      payment.status !== 'captured' ||
      Number(payment.amount) !==
        Math.round(Number(order.total) * 100)
    ) {
      return res.status(400).json({
        error: 'Payment is not captured or amount does not match.'
      });
    }

    // Confirm order and deduct stock transactionally.
    const result = await Order.confirmPayment(
      order.id,
      req.user.id,
      razorpay_payment_id,
      razorpay_order_id
    );

    // Increase promo usage only once.
    if (!result.alreadyPaid && order.promo_code) {
      await db.query(
        `UPDATE promo_codes
         SET used_count = used_count + 1
         WHERE UPPER(code) = ?`,
        [String(order.promo_code).toUpperCase()]
      );
    }

    return res.json({
      success: true,
      orderId: order.id,
      paymentId: razorpay_payment_id,
      paymentStatus: 'Paid',
      message: 'Payment verified successfully.'
    });
  // } catch (error) {
  //   console.error('Razorpay verification failed:', error.message);

  //   if (error.message === 'INSUFFICIENT_STOCK_AFTER_PAYMENT') {
  //     return res.status(409).json({
  //       error: 'Payment received but stock is unavailable. Please contact support for a refund.'
  //     });
  //   }

  //   return res.status(400).json({
  //     error: 'Unable to verify payment. If money was deducted, please contact support.'
  //   });
  // }
  } catch (error) {
  console.error('========== RAZORPAY CREATE ERROR ==========');
  console.error('Full Error:', JSON.stringify(error, null, 2));
  console.error('Message:', error?.message);
  console.error('Description:', error?.error?.description);
  console.error('Code:', error?.error?.code);
  console.error('Status:', error?.statusCode);
  console.error('============================================');

  const message =
    error?.error?.description ||
    error?.message ||
    'Unable to initialize payment. Please try again.';

  return res.status(error?.statusCode || 400).json({
    success: false,
    error: message,
    details: error?.error?.code || null
  });
}
};

// ========================================
// CUSTOMER ORDERS
// GET /api/orders
// ========================================

exports.myOrders = async (req, res) => {
  try {
    const orders = await Order.findByUser(req.user.id);

    return res.json(orders);
  } catch (error) {
    console.error('Load orders failed:', error.message);

    return res.status(500).json({
      error: 'Unable to load your orders.'
    });
  }
};
