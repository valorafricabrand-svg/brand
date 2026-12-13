const { emailBrandHeader, emailSender } = require('./email-brand');

function isConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatEventDate(value, timezone) {
  return new Intl.DateTimeFormat('en-KE', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: timezone
  }).format(new Date(value));
}

function daysLabel(daysRemaining) {
  if (daysRemaining <= 0) return 'today';
  if (daysRemaining === 1) return 'tomorrow';
  return `in ${daysRemaining} days`;
}

async function sendEmail({ idempotencyKey, to, subject, html, text }) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey
    },
    body: JSON.stringify({ from: emailSender(), to: [to], subject, html, text }),
    signal: AbortSignal.timeout(12000)
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.id) {
    throw new Error(body.message || `Resend returned HTTP ${response.status}.`);
  }
}

async function sendTicketCountdown({
  idempotencyKey, email, displayName, eventTitle, eventSlug, startsAt, timezone,
  venueName, city, ticketCount, daysRemaining, publicSiteUrl
}) {
  if (!isConfigured()) throw new Error('Reminder email delivery is not configured.');
  const baseUrl = publicSiteUrl.replace(/\/+$/, '');
  const name = escapeHtml(eventTitle);
  const when = escapeHtml(formatEventDate(startsAt, timezone));
  const location = escapeHtml([venueName, city].filter(Boolean).join(', '));
  const eventUrl = `${baseUrl}/event.html?slug=${encodeURIComponent(eventSlug)}`;
  const greeting = displayName ? `Hi ${escapeHtml(displayName)},` : 'Hi there,';
  const label = daysLabel(daysRemaining);
  const subject = daysRemaining <= 0
    ? `Today: ${eventTitle}`
    : daysRemaining === 1
      ? `Tomorrow: ${eventTitle}`
      : `${daysRemaining} days until ${eventTitle}`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#17221e">
      ${emailBrandHeader()}
      <h1 style="color:#087f5b;font-size:24px">Your event is ${label}</h1>
      <p>${greeting} just a reminder that your tickets for <strong>${name}</strong> are coming up ${label}.</p>
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="padding:8px;color:#596a60">Event</td><td><strong>${name}</strong></td></tr>
        <tr><td style="padding:8px;color:#596a60">When</td><td>${when}</td></tr>
        <tr><td style="padding:8px;color:#596a60">Where</td><td>${location}</td></tr>
        <tr><td style="padding:8px;color:#596a60">Tickets</td><td>${ticketCount}</td></tr>
      </table>
      <p style="margin:24px 0">
        <a href="${baseUrl}/my-tickets.html" style="background:#087f5b;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">View my tickets</a>
      </p>
      <p style="font-size:13px;color:#596a60">See you there! <a href="${eventUrl}" style="color:#087f5b">Event details</a></p>
    </div>`;
  const text = [
    `Your event is ${label}`,
    `Event: ${eventTitle}`,
    `When: ${formatEventDate(startsAt, timezone)}`,
    `Where: ${[venueName, city].filter(Boolean).join(', ')}`,
    `Tickets: ${ticketCount}`,
    `View your tickets: ${baseUrl}/my-tickets.html`
  ].join('\n');
  await sendEmail({ idempotencyKey, to: email, subject, html, text });
}

function shortEventDate(value, timezone) {
  return new Intl.DateTimeFormat('en-KE', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: timezone || 'Africa/Nairobi'
  }).format(new Date(value));
}

// Only https images are put in emails (mail clients block or warn about anything else).
const safeImage = (url) => (typeof url === 'string' && /^https:\/\//i.test(url) ? url : '');

// "More top events" rows: small poster on the left, name, date, city and starting price on the right.
function moreEventsHtml(events) {
  if (!events.length) return '';
  const rows = events.map((event) => {
    const image = safeImage(event.posterUrl);
    const price = event.fromPriceKes === null || event.fromPriceKes === undefined
      ? ''
      : Number(event.fromPriceKes) === 0 ? 'Free entry' : `From KSh ${Number(event.fromPriceKes).toLocaleString('en-KE')}`;
    const details = [shortEventDate(event.startsAt, event.timezone), event.city].filter(Boolean).map(escapeHtml).join(' · ');
    return `
        <tr>
          <td style="padding:10px 12px 10px 0;width:96px;vertical-align:top">
            <a href="${escapeHtml(event.url)}">${image
              ? `<img src="${escapeHtml(image)}" alt="${escapeHtml(event.title)}" width="96" style="display:block;width:96px;height:auto;border-radius:8px;border:0">`
              : '<div style="width:96px;height:96px;border-radius:8px;background:#10251f"></div>'}</a>
          </td>
          <td style="padding:10px 0;vertical-align:top;font-size:14px">
            <a href="${escapeHtml(event.url)}" style="color:#17221e;font-weight:bold;font-size:15px;text-decoration:none">${escapeHtml(event.title)}</a><br>
            <span style="color:#596a60">${details}</span><br>
            ${price ? `<span style="color:#087f5b;font-weight:bold">${escapeHtml(price)}</span><br>` : ''}
            <a href="${escapeHtml(event.url)}" style="display:inline-block;margin-top:6px;color:#087f5b;font-weight:bold;text-decoration:none">Get tickets →</a>
          </td>
        </tr>`;
  }).join('');
  return `
      <h2 style="margin:32px 0 4px;font-size:18px;color:#17221e">Top events on Valor Africa</h2>
      <p style="margin:0 0 8px;font-size:13px;color:#596a60">What people are booking right now.</p>
      <table role="presentation" style="width:100%;border-collapse:collapse">${rows}
      </table>`;
}

async function sendViewReminder({
  idempotencyKey, email, displayName, eventTitle, eventSlug, startsAt, timezone,
  venueName, city, daysRemaining, publicSiteUrl, unsubscribeUrl, posterUrl = '', moreEvents = []
}) {
  if (!isConfigured()) throw new Error('Reminder email delivery is not configured.');
  const baseUrl = publicSiteUrl.replace(/\/+$/, '');
  const name = escapeHtml(eventTitle);
  const when = escapeHtml(formatEventDate(startsAt, timezone));
  const location = escapeHtml([venueName, city].filter(Boolean).join(', '));
  const eventUrl = `${baseUrl}/event.html?slug=${encodeURIComponent(eventSlug)}`;
  const greeting = displayName ? `Hi ${escapeHtml(displayName)},` : 'Hi there,';
  const label = daysLabel(daysRemaining);
  const subject = `Still interested in ${eventTitle}?`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#17221e">
      ${emailBrandHeader()}
      <h1 style="color:#087f5b;font-size:24px">Still thinking about it?</h1>
      ${safeImage(posterUrl) ? `<a href="${eventUrl}"><img src="${escapeHtml(safeImage(posterUrl))}" alt="${name}" width="560" style="display:block;width:100%;max-width:560px;height:auto;margin:0 0 16px;border-radius:12px;border:0"></a>` : ''}
      <p>${greeting} you checked out <strong>${name}</strong> on Valor Africa. It's happening ${label} — tickets are still available.</p>
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="padding:8px;color:#596a60">Event</td><td><strong>${name}</strong></td></tr>
        <tr><td style="padding:8px;color:#596a60">When</td><td>${when}</td></tr>
        <tr><td style="padding:8px;color:#596a60">Where</td><td>${location}</td></tr>
      </table>
      <p style="margin:24px 0">
        <a href="${eventUrl}" style="background:#087f5b;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:bold">Get tickets</a>
      </p>${moreEventsHtml(moreEvents)}
      <p style="font-size:12px;color:#88938d;margin-top:32px;border-top:1px solid #e7ece9;padding-top:12px">
        You're receiving this because you viewed this event while signed in to Valor Africa.
        <a href="${unsubscribeUrl}" style="color:#596a60">Unsubscribe from these emails</a>.
      </p>
    </div>`;
  const text = [
    'Still thinking about it?',
    `Event: ${eventTitle}`,
    `When: ${formatEventDate(startsAt, timezone)}`,
    `Where: ${[venueName, city].filter(Boolean).join(', ')}`,
    `Get tickets: ${eventUrl}`,
    ...(moreEvents.length ? ['', 'Top events on Valor Africa:', ...moreEvents.map((event) => `- ${event.title} (${shortEventDate(event.startsAt, event.timezone)}): ${event.url}`), ''] : []),
    `Unsubscribe from these emails: ${unsubscribeUrl}`
  ].join('\n');
  await sendEmail({ idempotencyKey, to: email, subject, html, text });
}

