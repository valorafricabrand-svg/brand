const LOGO_URL = 'https://valorafrica.co.ke/images/valor-africa-logo-light.png';

function emailBrandHeader() {
  return `<div style="margin:0 0 24px;text-align:center;background-color:#10251f;padding:22px 16px;border-radius:12px">
    <img src="${LOGO_URL}" alt="Valor Africa Events &amp; Tickets" width="200" style="display:block;width:200px;max-width:100%;height:auto;margin:auto;border:0">
  </div>`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Inboxes show the sender's display name. A bare RESEND_FROM_EMAIL such as hello@valorafrica.co.ke
// shows up as "Hello", so add "Valor Africa" unless the setting already names the sender.
function emailSender() {
  const configured = String(process.env.RESEND_FROM_EMAIL || '').trim();
  if (!configured || configured.includes('<')) return configured;
  return `Valor Africa <${configured}>`;
}

module.exports = { emailBrandHeader, emailSender, escapeHtml };
