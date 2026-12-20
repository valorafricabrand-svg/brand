const { emailBrandHeader, emailSender, escapeHtml } = require('./email-brand');

function isConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL);
}

async function sendCode(email, code, purpose, context = {}) {
  if (!isConfigured()) throw new Error('Resend email delivery is not configured.');
  const subject = purpose === 'reset'
    ? 'Reset your Valor Africa password'
    : purpose === 'wallet_link'
      ? 'Confirm your Valor Wallet request'
      : 'Verify your Valor Africa email';
  const message = purpose === 'reset'
    ? `Your Valor Africa password reset code is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email.`
    : purpose === 'wallet_link'
      ? `Your Valor Africa code to link phone ${context.phone} to your wallet is ${code}. It expires in 10 minutes. If you did not request this, you can ignore this email and your wallet will remain unchanged.`
      : `Your Valor Africa verification code is ${code}. It expires in 10 minutes.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#17221e">
    ${emailBrandHeader()}
    <p>${escapeHtml(message)}</p>
  </div>`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: emailSender(),
      to: [email],
      subject,
      html,
      text: message
    }),
    signal: AbortSignal.timeout(12000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.id) {
    throw new Error(body.message || `Resend returned HTTP ${response.status}.`);
  }
}

async function sendWalletCredit(email, context = {}) {
  if (!isConfigured()) throw new Error('Resend email delivery is not configured.');
  const amountKes = Number(context.amountKes);
  const balanceKes = Number(context.balanceKes);
  const creditLabel = context.transactionType === 'refund'
    ? 'refund'
    : context.transactionType === 'discount'
      ? 'discount'
      : 'wallet credit';
  const subject = `Valor Africa wallet ${creditLabel}: KES ${amountKes.toLocaleString('en-KE')} deposited`;
  const message = `A KES ${amountKes.toLocaleString('en-KE')} ${creditLabel} has been deposited into your Valor Africa Wallet. Your new available balance is KES ${balanceKes.toLocaleString('en-KE')}.\n\nReason: ${context.description || 'Wallet credit'}\n\nYou can use this balance to buy event and movie tickets.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#17221e">
    ${emailBrandHeader()}
    <p>A <strong>KES ${escapeHtml(amountKes.toLocaleString('en-KE'))}</strong> ${escapeHtml(creditLabel)} has been deposited into your Valor Africa Wallet.</p>
    <p>Your new available balance is <strong>KES ${escapeHtml(balanceKes.toLocaleString('en-KE'))}</strong>.</p>
    <p><strong>Reason:</strong> ${escapeHtml(context.description || 'Wallet credit')}</p>
    <p>You can use this balance to buy event and movie tickets.</p>
  </div>`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: emailSender(),
      to: [email],
      subject,
      html,
      text: message
    }),
    signal: AbortSignal.timeout(12000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.id) {
    throw new Error(body.message || `Resend returned HTTP ${response.status}.`);
  }
}

async function sendWalletWithdrawal(email, context = {}) {
  if (!isConfigured()) throw new Error('Resend email delivery is not configured.');
  const amountKes = Number(context.amountKes);
  const approved = context.status === 'approved';
  const subject = approved
    ? `Valor Africa withdrawal approved: KES ${amountKes.toLocaleString('en-KE')}`
    : `Valor Africa withdrawal update: KES ${amountKes.toLocaleString('en-KE')}`;
  const message = approved
    ? `Your withdrawal request for KES ${amountKes.toLocaleString('en-KE')} was approved and the funds have been deducted from your wallet.${context.transferReference ? ` Transfer reference: ${context.transferReference}.` : ''}${context.adminNote ? ` Admin note: ${context.adminNote}` : ''}`
    : `Your withdrawal request for KES ${amountKes.toLocaleString('en-KE')} was rejected.${context.adminNote ? ` Admin note: ${context.adminNote}` : ''} The funds remain in your wallet.`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#17221e">
    ${emailBrandHeader()}
    <p><strong>Withdrawal ${approved ? 'approved' : 'rejected'}:</strong> KES ${escapeHtml(amountKes.toLocaleString('en-KE'))}</p>
    ${approved
      ? `<p>The funds have been deducted from your wallet.${context.transferReference ? ` Transfer reference: <strong>${escapeHtml(context.transferReference)}</strong>.` : ''}</p>`
      : '<p>The funds remain in your wallet.</p>'}
    ${context.adminNote ? `<p><strong>Admin note:</strong> ${escapeHtml(context.adminNote)}</p>` : ''}
  </div>`;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ from: emailSender(), to: [email], subject, html, text: message }),
    signal: AbortSignal.timeout(12000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.id) {
    throw new Error(body.message || `Resend returned HTTP ${response.status}.`);
  }
}

module.exports = { isConfigured, sendCode, sendWalletCredit, sendWalletWithdrawal };