const kes = (value) => `KSh ${Number(value).toLocaleString('en-KE')}`;

// Organizer "event status" email: how the event is doing, then the Valor Ads offer.
async function sendOrganizerPromoReminder({
  idempotencyKey, email, organizerName, eventTitle, eventSlug, startsAt, timezone, city, posterUrl = '',
  daysRemaining, ticketsSold = 0, capacity = null, viewsTotal = 0, viewsWeek = 0, packages = [],
  publicSiteUrl, promoteUrl, unsubscribeUrl
}) {
  if (!isConfigured()) throw new Error('Reminder email delivery is not configured.');
  const baseUrl = publicSiteUrl.replace(/\/+$/, '');
  const name = escapeHtml(eventTitle);
  const eventUrl = `${baseUrl}/event.html?slug=${encodeURIComponent(eventSlug)}`;
  const promote = escapeHtml(promoteUrl);
  const greeting = organizerName ? `Hi ${escapeHtml(organizerName)},` : 'Hi there,';
  const days = Math.max(1, Number(daysRemaining) || 1);
  const runDays = Math.min(7, days);
  const sold = Number(ticketsSold) || 0;
  const soldLabel = capacity ? `${sold.toLocaleString('en-KE')} of ${Number(capacity).toLocaleString('en-KE')}` : sold.toLocaleString('en-KE');
  const left = capacity ? Math.max(0, capacity - sold) : null;
  const subject = `${eventTitle}: ${days} day${days === 1 ? '' : 's'} to go, ${sold} ticket${sold === 1 ? '' : 's'} sold`;
  const stat = (value, label) => `
          <td style="width:33%;padding:14px 8px;text-align:center;background:#f3f7f5;border-radius:10px">
            <div style="font-size:24px;font-weight:bold;color:#087f5b">${escapeHtml(value)}</div>
            <div style="font-size:12px;color:#596a60;margin-top:2px">${escapeHtml(label)}</div>
          </td>`;
  const packageRows = packages.map((pack) => `
          <tr>
            <td style="padding:10px 0;border-top:1px solid #e7ece9;vertical-align:top">
              <strong style="color:#17221e">${escapeHtml(pack.name)}</strong>${pack.placement === 'premium' ? ' <span style="background:#c9a227;color:#10251f;font-size:11px;font-weight:bold;padding:2px 6px;border-radius:4px">BEST RESULTS</span>' : ''}<br>
              <span style="font-size:13px;color:#596a60">${escapeHtml(pack.description || '')}</span>
            </td>
            <td style="padding:10px 0 10px 12px;border-top:1px solid #e7ece9;text-align:right;vertical-align:top;white-space:nowrap;font-size:13px">
              <strong>${kes(pack.pricePerDayKes)}</strong>/day<br>
              <span style="color:#596a60">${runDays} days: ${kes(pack.pricePerDayKes * runDays)}</span>
            </td>
          </tr>`).join('');
  const urgency = days <= 4
    ? `Only ${days} day${days === 1 ? '' : 's'} left: the last-minute rush is when buyers decide. Make sure they see your event first.`
    : `There are ${days} days left to fill your venue. Events that are promoted early sell out sooner.`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#17221e">
      ${emailBrandHeader()}
      <p style="margin:0;font-size:12px;letter-spacing:.08em;font-weight:bold;color:#596a60">EVENT STATUS</p>
      <h1 style="color:#087f5b;font-size:24px;margin:4px 0 16px">${name}</h1>
      ${safeImage(posterUrl) ? `<a href="${eventUrl}"><img src="${escapeHtml(safeImage(posterUrl))}" alt="${name}" width="560" style="display:block;width:100%;max-width:560px;height:auto;margin:0 0 16px;border-radius:12px;border:0"></a>` : ''}
      <table role="presentation" style="width:100%;border-collapse:separate;border-spacing:6px 0;margin:0 -6px 8px">
        <tr>${stat(String(days), days === 1 ? 'day to go' : 'days to go')}${stat(soldLabel, 'tickets sold')}${stat(Number(viewsWeek).toLocaleString('en-KE'), 'page views this week')}</tr>
      </table>
      <p style="font-size:13px;color:#596a60;margin:0 0 20px">${Number(viewsTotal).toLocaleString('en-KE')} page views in total${left !== null ? ` · ${left.toLocaleString('en-KE')} tickets still to sell` : ''}${city ? ` · ${escapeHtml(city)}` : ''}</p>
      <p>${greeting}</p>
      <p>${escapeHtml(urgency)}</p>
      <h2 style="font-size:18px;margin:24px 0 8px">Sell out with Valor Ads</h2>
      <ul style="padding-left:18px;margin:0 0 12px;font-size:14px;line-height:1.6">
        <li><strong>Targeted buyers:</strong> promoted events lead the "Top events" picks in our emails to people already browsing events.</li>
        <li><strong>Prime spots:</strong> the top of your category, the homepage carousel, and with Premium, first place in the TICKETS LIVE band on every page plus a PREMIUM badge.</li>
        <li><strong>Promoters:</strong> Valor promoters earn 5% on every ticket they sell through their link, so the events buyers see most get shared most.</li>
      </ul>
      <table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px">${packageRows}
      </table>
      <p style="margin:24px 0">
        <a href="${promote}" style="background:#087f5b;color:#fff;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:bold;display:inline-block">Promote my event</a>
      </p>
      <p style="font-size:13px;color:#596a60">Pay with M-Pesa or your Valor Wallet. Your promotion goes live as soon as it's paid. Questions? Reply to this email.</p>
      <p style="font-size:12px;color:#88938d;margin-top:32px;border-top:1px solid #e7ece9;padding-top:12px">
        You're receiving this because you host <a href="${eventUrl}" style="color:#596a60">${name}</a> on Valor Africa.
        <a href="${escapeHtml(unsubscribeUrl)}" style="color:#596a60">Unsubscribe from these emails</a>.
      </p>
    </div>`;
  const text = [
    `Event status: ${eventTitle}`,
    `${days} days to go · ${soldLabel} tickets sold · ${viewsWeek} page views this week (${viewsTotal} in total)`,
    '',
    urgency,
    '',
    'Sell out with Valor Ads:',
    ...packages.map((pack) => `- ${pack.name}: ${kes(pack.pricePerDayKes)}/day (${runDays} days: ${kes(pack.pricePerDayKes * runDays)})`),
    '',
    `Promote my event: ${promoteUrl}`,
    `Your event page: ${eventUrl}`,
    '',
    `Unsubscribe from these emails: ${unsubscribeUrl}`
  ].join('\n');
  await sendEmail({ idempotencyKey, to: email, subject, html, text });
}

module.exports = { isConfigured, sendTicketCountdown, sendViewReminder, sendOrganizerPromoReminder };
