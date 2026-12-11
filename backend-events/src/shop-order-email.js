const { emailBrandHeader, emailSender, escapeHtml } = require('./email-brand');

// Where new paid shop orders are announced. info@ forwards to the owner's Gmail
// (Cloudflare Email Routing). Set SHOP_ORDER_ALERT_EMAIL to change it, or to an empty
// value to stop the alerts.
const DEFAULT_ALERT_EMAIL = 'info@valorafrica.co.ke';

function alertAddress() {
  const configured = process.env.SHOP_ORDER_ALERT_EMAIL;
  return (configured === undefined ? DEFAULT_ALERT_EMAIL : configured).trim();
}

function isConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL && alertAddress());
}

const money = (amount) => `KSh ${Number(amount).toLocaleString('en-KE')}`;

// order: { id, customerName, phone, deliveryAddress, amountKes, paymentMethod, receipt, items: [{ name, size, quantity, unitPriceKes }] }
async function sendNewOrderAlert(order, adminUrl) {
  if (!isConfigured()) return;
  const lines = order.items.map((item) =>
    `${item.quantity} × ${item.name}${item.size ? ` (size ${item.size})` : ''} · ${money(item.unitPriceKes * item.quantity)}`);
  const paidWith = order.paymentMethod === 'wallet'
    ? 'Valor Wallet'
    : `M-Pesa${order.receipt ? ` (receipt ${order.receipt})` : ''}`;
  const reference = order.id.slice(0, 8).toUpperCase();
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#17221e">
      ${emailBrandHeader()}
      <h1 style="color:#087f5b;font-size:22px">New paid shop order · ${money(order.amountKes)}</h1>
      <p style="font-size:15px">Call the customer to arrange free delivery.</p>
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="padding:8px;color:#596a60">Customer</td><td><strong>${escapeHtml(order.customerName)}</strong></td></tr>
        <tr><td style="padding:8px;color:#596a60">Phone</td><td><a href="tel:${escapeHtml(order.phone)}">${escapeHtml(order.phone)}</a></td></tr>
        <tr><td style="padding:8px;color:#596a60">Deliver to</td><td>${escapeHtml(order.deliveryAddress)}</td></tr>
        <tr><td style="padding:8px;color:#596a60;vertical-align:top">Items</td><td>${lines.map(escapeHtml).join('<br>')}</td></tr>
        <tr><td style="padding:8px;color:#596a60">Total</td><td><strong>${money(order.amountKes)}</strong></td></tr>
        <tr><td style="padding:8px;color:#596a60">Paid with</td><td>${escapeHtml(paidWith)}</td></tr>
      </table>
      <p style="margin:24px 0">
        <a href="${escapeHtml(adminUrl)}" style="background:#087f5b;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Open admin orders</a>
      </p>
      <p style="font-size:12px;color:#88938d">Order ${escapeHtml(order.id)}</p>
    </div>`;
  const text = [
    `New paid shop order · ${money(order.amountKes)}`,
    `Customer: ${order.customerName}`,
    `Phone: ${order.phone}`,
    `Deliver to: ${order.deliveryAddress}`,
    'Items:',
    ...lines.map((line) => `  ${line}`),
    `Total: ${money(order.amountKes)}`,
    `Paid with: ${paidWith}`,
    `Admin: ${adminUrl}`,
    `Order ${order.id}`
  ].join('\n');

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `valor-shop-order-alert-${order.id}`
    },
    body: JSON.stringify({
      from: emailSender(),
      to: [alertAddress()],
      subject: `New shop order ${reference} · ${money(order.amountKes)} · ${order.customerName}`,
      html,
      text
    }),
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || `Resend returned HTTP ${response.status}.`);
  }
}

module.exports = { isConfigured, sendNewOrderAlert };
