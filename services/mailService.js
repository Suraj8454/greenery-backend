const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: String(process.env.SMTP_SECURE) === 'true',
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

const sendMail = async ({ to, subject, html, text }) => {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    throw new Error('SMTP email configuration is missing.');
  }

  return transporter.sendMail({
    from: `"${process.env.MAIL_FROM_NAME || 'Cityscape Greenery'}" <${process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER}>`,
    to,
    subject,
    html,
    text,
  });
};

const verifyMailer = async () => {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    throw new Error('SMTP email configuration is missing.');
  }

  await transporter.verify();
};

module.exports = { sendMail ,verifyMailer };