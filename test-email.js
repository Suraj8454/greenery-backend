
require('dotenv').config();

const { sendMail, verifyMailer } = require('./services/mailService');

async function testEmail() {
  try {
    await verifyMailer();
    console.log('Gmail SMTP connected successfully!');

    await sendMail({
      to: process.env.SMTP_USER,
      subject: 'Cityscape Greenery - SMTP Test',
      text: 'Your Gmail SMTP configuration is working!',
      html: '<h2>Cityscape Greenery</h2><p>Gmail SMTP is working successfully!</p>',
    });

    console.log('Test email sent successfully!');
  } catch (error) {
    console.error('Email test failed:', error.message);
  }
}

testEmail();
