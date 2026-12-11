const test = require('node:test');
const assert = require('node:assert/strict');
const { sendNewOrderAlert } = require('../src/shop-order-email');

test('new shop order alert goes to info@ with the order details, safely escaped', async () => {
  const saved = { fetch: global.fetch, key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL, to: process.env.SHOP_ORDER_ALERT_EMAIL };
  let sent;
  process.env.RESEND_API_KEY = 'test-key';
  process.env.RESEND_FROM_EMAIL = 'hello@valorafrica.co.ke';
  delete process.env.SHOP_ORDER_ALERT_EMAIL;
  global.fetch = async (url, options) => {
    sent = { url, options, body: JSON.parse(options.body) };
    return { ok: true, status: 200, async json() { return { id: 'email_1' }; } };
  };
  try {
    await sendNewOrderAlert({
      id: '3f2a9c1e-1111-4222-8333-444455556666', customerName: 'Jane <b>Doe</b>', phone: '+254712345678',
      deliveryAddress: 'Kilimani, Nairobi', amountKes: 9200, paymentMethod: 'mpesa', receipt: 'SHOP123',
      items: [{ name: 'Valor Africa Black Hoodie', size: 'XL', quantity: 2, unitPriceKes: 4500 }, { name: 'Valor Africa Blue Gift Bag', size: '', quantity: 1, unitPriceKes: 200 }]
    }, 'https://admin.valorafrica.co.ke/admin');
    assert.equal(sent.url, 'https://api.resend.com/emails');
    assert.deepEqual(sent.body.to, ['info@valorafrica.co.ke']);
    assert.equal(sent.body.from, 'Valor Africa <hello@valorafrica.co.ke>');
    assert.match(sent.body.subject, /^New shop order 3F2A9C1E · KSh 9,200 · Jane/);
    assert.match(sent.body.text, /2 × Valor Africa Black Hoodie \(size XL\) · KSh 9,000/);
    assert.match(sent.body.text, /M-Pesa \(receipt SHOP123\)/);
    assert.doesNotMatch(sent.body.html, /<b>Doe<\/b>/);
    assert.equal(sent.options.headers['Idempotency-Key'], 'valor-shop-order-alert-3f2a9c1e-1111-4222-8333-444455556666');

    process.env.SHOP_ORDER_ALERT_EMAIL = '';
    sent = undefined;
    await sendNewOrderAlert({ id: 'x', items: [] }, 'https://admin.valorafrica.co.ke/admin');
    assert.equal(sent, undefined, 'an empty SHOP_ORDER_ALERT_EMAIL turns alerts off');
  } finally {
    global.fetch = saved.fetch;
    for (const [name, value] of [['RESEND_API_KEY', saved.key], ['RESEND_FROM_EMAIL', saved.from], ['SHOP_ORDER_ALERT_EMAIL', saved.to]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
