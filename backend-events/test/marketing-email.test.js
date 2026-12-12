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

test('view reminder email shows the event poster and the top events, https images only', async () => {
  const saved = { fetch: global.fetch, key: process.env.RESEND_API_KEY, from: process.env.RESEND_FROM_EMAIL };
  let sent;
  process.env.RESEND_API_KEY = 'test-key';
  process.env.RESEND_FROM_EMAIL = 'hello@valorafrica.co.ke';
  global.fetch = async (url, options) => {
    sent = JSON.parse(options.body);
    return { ok: true, status: 200, async json() { return { id: 'email_2' }; } };
  };
  try {
    await require('../src/reminder-email').sendViewReminder({
      idempotencyKey: 'k', email: 'fan@example.com', displayName: 'Fan', eventTitle: 'JRNI Villa Party', eventSlug: 'jrni-villa-party',
      startsAt: new Date(Date.now() + 3 * 86400000).toISOString(), timezone: 'Africa/Nairobi', venueName: 'Private villa', city: 'Nyeri',
      daysRemaining: 3, publicSiteUrl: 'https://valorafrica.co.ke', unsubscribeUrl: 'https://valorafrica.co.ke/unsubscribe.html?token=t',
      posterUrl: 'https://valor-events-api-odp2.onrender.com/uploads/events/jrni.jpg',
      moreEvents: [
        { id: '1', title: 'Damian <Fest>', url: 'https://valorafrica.co.ke/event.html?slug=damian-fest', posterUrl: 'https://valor-events-api-odp2.onrender.com/uploads/events/d.jpg', startsAt: new Date(Date.now() + 9 * 86400000).toISOString(), timezone: 'Africa/Nairobi', city: 'Nyamarambe', fromPriceKes: 50 },
        { id: '2', title: 'Free Night', url: 'https://valorafrica.co.ke/event.html?slug=free-night', posterUrl: 'http://insecure.example/x.jpg', startsAt: new Date(Date.now() + 5 * 86400000).toISOString(), timezone: 'Africa/Nairobi', city: 'Nairobi', fromPriceKes: 0 }
      ]
    });
    assert.match(sent.html, /<img src="https:\/\/valor-events-api-odp2\.onrender\.com\/uploads\/events\/jrni\.jpg"/);
    assert.match(sent.html, /Top events on Valor Africa/);
    assert.match(sent.html, /Damian &lt;Fest&gt;/);
    assert.match(sent.html, /From KSh 50/);
    assert.match(sent.html, /Free entry/);
    assert.doesNotMatch(sent.html, /insecure\.example/);
    assert.match(sent.text, /Top events on Valor Africa:\n- Damian <Fest>/);
  } finally {
    global.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = saved.key;
    if (saved.from === undefined) delete process.env.RESEND_FROM_EMAIL; else process.env.RESEND_FROM_EMAIL = saved.from;
  }
});
