


const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const User = require('../models/userModel');
const db = require('../config/db');

require('dotenv').config();

const OTP_EXPIRY_MINUTES = Number(
  process.env.OTP_EXPIRY_MINUTES || 5
);

const makeOtpHash = (phone, otp) =>
  crypto
    .createHmac('sha256', process.env.JWT_SECRET)
    .update(`${phone}:${otp}`)
    .digest('hex');

// ========================================
// SEND OTP
// POST /api/auth/send-otp
// ========================================

exports.sendOtp = async (req, res) => {
  try {
    const phone = String(req.body.phone || '').trim();

    if (!/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({
        success: false,
        error: 'Enter a valid 10 digit mobile number.',
      });
    }

    if (
      !process.env.AUTHKEY_API_KEY ||
      !process.env.AUTHKEY_SID ||
      !process.env.JWT_SECRET
    ) {
      return res.status(500).json({
        success: false,
        error: 'OTP service is not configured.',
      });
    }

    // Generate a new random 4-digit OTP.
    const otp = String(
      crypto.randomInt(1000, 10000)
    );

    const params = new URLSearchParams({
      authkey: process.env.AUTHKEY_API_KEY,
      mobile: phone,
      country_code: process.env.AUTHKEY_COUNTRY_CODE || '91',
      sid: process.env.AUTHKEY_SID,
      otp,
    });

    const authKeyUrl =
      `https://api.authkey.io/request?${params.toString()}`;

    const response = await fetch(authKeyUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(15000),
    });

    const responseText = await response.text();

    console.log('[AuthKey] HTTP status:', response.status);
    console.log('[AuthKey] Response:', responseText);

    if (!response.ok) {
      return res.status(502).json({
        success: false,
        error: 'Unable to send OTP. Please try again.',
      });
    }

    // Store OTP only after AuthKey accepts the request.
    const otpHash = makeOtpHash(phone, otp);

    await db.query(
      `INSERT INTO user_otps
       (phone, otp_hash, expires_at, attempts)
       VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE), 0)
       ON DUPLICATE KEY UPDATE
       otp_hash = VALUES(otp_hash),
       expires_at = VALUES(expires_at),
       attempts = 0`,
      [phone, otpHash, OTP_EXPIRY_MINUTES]
    );

    return res.json({
      success: true,
      message: 'OTP sent successfully.',
    });
  } catch (error) {
    console.error('Send OTP error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Unable to send OTP. Please try again.',
    });
  }
};

// ========================================
// VERIFY OTP + AUTO CREATE USER + LOGIN
// POST /api/auth/verify-otp
// ========================================

exports.verifyOtp = async (req, res) => {
  try {
    const phone = String(req.body.phone || '').trim();
    const otp = String(req.body.otp || '').trim();

    if (!/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid mobile number.',
      });
    }

    if (!/^\d{4}$/.test(otp)) {
      return res.status(400).json({
        success: false,
        error: 'Enter a valid 4 digit OTP.',
      });
    }

    const [rows] = await db.query(
      `SELECT *
       FROM user_otps
       WHERE phone = ?
       LIMIT 1`,
      [phone]
    );

    const otpRecord = rows[0];

    if (!otpRecord) {
      return res.status(400).json({
        success: false,
        error: 'Please request OTP first.',
      });
    }

    if (new Date(otpRecord.expires_at).getTime() < Date.now()) {
      await db.query(
        'DELETE FROM user_otps WHERE phone = ?',
        [phone]
      );

      return res.status(400).json({
        success: false,
        error: 'OTP expired. Please request a new OTP.',
      });
    }

    if (Number(otpRecord.attempts) >= 5) {
      await db.query(
        'DELETE FROM user_otps WHERE phone = ?',
        [phone]
      );

      return res.status(429).json({
        success: false,
        error: 'Too many attempts. Please request a new OTP.',
      });
    }

    const expectedHash = makeOtpHash(phone, otp);
    const received = Buffer.from(expectedHash, 'hex');
    const stored = Buffer.from(otpRecord.otp_hash, 'hex');

    const valid =
      received.length === stored.length &&
      crypto.timingSafeEqual(received, stored);

    if (!valid) {
      await db.query(
        `UPDATE user_otps
         SET attempts = attempts + 1
         WHERE phone = ?`,
        [phone]
      );

      return res.status(400).json({
        success: false,
        error: 'Incorrect OTP.',
      });
    }

    // OTP is single-use.
    await db.query(
      'DELETE FROM user_otps WHERE phone = ?',
      [phone]
    );

    // Existing account returns; new phone creates a customer.
    const user = await User.findOrCreateByPhone(phone);

    const token = jwt.sign(
      {
        id: user.id,
        phone: user.phone,
        role: 'user',
      },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    return res.json({
      success: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
      message: 'Login successful.',
    });
  } catch (error) {
    console.error('Verify OTP error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Unable to verify OTP.',
    });
  }
};

// ========================================
// CURRENT USER
// GET /api/auth/me
// ========================================

exports.me = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found.',
      });
    }

    return res.json({
      success: true,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
    });
  } catch (error) {
    console.error('Get user error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Unable to load user.',
    });
  }
};
