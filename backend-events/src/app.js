const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const cors = require('cors');
const express = require('express');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const db = require('./db');
const { createLoginLimiter, initializeAdmin, isAdminLocked, login, requireAdmin } = require('./auth');
const {
  createApiRateLimiter, createFailureLockout, pruneExpired, securityHeaders, weakPasswordReason
} = require('./security');
const payhero = require('./payhero');
const stripe = require('./stripe');
const nowpayments = require('./nowpayments');
const paypal = require('./paypal');
const braintree = require('./braintree');
const walletSms = require('./wallet-sms');
const accountEmail = require('./account-email');
const { renderBrandedQr } = require('./ticket-image');
const { normalizeKenyanPhone } = require('./kenyan-phone');
const { PARTNER_APPLICATION_TYPES, PARTNER_TERMS_VERSION } = require('./partner-terms');
const { registerArtistMarketplaceRoutes } = require('./artist-marketplace');
const { createSeoRebuild } = require('./seo-rebuild');

const CREATOR_COMMISSION_PERCENT = 5;
const allowedCategories = new Set(['Movies & Cinema','Concerts','Festivals','Community','Food & Drink','Arts & Culture','Sports','Business','Comedy','Nightlife','Workshops & Classes','Conferences & Networking','Religious & Faith','Other']);
const allowedTimezones = new Set(['Africa/Nairobi','UTC','Africa/Lagos','Africa/Accra']);
const allowedFormats = new Set(['Physical','Virtual','Hybrid']);
const uploadDirectory = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads', 'events'));
const heroAdUploadDirectory = path.resolve(
  process.env.HERO_AD_UPLOAD_DIR || path.join(uploadDirectory, '..', 'hero-ads')
);
const sponsorshipUploadDirectory = path.resolve(
  process.env.SPONSORSHIP_UPLOAD_DIR || path.join(uploadDirectory, '..', 'sponsorships')
);
fs.mkdirSync(uploadDirectory, { recursive: true });
fs.mkdirSync(heroAdUploadDirectory, { recursive: true });
fs.mkdirSync(sponsorshipUploadDirectory, { recursive: true });

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function giftCodeEncryptionKey() {
  const configured = process.env.GIFT_CARD_ENCRYPTION_KEY;
  if (!configured) {
    if (!process.env.JWT_SECRET) throw new Error('Gift-card encryption is unavailable until GIFT_CARD_ENCRYPTION_KEY is configured.');
    return crypto.createHash('sha256').update(`valor-gift-codes-v1:${process.env.JWT_SECRET}`).digest();
  }
  const key = Buffer.from(configured, 'base64');
  if (key.length !== 32) throw new Error('GIFT_CARD_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
  return key;
}

if (process.env.NODE_ENV === 'production') giftCodeEncryptionKey();

function protectGiftCode(code) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', giftCodeEncryptionKey(), nonce);
  const ciphertext = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return {
    codeCiphertext: ciphertext.toString('base64'),
    codeNonce: nonce.toString('base64'),
    codeAuthTag: cipher.getAuthTag().toString('base64')
  };
}

function revealGiftCode(record) {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    giftCodeEncryptionKey(),
    Buffer.from(record.code_nonce, 'base64')
  );
  decipher.setAuthTag(Buffer.from(record.code_auth_tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(record.code_ciphertext, 'base64')),
    decipher.final()
  ]).toString('utf8');
}

function normalizeGiftCardCode(value) {
  return typeof value === 'string' ? value.replace(/[\s-]/g, '').toUpperCase() : '';
}

function createGiftCardCode() {
  const value = crypto.randomBytes(18).toString('hex').toUpperCase();
  return `VA-${value.match(/.{1,6}/g).join('-')}`;
}

function giftCardCodeHash(value) {
  return sha256(normalizeGiftCardCode(value));
}

function publicEvent(row) {
  const regular = { name: 'Regular', price: row.regular_price, currency: 'KES' };
  const tickets = [];
  if (row.early_bird_price !== null && row.early_bird_ends && Date.parse(row.early_bird_ends) > Date.now()) {
    tickets.push({
      name: 'Early bird',
      price: row.early_bird_price,
      regularPrice: row.regular_price,
      saleEnds: row.early_bird_ends,
      currency: 'KES'
    });
  } else {
    tickets.push(regular);
  }
  if (row.vip_price !== null) tickets.push({ name: 'VIP', price: row.vip_price, currency: 'KES' });
  for (const type of parseStoredTicketTypes(row.ticket_types_json)) {
    tickets.push({ name: type.name, price: type.price, currency: 'KES', admits: type.admits });
  }
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    category: row.category,
    format: row.format,
    timezone: row.timezone,
    location: [row.venue_name, row.city].filter(Boolean).join(', ') || row.city,
    city: row.city,
    venueName: row.venue_name,
    meetingUrl: row.meeting_url,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    capacity: row.capacity,
    poster: row.poster_url,
    tags: JSON.parse(row.tags_json || '[]'),
    performers: JSON.parse(row.performers_json || '[]'),
    ticketTypes: parseStoredTicketTypes(row.ticket_types_json),
    tickets,
    status: row.status,
    createdAt: row.created_at
  };
}

function publicEventWithNextMovieShowtime(row) {
  const event = publicEvent(row);
  if (row.category !== 'Movies & Cinema') return event;
  const now = Date.now();
  const showtimes = event.tags
    .map((tag) => typeof tag === 'string' ? tag.match(/^Showtime:\s*(.+)$/i)?.[1] : '')
    .map((value) => value && Date.parse(value))
    .filter((timestamp) => Number.isFinite(timestamp) && timestamp > now)
    .sort((left, right) => left - right);
  if (showtimes.length) event.startsAt = new Date(showtimes[0]).toISOString();
  return event;
}

function publicMerchandiseProduct(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceKes: row.price_kes,
    currency: 'KES',
    imageUrl: row.image_url,
    stock: row.stock,
    active: Boolean(row.active)
  };
}

function normalizePhone(value) {
  return normalizeKenyanPhone(value);
}

function isInternationalPhone(value) {
  const phone = String(value || '').trim();
  if (phone.length > 24 || !/^(\+)?[0-9][0-9\s().-]*$/.test(phone)) return false;
  if (phone.includes('+') && !phone.startsWith('+')) return false;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  }[char]));
}

function validImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if (buffer.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/)) return 'gif';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

function validHeroVideo(buffer) {
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4';
  if (buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]))) return 'webm';
  return null;
}

function optionalHttpsUrl(value, label) {
  const url = typeof value === 'string' ? value.trim() : '';
  if (!url) return { url };
  if (url.length > 2048) return { error: `${label} link must be 2,048 characters or fewer.` };
  try {
    if (new URL(url).protocol !== 'https:') return { error: `${label} links must use HTTPS.` };
  } catch (error) {
    return { error: `Enter a valid HTTPS ${label.toLowerCase()} link.` };
  }
  return { url };
}

// Shared by paid checkout and the free trial. Uploaded files are only validated here; their
// final paths depend on the purchase id, so storeSponsorshipMedia assigns and writes them.
function validateSponsorshipFields(body, files, tierInfo) {
  const { brandName, buyerName } = body || {};
  if (typeof brandName !== 'string' || !brandName.trim() || brandName.length > 160) {
    return { error: 'Enter the brand or organization name.' };
  }
  const website = optionalHttpsUrl(body?.websiteUrl, 'Website');
  if (website.error) return website;
  const logo = optionalHttpsUrl(body?.logoUrl, 'Logo');
  if (logo.error) return logo;
  if (typeof buyerName !== 'string' || !buyerName.trim() || buyerName.length > 120) {
    return { error: 'Enter your name.' };
  }
  const videoFile = files?.videoFile?.[0];
  const posterFile = files?.imageFile?.[0];
  const tagline = typeof body?.tagline === 'string' ? body.tagline.trim() : '';
  if (tagline.length > 160) return { error: 'Billboard tagline must be 160 characters or fewer.' };
  if ((videoFile || posterFile || tagline || body?.videoUrl || body?.posterUrl) && tierInfo.rank < 3) {
    return { error: 'Homepage billboard video is only available on the Premium Partner package.' };
  }
  if (videoFile && !validHeroVideo(videoFile.buffer)) return { error: 'The uploaded file is not a supported MP4 or WebM video.' };
  if (posterFile && !validImage(posterFile.buffer)) return { error: 'The uploaded poster is not a supported image.' };
  const video = videoFile ? { url: '' } : optionalHttpsUrl(body?.videoUrl, 'Video');
  if (video.error) return video;
  const poster = posterFile ? { url: '' } : optionalHttpsUrl(body?.posterUrl, 'Poster');
  if (poster.error) return poster;
  if ((video.url || videoFile) && !website.url) {
    return { error: 'Add a website link so people who click your billboard ad have somewhere to go.' };
  }
  return {
    fields: {
      brandName: brandName.trim(), buyerName: buyerName.trim(), websiteUrl: website.url, logoUrl: logo.url,
      tagline, videoUrl: video.url, videoPosterUrl: poster.url, videoFile, posterFile
    }
  };
}

function storeSponsorshipMedia(id, fields) {
  if (fields.videoFile) fields.videoUrl = `/uploads/sponsorships/${id}.${validHeroVideo(fields.videoFile.buffer)}`;
  if (fields.posterFile) fields.videoPosterUrl = `/uploads/sponsorships/${id}-poster.${validImage(fields.posterFile.buffer)}`;
  if (fields.videoFile) {
    fs.writeFileSync(path.join(sponsorshipUploadDirectory, path.basename(fields.videoUrl)), fields.videoFile.buffer, { flag: 'wx' });
  }
  if (fields.posterFile) {
    fs.writeFileSync(path.join(sponsorshipUploadDirectory, path.basename(fields.videoPosterUrl)), fields.posterFile.buffer, { flag: 'wx' });
  }
}

function removeSponsorshipMedia(fields) {
  for (const [file, url] of [[fields.videoFile, fields.videoUrl], [fields.posterFile, fields.videoPosterUrl]]) {
    if (!file || !url) continue;
    try {
      fs.unlinkSync(path.join(sponsorshipUploadDirectory, path.basename(url)));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Could not remove an unused sponsorship media file:', error.message);
    }
  }
}

function validateHeroMediaUrl(value, field, { required = false } = {}) {
  if (typeof value !== 'string' || !value.trim()) return required ? `${field} is required.` : null;
  const url = value.trim();
  if (url.length > 2048) return `${field} must be 2048 characters or fewer.`;
  if (/^https:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (!parsed.hostname || parsed.username || parsed.password) return `${field} must be a valid HTTPS URL.`;
      return null;
    } catch (error) {
      return `${field} must be a valid HTTPS URL.`;
    }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
      || /[\u0000-\u0020\\]/.test(url) || /(^|\/)\.\.?($|\/)/.test(url)) {
    return `${field} must be a site path or HTTPS URL.`;
  }
  return null;
}

function heroSlideFromRow(row) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    description: row.description,
    mediaType: row.media_type,
    mediaUrl: row.media_url,
    posterUrl: row.poster_url,
    linkUrl: row.link_url,
    ctaLabel: row.cta_label,
    position: row.position,
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

const BUILT_IN_TICKET_NAMES = new Set(['regular', 'early bird', 'vip']);

function parseStoredTicketTypes(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

// Organizer-defined ticket types sent from the event form as JSON: [{ name, price, admits }].
// Returns { types } or { error }. Regular / Early bird / VIP stay as their own fields.
function parseTicketTypes(value) {
  if (value === undefined || value === null || value === '') return { types: [] };
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    return { error: 'Ticket types could not be read. Refresh the page and try again.' };
  }
  if (!Array.isArray(parsed)) return { error: 'Ticket types could not be read. Refresh the page and try again.' };
  if (parsed.length > 10) return { error: 'Add up to 10 extra ticket types.' };
  const seen = new Set();
  const types = [];
  for (const entry of parsed) {
    const name = typeof entry?.name === 'string' ? entry.name.replace(/\s+/g, ' ').trim() : '';
    const price = entry?.price === null || entry?.price === undefined || entry?.price === '' ? NaN : Number(entry.price);
    const admits = entry?.admits === undefined || entry?.admits === '' ? 1 : Number(entry.admits);
    if (!name || name.length > 40) return { error: 'Each ticket type needs a name of 40 characters or fewer.' };
    const key = name.toLowerCase();
    if (BUILT_IN_TICKET_NAMES.has(key)) return { error: `"${name}" is already a standard ticket. Use the Regular, Early bird or VIP price fields for it.` };
    if (seen.has(key)) return { error: `The ticket type "${name}" is listed twice.` };
    if (!Number.isSafeInteger(price) || price < 0 || price > 1000000) return { error: `Enter a whole-shilling price from 0 to 1,000,000 for "${name}".` };
    if (!Number.isSafeInteger(admits) || admits < 1 || admits > 20) return { error: `"${name}" must admit between 1 and 20 people.` };
    seen.add(key);
    types.push({ name, price, admits });
  }
  return { types };
}

// Comma-separated names from the event form → up to 20 unique, trimmed names.
function parsePerformers(value) {
  const seen = new Set();
  return String(value || '').split(',').map((name) => name.replace(/\s+/g, ' ').trim())
    .filter((name) => name && !seen.has(name.toLowerCase()) && seen.add(name.toLowerCase()))
    .slice(0, 20);
}

function validateEvent(body) {
  const required = ['title','description','category','format','timezone','startsAt','endsAt','city','organizerName','organizerEmail','organizerPhone'];
  for (const field of required) {
    if (typeof body[field] !== 'string' || !body[field].trim()) return `${field} is required.`;
  }
  for (const field of ['venueName','meetingUrl','capacity','regularPrice','earlyBirdPrice','earlyBirdEnds','vipPrice','slug','tags','performers','ticketTypes']) {
    if (body[field] !== undefined && body[field] !== null && typeof body[field] !== 'string') {
      return `${field} must be text.`;
    }
  }
  if (body.title.trim().length > 120) return 'Event title must be 120 characters or fewer.';
  if (body.description.trim().length > 5000) return 'Event description must be 5,000 characters or fewer.';
  if (body.city.trim().length > 100) return 'City must be 100 characters or fewer.';
  if (body.organizerName.trim().length > 120) return 'Organizer name must be 120 characters or fewer.';
  if (body.organizerEmail.trim().length > 254) return 'Organizer email must be 254 characters or fewer.';
  if (body.organizerPhone.length > 24) return 'Organizer phone must be 24 characters or fewer.';
  if ((body.venueName || '').length > 180) return 'Venue name must be 180 characters or fewer.';
  if ((body.meetingUrl || '').length > 2048) return 'Meeting URL must be 2,048 characters or fewer.';
  if ((body.tags || '').length > 600) return 'Event tags must be 600 characters or fewer.';
  if ((body.performers || '').length > 600) return 'Performers and speakers must be 600 characters or fewer.';
  const ticketTypes = parseTicketTypes(body.ticketTypes);
  if (ticketTypes.error) return ticketTypes.error;
  if (parsePerformers(body.performers).some((name) => name.length > 100)) return 'Each performer or speaker name must be 100 characters or fewer.';
  if (!allowedCategories.has(body.category)) return 'Choose a valid event category.';
  if (!allowedFormats.has(body.format)) return 'Choose a valid event format.';
  if (!allowedTimezones.has(body.timezone)) return 'Choose a supported event timezone.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.organizerEmail.trim())) return 'Enter a valid organizer email.';
  if (!isInternationalPhone(body.organizerPhone)) return 'Enter a valid phone number, including the country code for international numbers.';
  const starts = Date.parse(body.startsAt);
  const ends = Date.parse(body.endsAt);
  if (!Number.isFinite(starts) || !Number.isFinite(ends) || ends <= starts) return 'The event end must be after its start.';
  if (starts <= Date.now()) return 'Choose an event start time in the future.';
  const regular = Number(body.regularPrice);
  if (!Number.isSafeInteger(regular) || regular < 0) return 'Ticket prices must be whole KES amounts of zero or more.';
  if (body.capacity && (!Number.isSafeInteger(Number(body.capacity)) || Number(body.capacity) < 1)) return 'Capacity must be a positive whole number.';
  if (body.earlyBirdPrice) {
    const early = Number(body.earlyBirdPrice);
    const earlyEnd = Date.parse(body.earlyBirdEnds);
    if (!Number.isSafeInteger(early) || early < 0 || early >= regular || !Number.isFinite(earlyEnd) || earlyEnd >= starts || earlyEnd <= Date.now()) {
      return 'Early-bird price must be below the regular price and end in the future before the event starts.';
    }
  }
  if (body.vipPrice) {
    const vip = Number(body.vipPrice);
    if (!Number.isSafeInteger(vip) || vip <= regular) return 'VIP ticket price must be a whole KES amount above the regular price.';
  }
  if (body.meetingUrl) {
    try {
      const url = new URL(body.meetingUrl);
      if (url.protocol !== 'https:') return 'Virtual meeting links must use HTTPS.';
    } catch (error) {
      return 'Enter a valid virtual meeting URL.';
    }
  }
  if (body.slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.slug)) return 'The event URL slug may use lowercase letters, numbers, and hyphens.';
  return null;
}

function slugify(value) {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 90) || 'event';
}

function createSubmissionLimiter(maximum = 5, description = 'event submissions') {
  const attempts = new Map();
  const windowMs = 30 * 60 * 1000;
  let lastPrune = Date.now();
  return function submissionLimiter(req, res, next) {
    const now = Date.now();
    if (now - lastPrune > 60 * 1000) {
      pruneExpired(attempts, windowMs, now);
      lastPrune = now;
    }
    let entry = attempts.get(req.ip);
    if (!entry || now - entry.startedAt > windowMs) {
      entry = { startedAt: now, count: 0 };
      attempts.set(req.ip, entry);
    }
    entry.count += 1;
    if (entry.count > maximum) return res.status(429).json({ error: `Too many ${description}. Please try again later.` });
    next();
  };
}

function safeOrderAccess(order, suppliedToken) {
  if (!suppliedToken || !order) return false;
  const actual = Buffer.from(order.access_token_hash, 'hex');
  const expected = Buffer.from(sha256(suppliedToken), 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

async function brandedQrDataUrl(url) {
  const buffer = await renderBrandedQr(url);
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

function createApp(options = {}) {
  const paymentGateway = options.payhero || payhero;
  const stripeGateway = options.stripe || stripe;
  const nowpaymentsGateway = options.nowpayments || nowpayments;
  const paypalGateway = options.paypal || paypal;
  const braintreeGateway = options.braintree || braintree;
  const smsGateway = options.sms || walletSms;
  const emailGateway = options.email || accountEmail;
  const artistBookingsPaymentsRequested = typeof options.artistBookingsPaymentsEnabled === 'boolean'
    ? options.artistBookingsPaymentsEnabled
    : process.env.ARTIST_BOOKINGS_PAYMENTS_ENABLED !== 'false';
  const artistBookingsPaymentsEnabled = artistBookingsPaymentsRequested
    && typeof paymentGateway.isConfigured === 'function'
    && paymentGateway.isConfigured();
  const ticketEmailGateway = options.ticketEmail || require('./ticket-email');
  // Rebuilds the pre-rendered event pages on GitHub after public event changes (no-op without a token).
  const seoRebuild = options.seoRebuild || createSeoRebuild();
  const reminderEmailGateway = options.reminderEmail || require('./reminder-email');
  const shopOrderEmailGateway = options.shopOrderEmail || require('./shop-order-email');
  const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
  const googleClient = new OAuth2Client(googleClientId || undefined);
  const verifyGoogleToken = options.verifyGoogleToken || (async (idToken) => {
    if (!googleClientId) throw new Error('Google sign-in is not configured.');
    const ticket = await googleClient.verifyIdToken({ idToken, audience: googleClientId });
    return ticket.getPayload();
  });
  const publicSiteUrl = (options.publicSiteUrl || process.env.PUBLIC_SITE_URL || 'http://localhost:8765').replace(/\/+$/, '');
  // Where this API is reachable from outside, for links to uploaded posters in emails.
  const publicApiUrl = (options.publicApiUrl || process.env.PUBLIC_API_URL || 'https://valor-events-api-odp2.onrender.com').replace(/\/+$/, '');
  const absolutePosterUrl = (value) => (!value ? '' : /^https:\/\//i.test(value) ? value : value.startsWith('/') ? `${publicApiUrl}${value}` : '');
  const app = express();
  app.locals.seoRebuild = seoRebuild;
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(securityHeaders);
  // General ceiling per IP on the API; route limiters below stay stricter for sign-in and codes.
  app.use('/api', createApiRateLimiter({ maximum: options.apiRateLimit || 3000 }));

  async function deliverTicketEmail(orderId) {
    if (!ticketEmailGateway.isConfigured()) return false;
    const claimed = db.transaction(() => {
      const order = db.prepare(`
        SELECT status,ticket_email_status,ticket_email_attempts,ticket_email_attempted_at
        FROM orders WHERE id=? AND order_type='ticket'
      `).get(orderId);
      if (!order || !['paid','confirmed'].includes(order.status) || order.ticket_email_status === 'sent') return false;
      const attemptedAt = order.ticket_email_attempted_at ? Date.parse(order.ticket_email_attempted_at + 'Z') : 0;
      if (!['not_sent','failed','sending'].includes(order.ticket_email_status)) return false;
      if (order.ticket_email_status === 'sending' && attemptedAt > Date.now() - 10 * 60 * 1000) return false;
      if (order.ticket_email_status === 'failed') {
        const delaySeconds = Math.min(3600, 60 * (2 ** Math.min(Math.max(order.ticket_email_attempts - 1, 0), 6)));
        if (attemptedAt > Date.now() - delaySeconds * 1000) return false;
      }
      db.prepare(`
        UPDATE orders SET ticket_email_status='sending',ticket_email_attempts=ticket_email_attempts+1,
          ticket_email_attempted_at=datetime('now'),ticket_email_error=''
        WHERE id=?
      `).run(orderId);
      return true;
    })();
    if (!claimed) return false;
    try {
      await ticketEmailGateway.sendConfirmation(orderId, publicSiteUrl);
      db.prepare(`
        UPDATE orders SET ticket_email_status='sent',ticket_email_error=''
        WHERE id=? AND ticket_email_status='sending'
      `).run(orderId);
      return true;
    } catch (error) {
      const message = String(error && error.message || 'Unknown ticket email delivery error').slice(0, 500);
      db.prepare(`
        UPDATE orders SET ticket_email_status='failed',ticket_email_error=?
        WHERE id=? AND ticket_email_status='sending'
      `).run(message, orderId);
      console.error(`Ticket confirmation email failed for order ${orderId}: ${message}`);
      return false;
    }
  }

  function scheduleTicketEmail(orderId) {
    setImmediate(() => {
      deliverTicketEmail(orderId).catch((error) => {
        console.error(`Could not process ticket confirmation email for order ${orderId}:`, error);
      });
    });
  }

  app.locals.retryPendingTicketEmails = async () => {
    if (!ticketEmailGateway.isConfigured()) return 0;
    const orders = db.prepare(`
      SELECT id FROM orders
      WHERE order_type='ticket' AND status IN ('paid','confirmed')
        AND ticket_email_status IN ('not_sent','failed','sending')
        AND EXISTS (SELECT 1 FROM tickets WHERE tickets.order_id=orders.id)
        AND (
          ticket_email_status='not_sent'
          OR (ticket_email_status='failed' AND datetime(ticket_email_attempted_at) <=
            datetime('now',printf('-%d seconds',MIN(3600,60 * (1 << MIN(MAX(ticket_email_attempts - 1,0),6))))))
          OR (ticket_email_status='sending' AND datetime(ticket_email_attempted_at) <= datetime('now','-10 minutes'))
        )
      ORDER BY paid_at ASC LIMIT 100
    `).all();
    let sent = 0;
    for (const order of orders) {
      if (await deliverTicketEmail(order.id)) sent += 1;
    }
    return sent;
  };

  function unsubscribeToken(accountId) {
    return jwt.sign({ sub: accountId, purpose: 'unsubscribe-marketing' }, process.env.JWT_SECRET, { expiresIn: '365d' });
  }

  const TICKET_REMINDER_THRESHOLDS_DAYS = [7, 1];
  // Organizer "event status" emails offering Valor Ads go out at most once per stage:
  // when the event is 21, 10 and 4 days away (the smallest stage the event has reached).
  const ORGANIZER_PROMO_STAGES_DAYS = [4, 10, 21];

  async function sendOrganizerPromoReminders(summary) {
    if (typeof reminderEmailGateway.sendOrganizerPromoReminder !== 'function') return;
    const candidates = db.prepare(`
      SELECT e.id, e.title, e.slug, e.starts_at AS startsAt, e.timezone, e.city, e.poster_url AS posterUrl,
        e.capacity, e.organizer_name AS organizerName,
        COALESCE(NULLIF(TRIM(e.organizer_email),''), a.email) AS email, a.id AS accountId,
        julianday(e.starts_at) - julianday('now') AS daysLeft,
        (SELECT COUNT(*) FROM tickets t WHERE t.event_id=e.id) AS ticketsSold,
        (SELECT COALESCE(SUM(view_count),0) FROM event_view_daily d WHERE d.event_id=e.id) AS viewsTotal,
        (SELECT COALESCE(SUM(view_count),0) FROM event_view_daily d
          WHERE d.event_id=e.id AND d.view_date >= date('now','-7 days')) AS viewsWeek
      FROM events e
      JOIN accounts a ON a.id = e.organizer_account_id
      WHERE e.status='approved' AND e.deleted_at IS NULL AND a.marketing_emails_opt_out = 0
        AND julianday(e.starts_at) - julianday('now') BETWEEN 1 AND ?
        AND julianday(e.created_at) <= julianday('now','-1 day')
        AND NOT EXISTS (
          SELECT 1 FROM ad_bookings b WHERE b.event_id=e.id
            AND ((b.status='pending_payment' AND julianday(b.created_at) > julianday('now','-1 day')) OR (b.status='active' AND (b.ends_at IS NULL OR julianday(b.ends_at) > julianday('now'))))
        )
      ORDER BY e.starts_at ASC
      LIMIT 100
    `).all(Math.max(...ORGANIZER_PROMO_STAGES_DAYS));
    if (!candidates.length) return;
    const packages = db.prepare(`
      SELECT name, description, placement, price_per_day_kes AS pricePerDayKes
      FROM ad_packages WHERE active=1 ORDER BY price_per_day_kes ASC
    `).all();
    if (!packages.length) return;

    for (const row of candidates) {
      const stage = ORGANIZER_PROMO_STAGES_DAYS.find((days) => row.daysLeft <= days);
      if (row.capacity && row.ticketsSold >= row.capacity) continue; // already sold out
      const logged = db.prepare(`
        SELECT status, created_at AS createdAt FROM organizer_promo_reminder_log WHERE event_id=? AND days_before=?
      `).get(row.id, stage);
      // Sent already, or failed less than 6 hours ago: try again later.
      if (logged && (logged.status === 'sent' || Date.parse(`${logged.createdAt.replace(' ', 'T')}Z`) > Date.now() - 6 * 3600000)) continue;
      const log = db.prepare(`
        INSERT INTO organizer_promo_reminder_log (event_id,days_before,status,error) VALUES (?,?,?,?)
        ON CONFLICT(event_id,days_before) DO UPDATE SET status=excluded.status,error=excluded.error,created_at=datetime('now')
      `);
      try {
        await reminderEmailGateway.sendOrganizerPromoReminder({
          idempotencyKey: `valor-organizer-promo-${row.id}-${stage}`,
          email: row.email,
          organizerName: row.organizerName,
          eventTitle: row.title,
          eventSlug: row.slug,
          startsAt: row.startsAt,
          timezone: row.timezone,
          city: row.city,
          posterUrl: absolutePosterUrl(row.posterUrl),
          daysRemaining: Math.max(1, Math.round(row.daysLeft)),
          ticketsSold: row.ticketsSold,
          capacity: row.capacity || null,
          viewsTotal: row.viewsTotal,
          viewsWeek: row.viewsWeek,
          packages,
          publicSiteUrl,
          promoteUrl: `${publicSiteUrl}/advertise.html?event=${encodeURIComponent(row.id)}#adBookingForm`,
          unsubscribeUrl: `${publicSiteUrl}/unsubscribe.html?token=${encodeURIComponent(unsubscribeToken(row.accountId))}`
        });
        log.run(row.id, stage, 'sent', '');
        summary.organizerRemindersSent += 1;
      } catch (error) {
        const message = String(error && error.message || 'Unknown reminder email error').slice(0, 500);
        log.run(row.id, stage, 'failed', message);
        console.error(`Organizer promotion email failed for event ${row.id}:`, message);
        summary.organizerRemindersFailed += 1;
      }
    }
  }

  app.locals.sendDueReminderEmails = async () => {
    const summary = {
      ticketRemindersSent: 0, ticketRemindersFailed: 0, viewRemindersSent: 0, viewRemindersFailed: 0,
      organizerRemindersSent: 0, organizerRemindersFailed: 0
    };
    if (!reminderEmailGateway.isConfigured()) return summary;
    await sendOrganizerPromoReminders(summary);

    for (const threshold of TICKET_REMINDER_THRESHOLDS_DAYS) {
      const candidates = db.prepare(`
        SELECT a.id AS accountId, a.email, a.display_name AS displayName,
          e.id AS eventId, e.title, e.slug, e.starts_at AS startsAt, e.timezone,
          e.venue_name AS venueName, e.city, SUM(o.quantity*o.admits) AS ticketCount
        FROM orders o
        JOIN accounts a ON a.id = o.account_id
        JOIN events e ON e.id = o.event_id
        WHERE o.order_type='ticket' AND o.status IN ('paid','confirmed')
          AND e.deleted_at IS NULL
          AND julianday(e.starts_at) > julianday('now')
          AND CAST(julianday(e.starts_at) - julianday('now') AS INTEGER) <= ?
          AND EXISTS (SELECT 1 FROM tickets t WHERE t.order_id = o.id)
          AND NOT EXISTS (
            SELECT 1 FROM ticket_reminder_log l
            WHERE l.account_id=a.id AND l.event_id=e.id AND l.days_before=? AND l.status='sent'
          )
        GROUP BY a.id, e.id
        LIMIT 200
      `).all(threshold, threshold);

      for (const row of candidates) {
        const daysRemaining = Math.max(0, Math.round((Date.parse(row.startsAt) - Date.now()) / 86400000));
        try {
          await reminderEmailGateway.sendTicketCountdown({
            idempotencyKey: `valor-ticket-reminder-${row.accountId}-${row.eventId}-${threshold}`,
            email: row.email,
            displayName: row.displayName,
            eventTitle: row.title,
            eventSlug: row.slug,
            startsAt: row.startsAt,
            timezone: row.timezone,
            venueName: row.venueName,
            city: row.city,
            ticketCount: row.ticketCount,
            daysRemaining,
            publicSiteUrl
          });
          db.prepare(`
            INSERT INTO ticket_reminder_log (account_id,event_id,days_before,status,error)
            VALUES (?,?,?,'sent','')
            ON CONFLICT(account_id,event_id,days_before) DO UPDATE SET status='sent',error='',created_at=datetime('now')
          `).run(row.accountId, row.eventId, threshold);
          summary.ticketRemindersSent += 1;
        } catch (error) {
          const message = String(error && error.message || 'Unknown reminder email error').slice(0, 500);
          db.prepare(`
            INSERT INTO ticket_reminder_log (account_id,event_id,days_before,status,error)
            VALUES (?,?,?,'failed',?)
            ON CONFLICT(account_id,event_id,days_before) DO UPDATE SET status='failed',error=excluded.error,created_at=datetime('now')
          `).run(row.accountId, row.eventId, threshold, message);
          console.error(`Ticket reminder email failed for account ${row.accountId}, event ${row.eventId}:`, message);
          summary.ticketRemindersFailed += 1;
        }
      }
    }

    const viewCandidates = db.prepare(`
      SELECT a.id AS accountId, a.email, a.display_name AS displayName,
        e.id AS eventId, e.title, e.slug, e.starts_at AS startsAt, e.timezone,
        e.venue_name AS venueName, e.city, e.poster_url AS posterUrl
      FROM event_views ev
      JOIN accounts a ON a.id = ev.account_id
      JOIN events e ON e.id = ev.event_id
      WHERE a.marketing_emails_opt_out = 0
        AND e.deleted_at IS NULL AND e.status = 'approved'
        AND julianday(e.starts_at) > julianday('now')
        AND ev.last_viewed_at <= datetime('now','-24 hours')
        AND ev.view_reminder_status != 'sent'
        AND NOT EXISTS (
          SELECT 1 FROM orders o2 WHERE o2.account_id=ev.account_id AND o2.event_id=ev.event_id
            AND o2.order_type='ticket' AND o2.status IN ('paid','confirmed')
        )
      LIMIT 200
    `).all();

    // "Top events" shown under the reminder: upcoming published events, promoted (Valor Ads) first,
    // then the most tickets sold.
    const topEvents = viewCandidates.length ? db.prepare(`
      SELECT e.*, (SELECT COUNT(*) FROM tickets t WHERE t.event_id=e.id) AS sold,
        EXISTS (SELECT 1 FROM ad_bookings b WHERE b.event_id=e.id AND b.status='active'
          AND (b.starts_at IS NULL OR julianday(b.starts_at) <= julianday('now')) AND (b.ends_at IS NULL OR julianday(b.ends_at) > julianday('now'))) AS promoted
      FROM events e
      WHERE e.status='approved' AND e.deleted_at IS NULL AND julianday(e.starts_at) > julianday('now')
      ORDER BY promoted DESC, sold DESC, e.starts_at ASC LIMIT 4
    `).all().map((row) => {
      const event = publicEvent(row);
      const prices = event.tickets.map((ticket) => Number(ticket.price)).filter((price) => Number.isFinite(price));
      return {
        id: event.id,
        title: event.title,
        url: `${publicSiteUrl}/event.html?slug=${encodeURIComponent(event.slug)}`,
        posterUrl: absolutePosterUrl(event.poster),
        startsAt: event.startsAt,
        timezone: event.timezone,
        city: event.city,
        fromPriceKes: prices.length ? Math.min(...prices) : null
      };
    }) : [];

    for (const row of viewCandidates) {
      const daysRemaining = Math.max(0, Math.round((Date.parse(row.startsAt) - Date.now()) / 86400000));
      try {
        await reminderEmailGateway.sendViewReminder({
          idempotencyKey: `valor-view-reminder-${row.accountId}-${row.eventId}`,
          email: row.email,
          displayName: row.displayName,
          eventTitle: row.title,
          eventSlug: row.slug,
          startsAt: row.startsAt,
          timezone: row.timezone,
          venueName: row.venueName,
          city: row.city,
          daysRemaining,
          publicSiteUrl,
          posterUrl: absolutePosterUrl(row.posterUrl),
          moreEvents: topEvents.filter((event) => event.id !== row.eventId).slice(0, 3),
          unsubscribeUrl: `${publicSiteUrl}/unsubscribe.html?token=${encodeURIComponent(unsubscribeToken(row.accountId))}`
        });
        db.prepare(`
          UPDATE event_views SET view_reminder_status='sent', view_reminder_attempted_at=datetime('now'), view_reminder_error=''
          WHERE account_id=? AND event_id=?
        `).run(row.accountId, row.eventId);
        summary.viewRemindersSent += 1;
      } catch (error) {
        const message = String(error && error.message || 'Unknown reminder email error').slice(0, 500);
        db.prepare(`
          UPDATE event_views SET view_reminder_status='failed', view_reminder_attempted_at=datetime('now'), view_reminder_error=?
          WHERE account_id=? AND event_id=?
        `).run(message, row.accountId, row.eventId);
        console.error(`Event view reminder email failed for account ${row.accountId}, event ${row.eventId}:`, message);
        summary.viewRemindersFailed += 1;
      }
    }

    return summary;
  };

  const origins = (process.env.ALLOWED_ORIGINS || 'http://localhost:8765,http://127.0.0.1:8765')
    .split(',').map((origin) => origin.trim()).filter(Boolean);
  app.use(cors((req, callback) => {
    const origin = req.get('Origin');
    const sameOrigin = origin && origin === `${req.protocol}://${req.get('host')}`;
    const localDevelopmentPublicRead = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin || '')
      && req.method === 'GET'
      && ['/api/events', '/api/ads/featured', '/api/promotions/featured', '/api/ads/hero', '/api/hero-highlights', '/api/health'].includes(req.path);
    if (!origin || origins.includes(origin) || sameOrigin || localDevelopmentPublicRead) {
      return callback(null, {
        origin: true,
        allowedHeaders: ['Content-Type','Authorization','X-Order-Access'],
        methods: ['GET','POST','PATCH','DELETE','OPTIONS']
      });
    }
    return callback(new Error('Origin is not allowed.'));
  }));
  app.post('/api/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res, next) => {
    if (!stripeGateway.isConfigured()) return res.status(503).send('Stripe webhooks are not configured.');
    let event;
    try {
      event = stripeGateway.constructWebhookEvent(req.body, req.get('stripe-signature'));
    } catch (error) {
      return res.status(400).send('Invalid Stripe webhook signature.');
    }
    try {
      processStripeWebhook(event);
      const orderId = event.data && event.data.object && event.data.object.metadata && event.data.object.metadata.orderId;
      if (typeof orderId === 'string') await deliverTicketEmail(orderId);
      return res.json({ received: true });
    } catch (error) {
      return next(error);
    }
  });
  app.use(express.json({ limit: '64kb' }));
  app.post('/api/nowpayments/ipn', (req, res, next) => {
    if (!nowpaymentsGateway.isConfigured()) {
      return res.status(503).json({ error: 'NOWPayments notifications are not configured.' });
    }
    const payload = req.body;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
        !nowpaymentsGateway.verifyIpn(payload, req.get('x-nowpayments-sig'))) {
      return res.status(400).json({ error: 'Invalid NOWPayments notification signature.' });
    }
    if (typeof payload.order_id !== 'string' || !['string','number'].includes(typeof payload.invoice_id) ||
        typeof payload.payment_status !== 'string') {
      return res.status(400).json({ error: 'Invalid NOWPayments notification payload.' });
    }
    try {
      const walletDeposit = db.prepare(`
        SELECT * FROM wallet_transactions WHERE id=? AND transaction_type='deposit'
      `).get(payload.order_id);
      if (walletDeposit && walletDeposit.nowpayments_invoice_id === String(payload.invoice_id)) {
        if (walletDeposit.status !== 'pending') return res.json({ received: true });
        const receivedPriceKes = Number(payload.price_amount);
        if (!Number.isFinite(receivedPriceKes) ||
            Math.round(receivedPriceKes * 100) !== Math.round(walletDeposit.nowpayments_price_amount_usd * 100) ||
            String(payload.price_currency).toLowerCase() !== 'usd') {
          db.prepare("UPDATE wallet_transactions SET status='review',description=? WHERE id=? AND status='pending'")
            .run('NOWPayments invoice total did not match this deposit; support review is required.', walletDeposit.id);
          return res.json({ received: true });
        }
        if (['failed','expired'].includes(payload.payment_status)) {
          db.prepare("UPDATE wallet_transactions SET status='failed',description=? WHERE id=? AND status='pending'")
            .run('NOWPayments crypto deposit was not completed.', walletDeposit.id);
          return res.json({ received: true });
        }
        if (payload.payment_status !== 'finished') return res.json({ received: true });
        db.prepare(`
          UPDATE wallet_transactions SET status='completed',description=?,completed_at=datetime('now')
          WHERE id=? AND status='pending'
        `).run('Crypto deposit confirmed by NOWPayments.', walletDeposit.id);
        return res.json({ received: true });
      }
      const sponsorshipPurchase = db.prepare(`
        SELECT * FROM sponsorship_purchases WHERE id=?
      `).get(payload.order_id);
      if (sponsorshipPurchase && sponsorshipPurchase.nowpayments_invoice_id === String(payload.invoice_id)) {
        if (sponsorshipPurchase.status !== 'pending') return res.json({ received: true });
        const receivedPriceKes = Number(payload.price_amount);
        if (!Number.isFinite(receivedPriceKes) ||
            Math.round(receivedPriceKes * 100) !== Math.round(sponsorshipPurchase.nowpayments_price_amount_usd * 100) ||
            String(payload.price_currency).toLowerCase() !== 'usd') {
          db.prepare("UPDATE sponsorship_purchases SET status='review',result_description=? WHERE id=? AND status='pending'")
            .run('NOWPayments invoice total did not match this sponsorship; support review is required.', sponsorshipPurchase.id);
          return res.json({ received: true });
        }
        if (['failed','expired'].includes(payload.payment_status)) {
          db.prepare("UPDATE sponsorship_purchases SET status='failed',result_description=? WHERE id=? AND status='pending'")
            .run('NOWPayments crypto payment was not completed.', sponsorshipPurchase.id);
          return res.json({ received: true });
        }
        if (payload.payment_status !== 'finished') return res.json({ received: true });
        const tierInfo = sponsorshipTiers[sponsorshipPurchase.tier];
        const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
        const endsAt = new Date(beginsAt.getTime() + tierInfo.days * 86400000);
        db.prepare(`
          UPDATE sponsorship_purchases SET status='active',starts_at=?,ends_at=?,result_description=?,paid_at=datetime('now')
          WHERE id=? AND status='pending'
        `).run(beginsAt.toISOString(), endsAt.toISOString(), 'Crypto sponsorship payment confirmed by NOWPayments.', sponsorshipPurchase.id);
        return res.json({ received: true });
      }
      const order = db.prepare(`
        SELECT * FROM orders
        WHERE id=? AND order_type IN ('ticket','ad') AND payment_method='nowpayments'
      `).get(payload.order_id);
      if (!order || order.nowpayments_invoice_id !== String(payload.invoice_id)) {
        return res.json({ received: true });
      }
      const receivedPrice = Number(payload.price_amount);
      if (!Number.isFinite(receivedPrice) ||
          Math.round(receivedPrice * 100) !== Math.round(order.nowpayments_price_amount_usd * 100) ||
          String(payload.price_currency).toLowerCase() !== 'usd') {
        db.prepare(`
          UPDATE orders SET status='review',result_description=?
          WHERE id=? AND status='pending'
        `).run('NOWPayments invoice total did not match this order; support review is required.', order.id);
        return res.json({ received: true });
      }
      if (['failed','expired'].includes(payload.payment_status)) {
        db.prepare(`
          UPDATE orders SET status='failed',result_description=?
          WHERE id=? AND status='pending'
        `).run('NOWPayments payment was not completed.', order.id);
        return res.json({ received: true });
      }
      if (payload.payment_status !== 'finished') {
        if (payload.payment_status === 'partially_paid') {
          db.prepare(`
            UPDATE orders SET result_description=?
            WHERE id=? AND status='pending'
          `).run('NOWPayments has received a partial payment. Complete the invoice payment to receive tickets.', order.id);
        }
        return res.json({ received: true });
      }
      db.transaction(() => {
        const current = db.prepare("SELECT * FROM orders WHERE id=? AND status='pending'").get(order.id);
        if (!current) return;
        if (current.order_type === 'ad' && current.ad_booking_id) {
          const booking = db.prepare('SELECT id,days FROM ad_bookings WHERE id=?').get(current.ad_booking_id);
          const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
          const endsAt = new Date(beginsAt.getTime() + booking.days * 86400000);
          db.prepare("UPDATE orders SET status='paid',result_description=?,paid_at=datetime('now') WHERE id=?")
            .run('Payment confirmed by NOWPayments.', current.id);
          db.prepare("UPDATE ad_bookings SET status='active',starts_at=?,ends_at=? WHERE id=?")
            .run(beginsAt.toISOString(), endsAt.toISOString(), booking.id);
          return;
        }
        if (current.event_id) {
          const eventRow = db.prepare('SELECT capacity FROM events WHERE id=?').get(current.event_id);
          if (eventRow && eventRow.capacity !== null) {
            const sold = db.prepare(`
              SELECT COALESCE(SUM(quantity*admits),0) AS total FROM orders
              WHERE event_id=? AND order_type='ticket' AND status IN ('paid','confirmed')
            `).get(current.event_id).total;
            if (sold + current.quantity * current.admits > eventRow.capacity) {
              db.prepare("UPDATE orders SET status='review',result_description=? WHERE id=?")
                .run('Crypto payment received but ticket capacity was reached; contact support for a refund.', current.id);
              return;
            }
          }
        }
        db.prepare("UPDATE orders SET status='paid',result_description=?,paid_at=datetime('now') WHERE id=?")
          .run('Payment confirmed by NOWPayments.', current.id);
        const insertTicket = db.prepare('INSERT INTO tickets (code,order_id,event_id,ticket_type) VALUES (?,?,?,?)');
        for (let ticket = 0; ticket < current.quantity * current.admits; ticket += 1) {
          insertTicket.run(crypto.randomUUID(), current.id, current.event_id, current.ticket_type);
        }
      })();
      const updated = db.prepare('SELECT status,order_type FROM orders WHERE id=?').get(order.id);
      if (updated && updated.status === 'paid' && updated.order_type === 'ticket') {
        deliverTicketEmail(order.id).catch((error) => {
          console.error(`Could not process ticket confirmation email for order ${order.id}:`, error);
        });
      }
      return res.json({ received: true });
    } catch (error) {
      return next(error);
    }
  });
  app.post('/api/paypal/webhook', async (req, res, next) => {
    if (!paypalGateway.isConfigured()) {
      return res.status(503).json({ error: 'PayPal notifications are not configured.' });
    }
    try {
      const event = await paypalGateway.verifyWebhookEvent(req.headers, req.body);
      if (!event) return res.status(400).json({ error: 'Invalid PayPal webhook signature.' });
      if (!['PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.DECLINED'].includes(event.event_type)) {
        return res.json({ received: true });
      }
      const resource = event.resource || {};
      const depositId = resource.custom_id;
      if (typeof depositId !== 'string' || !depositId) return res.json({ received: true });
      const deposit = db.prepare(`
        SELECT * FROM wallet_transactions WHERE id=? AND transaction_type='deposit' AND paypal_order_id IS NOT NULL
      `).get(depositId);
      if (deposit) {
        if (deposit.status !== 'pending') return res.json({ received: true });
        if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
          const amountValue = resource.amount && Number(resource.amount.value);
          if (!Number.isFinite(amountValue) ||
              Math.round(amountValue * 100) !== Math.round(deposit.paypal_amount_usd * 100) ||
              String(resource.amount && resource.amount.currency_code).toUpperCase() !== 'USD') {
            db.prepare("UPDATE wallet_transactions SET status='review',description=? WHERE id=? AND status='pending'")
              .run('PayPal webhook amount did not match this deposit; support review is required.', deposit.id);
            return res.json({ received: true });
          }
          db.prepare(`
            UPDATE wallet_transactions SET status='completed',description=?,completed_at=datetime('now')
            WHERE id=? AND status='pending'
          `).run('PayPal deposit confirmed by webhook.', deposit.id);
        } else {
          db.prepare("UPDATE wallet_transactions SET status='failed',description=? WHERE id=? AND status='pending'")
            .run('PayPal payment was not completed.', deposit.id);
        }
        return res.json({ received: true });
      }
      const sponsorshipPurchase = db.prepare(`
        SELECT * FROM sponsorship_purchases WHERE id=? AND paypal_order_id IS NOT NULL
      `).get(depositId);
      if (sponsorshipPurchase) {
        if (sponsorshipPurchase.status !== 'pending') return res.json({ received: true });
        if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
          const amountValue = resource.amount && Number(resource.amount.value);
          if (!Number.isFinite(amountValue) ||
              Math.round(amountValue * 100) !== Math.round(sponsorshipPurchase.paypal_amount_usd * 100) ||
              String(resource.amount && resource.amount.currency_code).toUpperCase() !== 'USD') {
            db.prepare("UPDATE sponsorship_purchases SET status='review',result_description=? WHERE id=? AND status='pending'")
              .run('PayPal webhook amount did not match this sponsorship; support review is required.', sponsorshipPurchase.id);
            return res.json({ received: true });
          }
          const tierInfo = sponsorshipTiers[sponsorshipPurchase.tier];
          const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
          const endsAt = new Date(beginsAt.getTime() + tierInfo.days * 86400000);
          db.prepare(`
            UPDATE sponsorship_purchases SET status='active',starts_at=?,ends_at=?,result_description=?,paid_at=datetime('now')
            WHERE id=? AND status='pending'
          `).run(beginsAt.toISOString(), endsAt.toISOString(), 'PayPal sponsorship payment confirmed by webhook.', sponsorshipPurchase.id);
        } else {
          db.prepare("UPDATE sponsorship_purchases SET status='failed',result_description=? WHERE id=? AND status='pending'")
            .run('PayPal payment was not completed.', sponsorshipPurchase.id);
        }
        return res.json({ received: true });
      }
      const order = db.prepare(`
        SELECT * FROM orders WHERE id=? AND order_type IN ('ticket','ad') AND paypal_order_id IS NOT NULL
      `).get(depositId);
      if (!order || order.status !== 'pending') return res.json({ received: true });
      if (event.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
        const amountValue = resource.amount && Number(resource.amount.value);
        if (!Number.isFinite(amountValue) ||
            Math.round(amountValue * 100) !== Math.round(order.paypal_amount_usd * 100) ||
            String(resource.amount && resource.amount.currency_code).toUpperCase() !== 'USD') {
          db.prepare("UPDATE orders SET status='review',result_description=? WHERE id=? AND status='pending'")
            .run('PayPal webhook amount did not match this order; support review is required.', order.id);
          return res.json({ received: true });
        }
        if (order.order_type === 'ticket') {
          completePaidTicketOrder(order.id, 'PayPal payment confirmed by webhook.');
          return res.json({ received: true });
        }
        db.transaction(() => {
          const current = db.prepare("SELECT * FROM orders WHERE id=? AND status='pending'").get(order.id);
          if (!current || !current.ad_booking_id) return;
          const booking = db.prepare('SELECT id,days FROM ad_bookings WHERE id=?').get(current.ad_booking_id);
          const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
          const endsAt = new Date(beginsAt.getTime() + booking.days * 86400000);
          db.prepare("UPDATE orders SET status='paid',result_description=?,paid_at=datetime('now') WHERE id=?")
            .run('PayPal payment confirmed by webhook.', current.id);
          db.prepare("UPDATE ad_bookings SET status='active',starts_at=?,ends_at=? WHERE id=?")
            .run(beginsAt.toISOString(), endsAt.toISOString(), booking.id);
        })();
      } else {
        db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
          .run('PayPal payment was not completed.', order.id);
      }
      return res.json({ received: true });
    } catch (error) {
      return next(error);
    }
  });
  app.use('/uploads/events', express.static(uploadDirectory, {
    fallthrough: false,
    maxAge: '1d',
    setHeaders(response) {
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    }
  }));
  app.use('/uploads/hero-ads', express.static(heroAdUploadDirectory, {
    fallthrough: false,
    maxAge: '1d',
    setHeaders(response) {
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    }
  }));
  app.use('/uploads/sponsorships', express.static(sponsorshipUploadDirectory, {
    fallthrough: false,
    maxAge: '1d',
    setHeaders(response) {
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    }
  }));

  const loginLimiter = createLoginLimiter();
  const accountLoginLimiter = createLoginLimiter(20);
  // Ten wrong passwords lock that email for 15 minutes, whichever IPs the guesses come from.
  const accountPasswordLockout = createFailureLockout({ maximumFailures: 10, windowMs: 15 * 60 * 1000 });
  const dummyAccountPasswordHash = require('bcryptjs').hashSync('valor-africa-account-timing-equaliser', 10);
  const submissionLimiter = createSubmissionLimiter();
  const partnerApplicationLimiter = createSubmissionLimiter(10, 'partnership applications');
  const partnerReferralLimiter = createSubmissionLimiter(1000, 'referral visits');
  const sponsorshipImpressionLimiter = createSubmissionLimiter(1000, 'sponsorship impressions');
  const sponsorshipClickLimiter = createSubmissionLimiter(1000, 'sponsorship clicks');
  const adBookingClickLimiter = createSubmissionLimiter(1000, 'promoted event clicks');
  const sponsorshipDeliveryLimiter = createSubmissionLimiter(20, 'sponsorship delivery reports');
  const eventViewLimiter = createSubmissionLimiter(1000, 'event views');
  const activityLimiter = createSubmissionLimiter(600, 'activity events');
  const consentChoiceLimiter = createSubmissionLimiter(50, 'cookie choices');
  const giftPurchaseLimiter = createSubmissionLimiter(8, 'gift purchases');
  const giftCodeAttemptLimiter = createSubmissionLimiter(10, 'gift-code attempts');
  const merchantApplicationLimiter = createSubmissionLimiter(5, 'gift merchant applications');
  const walletOtpAttempts = new Map();
  const walletEmailLinkAttempts = new Map();
  const accountCodeAttempts = new Map();
  function normalizedEmail(value) {
    if (typeof value !== 'string') return null;
    const email = value.trim().toLowerCase();
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  }

  function createAccountSession(accountId) {
    const token = crypto.randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM account_sessions WHERE expires_at <= datetime(\'now\')').run();
    db.prepare(`
      INSERT INTO account_sessions (token_hash,account_id,expires_at)
      VALUES (?,?,datetime('now','+30 days'))
    `).run(sha256(token), accountId);
    const account = db.prepare(`
      SELECT id,email,display_name AS displayName,email_verified_at AS emailVerifiedAt,
        marketing_emails_opt_out AS marketingEmailsOptOut
      FROM accounts WHERE id=?
    `).get(accountId);
    account.marketingEmailsOptOut = Boolean(account.marketingEmailsOptOut);
    return { accessToken: token, expiresIn: '30d', account };
  }

  function bearerToken(req) {
    const header = req.headers.authorization || '';
    return header.startsWith('Bearer ') ? header.slice(7) : '';
  }

  function findAccountForToken(token) {
    if (!token) return null;
    return db.prepare(`
      SELECT a.id,a.email,a.display_name AS displayName,a.email_verified_at AS emailVerifiedAt,
        a.marketing_emails_opt_out AS marketingEmailsOptOut,
        s.token_hash AS sessionTokenHash
      FROM account_sessions s JOIN accounts a ON a.id=s.account_id
      WHERE s.token_hash=? AND s.expires_at > datetime('now')
    `).get(sha256(token)) || null;
  }

  function requireAccount(req, res, next) {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: 'Sign in to your Valor Africa account to continue.' });
    const account = findAccountForToken(token);
    if (!account) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
    req.account = account;
    next();
  }

  function requirePartnerTermsAcknowledgement(req, res, next) {
    const acknowledgement = db.prepare(`
      SELECT 1 FROM partner_terms_acknowledgements
      WHERE account_id=? AND terms_version=?
    `).get(req.account.id, PARTNER_TERMS_VERSION);
    if (!acknowledgement) {
      return res.status(428).json({
        error: 'Review and acknowledge the current partner terms before continuing.',
        termsVersion: PARTNER_TERMS_VERSION
      });
    }
    next();
  }

  const artistMarketplace = registerArtistMarketplaceRoutes(app, {
    db,
    requireAccount,
    requireAdmin,
    requirePartnerTermsAcknowledgement,
    paymentGateway,
    bookingEmailGateway: options.artistBookingEmail,
    publicSiteUrl,
    createSubmissionLimiter,
    paymentsEnabled: artistBookingsPaymentsEnabled
  });
  app.locals.artistBookingsPaymentsEnabled = artistBookingsPaymentsEnabled;
  app.locals.retryPendingArtistBookingEmails = artistMarketplace.retryPendingBookingEmails;

  function optionalAccount(req, res, next) {
    if (!req.headers.authorization) return next();
    return requireAccount(req, res, next);
  }

  function accountCodeLimiter(req, res, next) {
    const email = normalizedEmail(req.body && req.body.email);
    if (!email) return res.status(400).json({ error: 'Enter a valid email address.' });
    const now = Date.now();
    for (const [key, entry] of accountCodeAttempts) {
      if (now - entry.startedAt >= 15 * 60 * 1000) accountCodeAttempts.delete(key);
    }
    const limits = [
      { key: `email:${email}`, maximum: 3 },
      { key: `ip:${req.ip}`, maximum: 20 }
    ];
    if (limits.some(({ key, maximum }) => accountCodeAttempts.get(key)?.count >= maximum)) {
      return res.status(429).json({ error: 'Too many email code requests. Try again in 15 minutes.' });
    }
    for (const { key } of limits) {
      const entry = accountCodeAttempts.get(key);
      accountCodeAttempts.set(key, entry
        ? { startedAt: entry.startedAt, count: entry.count + 1 }
        : { startedAt: now, count: 1 });
    }
    req.accountEmail = email;
    next();
  }

  async function issueAccountCode(email, purpose) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const codeHash = sha256(`${process.env.JWT_SECRET}:${email}:${purpose}:${code}`);
    db.prepare(`
      INSERT INTO account_email_codes (email,purpose,code_hash,attempts,expires_at)
      VALUES (?,?,?,0,datetime('now','+10 minutes'))
      ON CONFLICT(email,purpose) DO UPDATE SET code_hash=excluded.code_hash,attempts=0,
        expires_at=excluded.expires_at,created_at=datetime('now')
    `).run(email, purpose, codeHash);
    try {
      await emailGateway.sendCode(email, code, purpose);
    } catch (error) {
      db.prepare('DELETE FROM account_email_codes WHERE email=? AND purpose=? AND code_hash=?')
        .run(email, purpose, codeHash);
      throw error;
    }
  }

  function verifyAccountCode(email, purpose, code) {
    const record = db.prepare(`
      SELECT code_hash,attempts FROM account_email_codes
      WHERE email=? AND purpose=? AND expires_at > datetime('now')
    `).get(email, purpose);
    if (!record) return false;
    const actual = Buffer.from(record.code_hash);
    const expected = Buffer.from(sha256(`${process.env.JWT_SECRET}:${email}:${purpose}:${code}`));
    if (actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) return true;
    db.prepare('UPDATE account_email_codes SET attempts=attempts+1 WHERE email=? AND purpose=?').run(email, purpose);
    if (record.attempts + 1 >= 5) {
      db.prepare('DELETE FROM account_email_codes WHERE email=? AND purpose=?').run(email, purpose);
    }
    return false;
  }

  function phoneLinkOtpLimiter(req, res, next) {
    const phone = normalizePhone(req.body && req.body.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a valid Kenyan mobile number.' });
    const now = Date.now();
    for (const [key, entry] of walletOtpAttempts) {
      if (now - entry.startedAt >= 15 * 60 * 1000) walletOtpAttempts.delete(key);
    }
    const limits = [
      { key: `phone:${phone}`, maximum: 3 },
      { key: `ip:${req.ip}`, maximum: 20 }
    ];
    for (const limit of limits) {
      const entry = walletOtpAttempts.get(limit.key);
      if (entry && entry.count >= limit.maximum) {
        return res.status(429).json({ error: 'Too many phone verification code requests. Try again in 15 minutes.' });
      }
    }
    for (const limit of limits) {
      const entry = walletOtpAttempts.get(limit.key);
      walletOtpAttempts.set(limit.key, entry
        ? { startedAt: entry.startedAt, count: entry.count + 1 }
        : { startedAt: now, count: 1 });
    }
    req.linkPhone = phone;
    next();
  }

  function walletEmailLinkLimiter(req, res, next) {
    const phone = normalizePhone(req.body && req.body.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a valid Kenyan mobile number.' });
    const now = Date.now();
    for (const [key, entry] of walletEmailLinkAttempts) {
      if (now - entry.startedAt >= 15 * 60 * 1000) walletEmailLinkAttempts.delete(key);
    }
    const limits = [
      { key: `phone:${phone}`, maximum: 3 },
      { key: `account:${req.account.id}`, maximum: 5 },
      { key: `ip:${req.ip}`, maximum: 20 }
    ];
    for (const limit of limits) {
      const entry = walletEmailLinkAttempts.get(limit.key);
      if (entry && entry.count >= limit.maximum) {
        return res.status(429).json({ error: 'Too many wallet verification code requests. Try again in 15 minutes.' });
      }
    }
    for (const limit of limits) {
      const entry = walletEmailLinkAttempts.get(limit.key);
      walletEmailLinkAttempts.set(limit.key, entry
        ? { startedAt: entry.startedAt, count: entry.count + 1 }
        : { startedAt: now, count: 1 });
    }
    req.linkPhone = phone;
    next();
  }

  function walletForAccount(accountId) {
    return db.prepare('SELECT id,phone,account_type AS accountType,created_at AS createdAt FROM wallets WHERE account_id=?')
      .get(accountId) || null;
  }

  function walletSnapshot(walletId) {
    if (!walletId) return { wallet: null, balanceKes: 0, transactions: [] };
    const wallet = db.prepare('SELECT id,phone,account_type AS accountType,created_at AS createdAt FROM wallets WHERE id=?').get(walletId);
    const balance = walletAvailableBalance(walletId);
    const ledgerBalance = db.prepare("SELECT COALESCE(SUM(amount_kes),0) AS balance FROM wallet_transactions WHERE wallet_id=? AND status='completed'").get(walletId).balance;
    const pendingWithdrawals = db.prepare("SELECT COALESCE(SUM(amount_kes),0) AS amount FROM wallet_withdrawal_requests WHERE wallet_id=? AND status='pending'").get(walletId).amount;
    const transactions = db.prepare(`
      SELECT id,transaction_type AS type,amount_kes AS amountKes,status,receipt,description,created_at AS createdAt
      FROM wallet_transactions WHERE wallet_id=? ORDER BY created_at DESC,id DESC LIMIT 30
    `).all(walletId);
    return { wallet, balanceKes: balance, ledgerBalanceKes: ledgerBalance, pendingWithdrawalsKes: pendingWithdrawals, transactions };
  }

  function walletAvailableBalance(walletId) {
    if (!walletId) return 0;
    const ledgerBalance = db.prepare("SELECT COALESCE(SUM(amount_kes),0) AS balance FROM wallet_transactions WHERE wallet_id=? AND status='completed'").get(walletId).balance;
    const pendingWithdrawals = db.prepare("SELECT COALESCE(SUM(amount_kes),0) AS amount FROM wallet_withdrawal_requests WHERE wallet_id=? AND status='pending'").get(walletId).amount;
    return Math.max(0, ledgerBalance - pendingWithdrawals);
  }

  function recordWalletTransaction(walletId, amountKes, transactionType, referenceType, referenceId, description) {
    db.prepare(`
      INSERT INTO wallet_transactions (
        id,wallet_id,reference_type,reference_id,transaction_type,amount_kes,status,description,completed_at
      ) VALUES (?,?,?,?,?,?,'completed',?,datetime('now'))
    `).run(
      crypto.randomUUID(), walletId, referenceType, referenceId, transactionType, amountKes, description
    );
  }

  function addGiftCardLedgerEntry(cardId, transactionType, amountKes, accountId, referenceId, description) {
    db.prepare(`
      INSERT INTO gift_card_ledger (id,gift_card_id,transaction_type,amount_kes,account_id,reference_id,description)
      VALUES (?,?,?,?,?,?,?)
    `).run(crypto.randomUUID(), cardId, transactionType, amountKes, accountId, referenceId, description);
  }

  const imageUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 22, parts: 23, fieldSize: 10000 },
    fileFilter(req, file, callback) {
      const allowed = new Set(['image/jpeg','image/png','image/gif','image/webp']);
      if (allowed.has(file.mimetype)) return callback(null, true);
      const error = new Error('Upload a JPEG, PNG, GIF, or WebP event poster.');
      error.status = 400;
      return callback(error);
    }
  }).single('eventImage');
  const heroMediaUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 100 * 1024 * 1024, files: 1, fields: 12, parts: 14, fieldSize: 10000 },
    fileFilter(req, file, callback) {
      if (file.fieldname === 'videoFile' && ['video/mp4','video/webm'].includes(file.mimetype)) {
        return callback(null, true);
      }
      if (file.fieldname === 'imageFile' && ['image/jpeg','image/png','image/gif','image/webp'].includes(file.mimetype)) {
        return callback(null, true);
      }
      const error = new Error(file.fieldname === 'imageFile'
        ? 'Upload a JPG, PNG, GIF, or WebP image.'
        : 'Upload an MP4 or WebM hero video.');
      error.status = 400;
      return callback(error);
    }
  }).fields([{ name: 'videoFile', maxCount: 1 }, { name: 'imageFile', maxCount: 1 }]);
  const sponsorshipMediaUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 100 * 1024 * 1024, files: 2, fields: 16, parts: 18, fieldSize: 10000 },
    fileFilter(req, file, callback) {
      if (file.fieldname === 'videoFile' && ['video/mp4','video/webm'].includes(file.mimetype)) {
        return callback(null, true);
      }
      if (file.fieldname === 'imageFile' && ['image/jpeg','image/png','image/gif','image/webp'].includes(file.mimetype)) {
        return callback(null, true);
      }
      const error = new Error(file.fieldname === 'imageFile'
        ? 'Upload a JPG, PNG, GIF, or WebP image.'
        : 'Upload an MP4 or WebM billboard video.');
      error.status = 400;
      return callback(error);
    }
  }).fields([{ name: 'videoFile', maxCount: 1 }, { name: 'imageFile', maxCount: 1 }]);

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true,
      tiktokPixelId: process.env.TIKTOK_PIXEL_ID || '',
      paymentsConfigured: paymentGateway.isConfigured(),
      mpesaEnvironment: typeof paymentGateway.environment === 'function' ? paymentGateway.environment() : null,
      stripePaymentsConfigured: stripeGateway.isConfigured(),
      nowpaymentsConfigured: nowpaymentsGateway.isConfigured(),
      nowpaymentsKesPerUsd: typeof nowpaymentsGateway.kesPerUsdRate === 'function'
        ? nowpaymentsGateway.kesPerUsdRate()
        : null,
      paypalConfigured: paypalGateway.isConfigured(),
      paypalEnvironment: typeof paypalGateway.environment === 'function' ? paypalGateway.environment() : null,
      paypalKesPerUsd: typeof paypalGateway.kesPerUsdRate === 'function' ? paypalGateway.kesPerUsdRate() : null,
      googlePayConfigured: braintreeGateway.isConfigured(),
      googlePayEnvironment: typeof braintreeGateway.environment === 'function' ? braintreeGateway.environment() : null,
      googlePayKesPerUsd: typeof braintreeGateway.kesPerUsdRate === 'function'
        ? braintreeGateway.kesPerUsdRate()
        : null,
      applePayConfigured: braintreeGateway.isApplePayConfigured(),
      applePayEnvironment: typeof braintreeGateway.environment === 'function' ? braintreeGateway.environment() : null,
      applePayKesPerUsd: typeof braintreeGateway.kesPerUsdRate === 'function'
        ? braintreeGateway.kesPerUsdRate()
        : null,
      phoneLinkSmsConfigured: smsGateway.isConfigured(),
      emailAuthConfigured: emailGateway.isConfigured(),
      ticketEmailsConfigured: ticketEmailGateway.isConfigured(),
      googleAuthConfigured: Boolean(googleClientId)
    });
  });

  app.post('/api/payments/googlepay/client-token', requireAccount, async (req, res) => {
    if (!braintreeGateway.isConfigured()) {
      return res.status(503).json({ error: 'Google Pay is not enabled yet. Braintree credentials and Google Pay setup are required.' });
    }
    try {
      const clientToken = await braintreeGateway.generateClientToken();
      if (typeof clientToken !== 'string' || !clientToken) {
        throw new Error('Braintree did not return a client token.');
      }
      return res.json({
        clientToken,
        environment: braintreeGateway.environment(),
        googleMerchantId: typeof braintreeGateway.googleMerchantId === 'function'
          ? braintreeGateway.googleMerchantId()
          : null
      });
    } catch (error) {
      console.error('Braintree client token could not be generated:', error.message);
      return res.status(502).json({ error: 'Google Pay could not be prepared. Please try another payment method.' });
    }
  });

  app.post('/api/payments/applepay/client-token', requireAccount, async (req, res) => {
    if (!braintreeGateway.isApplePayConfigured()) {
      return res.status(503).json({ error: 'Apple Pay is not enabled yet. Configure Braintree and complete Apple Pay merchant setup first.' });
    }
    try {
      const clientToken = await braintreeGateway.generateClientToken();
      if (typeof clientToken !== 'string' || !clientToken) {
        throw new Error('Braintree did not return a client token.');
      }
      return res.json({
        clientToken,
        environment: braintreeGateway.environment()
      });
    } catch (error) {
      console.error('Braintree Apple Pay client token could not be generated:', error.message);
      return res.status(502).json({ error: 'Apple Pay could not be prepared. Please try another payment method.' });
    }
  });

  function linkWalletToAccount(accountId, phone, accountType, deletePendingCode) {
    return db.transaction(() => {
      const accountWallet = walletForAccount(accountId);
      if (accountWallet) throw Object.assign(new Error('A phone wallet is already linked to your account.'), { statusCode: 409 });
      const currentWallet = db.prepare('SELECT id,account_id FROM wallets WHERE phone=?').get(phone);
      if (currentWallet && currentWallet.account_id && currentWallet.account_id !== accountId) {
        throw Object.assign(new Error('This phone wallet is already linked to another account.'), { statusCode: 409 });
      }
      deletePendingCode();
      if (currentWallet) {
        db.prepare('UPDATE wallets SET account_id=? WHERE id=? AND account_id IS NULL').run(accountId, currentWallet.id);
        return db.prepare('SELECT id FROM wallets WHERE account_id=?').get(accountId);
      }
      const walletId = crypto.randomUUID();
      db.prepare('INSERT INTO wallets (id,phone,account_type,account_id) VALUES (?,?,?,?)')
        .run(walletId, phone, accountType, accountId);
      return { id: walletId };
    })();
  }

  app.post('/api/account/phone/otp', requireAccount, phoneLinkOtpLimiter, async (req, res) => {
    if (walletForAccount(req.account.id)) {
      return res.status(409).json({ error: 'A phone wallet is already linked to your account.' });
    }
    if (!smsGateway.isConfigured()) {
      return res.status(503).json({ error: "Phone verification is unavailable until Africa's Talking SMS is configured." });
    }
    const existing = db.prepare('SELECT account_id FROM wallets WHERE phone=?').get(req.linkPhone);
    if (existing && existing.account_id && existing.account_id !== req.account.id) {
      return res.status(409).json({ error: 'This phone wallet is already linked to another account.' });
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const codeHash = sha256(`${process.env.JWT_SECRET}:${req.account.id}:${req.linkPhone}:${code}`);
    db.prepare(`
      INSERT INTO wallet_otps (phone,code_hash,attempts,expires_at)
      VALUES (?,?,0,datetime('now','+5 minutes'))
      ON CONFLICT(phone) DO UPDATE SET code_hash=excluded.code_hash,attempts=0,
        expires_at=excluded.expires_at,created_at=datetime('now')
    `).run(req.linkPhone, codeHash);
    try {
      await smsGateway.sendOtp(req.linkPhone, code);
    } catch (error) {
      db.prepare('DELETE FROM wallet_otps WHERE phone=? AND code_hash=?').run(req.linkPhone, codeHash);
      console.error('Wallet phone verification code could not be sent:', error.message);
      return res.status(502).json({ error: 'Could not send a verification code. Check the phone number and try again.' });
    }
    return res.status(202).json({ message: 'A verification code has been sent to your phone.' });
  });

  app.post('/api/account/phone/verify', requireAccount, async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    const code = req.body && req.body.code;
    const accountType = req.body && req.body.accountType || 'buyer';
    if (!phone || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter your Kenyan mobile number and the six-digit code.' });
    }
    if (!['buyer','organizer','both'].includes(accountType)) {
      return res.status(400).json({ error: 'Choose buyer, organizer, or both as your account type.' });
    }
    if (walletForAccount(req.account.id)) {
      return res.status(409).json({ error: 'A phone wallet is already linked to your account.' });
    }
    const existing = db.prepare('SELECT id,account_id FROM wallets WHERE phone=?').get(phone);
    if (existing && existing.account_id && existing.account_id !== req.account.id) {
      return res.status(409).json({ error: 'This phone wallet is already linked to another account.' });
    }
    const otp = db.prepare('SELECT code_hash,attempts FROM wallet_otps WHERE phone=? AND expires_at > datetime(\'now\')').get(phone);
    if (!otp) return res.status(401).json({ error: 'That verification code has expired. Request a new one.' });
    const expectedHash = sha256(`${process.env.JWT_SECRET}:${req.account.id}:${phone}:${code}`);
    const actual = Buffer.from(otp.code_hash);
    const expected = Buffer.from(expectedHash);
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      db.prepare('UPDATE wallet_otps SET attempts=attempts+1 WHERE phone=?').run(phone);
      if (otp.attempts + 1 >= 5) db.prepare('DELETE FROM wallet_otps WHERE phone=?').run(phone);
      return res.status(401).json({ error: 'That verification code is incorrect or expired.' });
    }
    let wallet;
    try {
      wallet = linkWalletToAccount(req.account.id, phone, accountType, () => {
        db.prepare('DELETE FROM wallet_otps WHERE phone=?').run(phone);
      });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      throw error;
    }
    return res.json({ linked: true, ...walletSnapshot(wallet.id) });
  });

  app.post('/api/account/wallet/email-code', requireAccount, walletEmailLinkLimiter, async (req, res) => {
    if (walletForAccount(req.account.id)) {
      return res.status(409).json({ error: 'A phone wallet is already linked to your account.' });
    }
    if (!emailGateway.isConfigured()) {
      return res.status(503).json({ error: 'Email verification is unavailable until Resend is configured.' });
    }
    const existing = db.prepare('SELECT account_id FROM wallets WHERE phone=?').get(req.linkPhone);
    if (existing && existing.account_id && existing.account_id !== req.account.id) {
      return res.status(409).json({ error: 'This phone wallet is already linked to another account.' });
    }
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const codeHash = sha256(`${process.env.JWT_SECRET}:${req.account.id}:${req.linkPhone}:${code}`);
    db.prepare(`
      INSERT INTO wallet_email_codes (account_id,phone,code_hash,attempts,expires_at)
      VALUES (?,?,?,0,datetime('now','+10 minutes'))
      ON CONFLICT(account_id,phone) DO UPDATE SET code_hash=excluded.code_hash,attempts=0,
        expires_at=excluded.expires_at,created_at=datetime('now')
    `).run(req.account.id, req.linkPhone, codeHash);
    try {
      await emailGateway.sendCode(req.account.email, code, 'wallet_link', { phone: req.linkPhone });
    } catch (error) {
      db.prepare('DELETE FROM wallet_email_codes WHERE account_id=? AND phone=? AND code_hash=?')
        .run(req.account.id, req.linkPhone, codeHash);
      console.error('Wallet email verification code could not be sent:', error.message);
      return res.status(502).json({ error: 'Could not send a verification code. Please try again shortly.' });
    }
    return res.status(202).json({ message: `A verification code has been sent to ${req.account.email}.` });
  });

  app.post('/api/account/wallet/email-verify', requireAccount, async (req, res) => {
    const phone = normalizePhone(req.body && req.body.phone);
    const code = req.body && req.body.code;
    const accountType = req.body && req.body.accountType || 'buyer';
    if (!phone || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter the Kenyan mobile number and the six-digit code.' });
    }
    if (!['buyer','organizer','both'].includes(accountType)) {
      return res.status(400).json({ error: 'Choose buyer, organizer, or both as your account type.' });
    }
    if (walletForAccount(req.account.id)) {
      return res.status(409).json({ error: 'A phone wallet is already linked to your account.' });
    }
    const existing = db.prepare('SELECT id,account_id FROM wallets WHERE phone=?').get(phone);
    if (existing && existing.account_id && existing.account_id !== req.account.id) {
      return res.status(409).json({ error: 'This phone wallet is already linked to another account.' });
    }
    const emailCode = db.prepare(`
      SELECT code_hash,attempts FROM wallet_email_codes WHERE account_id=? AND phone=? AND expires_at > datetime('now')
    `).get(req.account.id, phone);
    if (!emailCode) return res.status(401).json({ error: 'That verification code has expired. Request a new one.' });
    const expectedHash = sha256(`${process.env.JWT_SECRET}:${req.account.id}:${phone}:${code}`);
    const actual = Buffer.from(emailCode.code_hash);
    const expected = Buffer.from(expectedHash);
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
      db.prepare('UPDATE wallet_email_codes SET attempts=attempts+1 WHERE account_id=? AND phone=?').run(req.account.id, phone);
      if (emailCode.attempts + 1 >= 5) {
        db.prepare('DELETE FROM wallet_email_codes WHERE account_id=? AND phone=?').run(req.account.id, phone);
      }
      return res.status(401).json({ error: 'That verification code is incorrect or expired.' });
    }
    let wallet;
    try {
      wallet = linkWalletToAccount(req.account.id, phone, accountType, () => {
        db.prepare('DELETE FROM wallet_email_codes WHERE account_id=? AND phone=?').run(req.account.id, phone);
      });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      throw error;
    }
    return res.json({ linked: true, ...walletSnapshot(wallet.id) });
  });

  app.get('/api/wallet', requireAccount, (req, res) => {
    const wallet = walletForAccount(req.account.id);
    res.json({ linked: Boolean(wallet), ...walletSnapshot(wallet && wallet.id) });
  });

  app.post('/api/wallet/withdrawals', requireAccount, (req, res) => {
    const wallet = walletForAccount(req.account.id);
    if (!wallet) return res.status(409).json({ error: 'Link and verify your phone wallet before requesting a withdrawal.' });
    const amountKes = Number(req.body?.amountKes);
    if (!Number.isSafeInteger(amountKes) || amountKes < 100 || amountKes > 150000) {
      return res.status(400).json({ error: 'Request a withdrawal from KES 100 to KES 150,000.' });
    }
    const availableBalance = walletAvailableBalance(wallet.id);
    if (amountKes > availableBalance) {
      return res.status(402).json({ error: `Your available wallet balance is KES ${availableBalance.toLocaleString('en-KE')}.` });
    }
    const existingPending = db.prepare("SELECT id FROM wallet_withdrawal_requests WHERE wallet_id=? AND status='pending'").get(wallet.id);
    if (existingPending) return res.status(409).json({ error: 'You already have a pending withdrawal request.' });
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO wallet_withdrawal_requests (
        id,wallet_id,account_id,amount_kes,destination_phone,status
      ) VALUES (?,?,?,?,?, 'pending')
    `).run(id, wallet.id, req.account.id, amountKes, wallet.phone);
    res.status(201).json({
      id,
      amountKes,
      destinationPhone: wallet.phone,
      status: 'pending',
      message: 'Withdrawal request submitted. An admin will review it before transfer.'
    });
  });

  app.get('/api/wallet/withdrawals', requireAccount, (req, res) => {
    const wallet = walletForAccount(req.account.id);
    if (!wallet) return res.json({ requests: [] });
    const requests = db.prepare(`
      SELECT id,amount_kes AS amountKes,destination_phone AS destinationPhone,status,
        admin_note AS adminNote,transfer_reference AS transferReference,
        requested_at AS requestedAt,reviewed_at AS reviewedAt
      FROM wallet_withdrawal_requests WHERE wallet_id=? ORDER BY requested_at DESC,id DESC
    `).all(wallet.id);
    res.json({ requests, availableBalanceKes: walletAvailableBalance(wallet.id) });
  });

  app.get('/api/wallet/withdrawals/admin', requireAdmin, (req, res) => {
    const requests = db.prepare(`
      SELECT w.id,w.wallet_id AS walletId,w.account_id AS accountId,w.amount_kes AS amountKes,
        w.destination_phone AS destinationPhone,w.status,w.admin_note AS adminNote,
        w.transfer_reference AS transferReference,w.requested_at AS requestedAt,w.reviewed_at AS reviewedAt,
        wa.phone AS walletPhone,a.email,a.display_name AS displayName
      FROM wallet_withdrawal_requests w
      JOIN wallets wa ON wa.id=w.wallet_id
      JOIN accounts a ON a.id=w.account_id
      ORDER BY CASE w.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
        w.requested_at DESC
    `).all();
    res.json({ requests });
  });

  app.patch('/api/wallet/withdrawals/admin/:id', requireAdmin, async (req, res) => {
    const status = req.body?.status;
    if (!['approved','rejected'].includes(status)) {
      return res.status(400).json({ error: 'Choose approved or rejected.' });
    }
    const request = db.prepare(`
      SELECT w.*,a.email,a.display_name AS displayName
      FROM wallet_withdrawal_requests w JOIN accounts a ON a.id=w.account_id
      WHERE w.id=?
    `).get(req.params.id);
    if (!request) return res.status(404).json({ error: 'Withdrawal request not found.' });
    if (request.status !== 'pending') return res.status(409).json({ error: 'This withdrawal request has already been reviewed.' });
    const adminNote = typeof req.body?.adminNote === 'string' ? req.body.adminNote.trim().slice(0, 500) : '';
    const transferReference = typeof req.body?.transferReference === 'string' ? req.body.transferReference.trim().slice(0, 120) : '';
    if (status === 'approved' && !transferReference) {
      return res.status(400).json({ error: 'Enter the M-Pesa or transfer reference after sending the payout.' });
    }
    if (status === 'approved') {
      const ledgerBalance = db.prepare("SELECT COALESCE(SUM(amount_kes),0) AS balance FROM wallet_transactions WHERE wallet_id=? AND status='completed'")
        .get(request.wallet_id).balance;
      const otherPending = db.prepare("SELECT COALESCE(SUM(amount_kes),0) AS amount FROM wallet_withdrawal_requests WHERE wallet_id=? AND status='pending' AND id<>?")
        .get(request.wallet_id, request.id).amount;
      if (ledgerBalance - otherPending < request.amount_kes) {
        return res.status(409).json({ error: 'The buyer no longer has enough available wallet balance.' });
      }
      db.transaction(() => {
        db.prepare(`
          UPDATE wallet_withdrawal_requests
          SET status='approved',admin_note=?,transfer_reference=?,reviewed_at=datetime('now'),admin_id=?
          WHERE id=? AND status='pending'
        `).run(adminNote, transferReference, Number(req.admin.sub), request.id);
        db.prepare(`
          INSERT INTO wallet_transactions (
            id,wallet_id,reference_type,reference_id,transaction_type,amount_kes,status,description,completed_at
          ) VALUES (?, ?, 'withdrawal', ?, 'withdrawal', ?, 'completed', ?, datetime('now'))
        `).run(
          crypto.randomUUID(), request.wallet_id, request.id, -request.amount_kes,
          `Withdrawal approved. Transfer reference: ${transferReference}`
        );
      })();
    } else {
      db.prepare(`
        UPDATE wallet_withdrawal_requests
        SET status='rejected',admin_note=?,reviewed_at=datetime('now'),admin_id=?
        WHERE id=? AND status='pending'
      `).run(adminNote || 'Withdrawal request rejected.', Number(req.admin.sub), request.id);
    }
    const updated = db.prepare('SELECT status,admin_note AS adminNote,transfer_reference AS transferReference,reviewed_at AS reviewedAt FROM wallet_withdrawal_requests WHERE id=?').get(request.id);
    let emailSent = false;
    if (typeof emailGateway.sendWalletWithdrawal === 'function' && emailGateway.isConfigured()) {
      try {
        await emailGateway.sendWalletWithdrawal(request.email, {
          amountKes: request.amount_kes,
          status,
          adminNote: updated.adminNote,
          transferReference: updated.transferReference
        });
        emailSent = true;
      } catch (error) {
        console.error('Wallet withdrawal status email could not be sent:', error.message);
      }
    }
    res.json({ id: request.id, ...updated, emailSent });
  });

  app.get('/api/wallet/admin/paid-tickets-refund-preview', requireAdmin, (req, res) => {
    const eligible = db.prepare(`
      SELECT o.id,o.account_id AS accountId,o.phone,o.amount_kes AS amountKes,o.created_at AS createdAt,
        a.email,a.display_name AS displayName
      FROM orders o
      LEFT JOIN accounts a ON a.id=o.account_id
      WHERE o.order_type='ticket' AND o.status IN ('paid','confirmed') AND o.amount_kes>0
      ORDER BY o.created_at DESC,o.id DESC
    `).all();
    const alreadyCredited = eligible.filter((order) =>
      db.prepare("SELECT 1 FROM wallet_transactions WHERE reference_type='ticket_refund' AND reference_id=?").get(order.id)
    ).length;
    res.json({
      eligibleCount: eligible.length,
      alreadyCreditedCount: alreadyCredited,
      remainingCount: eligible.length - alreadyCredited,
      remainingKes: eligible
        .filter((order) => !db.prepare("SELECT 1 FROM wallet_transactions WHERE reference_type='ticket_refund' AND reference_id=?").get(order.id))
        .reduce((total, order) => total + order.amountKes, 0)
    });
  });

  app.post('/api/wallet/admin/refund-paid-tickets', requireAdmin, async (req, res) => {
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    if (!description || description.length > 500) {
      return res.status(400).json({ error: 'Enter a refund reason (500 characters maximum).' });
    }
    const orders = db.prepare(`
      SELECT o.id,o.account_id AS accountId,o.phone,o.amount_kes AS amountKes,
        a.email,a.display_name AS displayName
      FROM orders o
      LEFT JOIN accounts a ON a.id=o.account_id
      WHERE o.order_type='ticket' AND o.status IN ('paid','confirmed') AND o.amount_kes>0
      ORDER BY o.created_at DESC,o.id DESC
    `).all();
    let creditedCount = 0;
    let skippedCount = 0;
    let creditedKes = 0;
    let failedCount = 0;
    const failures = [];

    for (const order of orders) {
      try {
        const alreadyCredited = db.prepare(
          "SELECT 1 FROM wallet_transactions WHERE reference_type='ticket_refund' AND reference_id=?"
        ).get(order.id);
        if (alreadyCredited) {
          skippedCount += 1;
          continue;
        }
        let wallet = order.accountId ? walletForAccount(order.accountId) : null;
        if (!wallet && order.phone) {
          let phone;
          try {
            phone = normalizePhone(order.phone);
          } catch (error) {
            phone = '';
          }
          if (phone) {
            wallet = db.prepare('SELECT id,phone,account_type AS accountType,account_id AS accountId FROM wallets WHERE phone=?').get(phone);
            if (!wallet) {
              const walletId = crypto.randomUUID();
              db.prepare(`
                INSERT INTO wallets (id,phone,account_type,account_id)
                VALUES (?, ?, 'buyer', ?)
              `).run(walletId, phone, order.accountId || null);
              wallet = db.prepare('SELECT id,phone,account_type AS accountType,account_id AS accountId FROM wallets WHERE id=?').get(walletId);
            } else if (order.accountId && !wallet.accountId) {
              db.prepare('UPDATE wallets SET account_id=? WHERE id=? AND account_id IS NULL').run(order.accountId, wallet.id);
            }
          }
        }
        if (!wallet) {
          failedCount += 1;
          failures.push({ orderId: order.id, reason: 'No buyer wallet or usable phone number.' });
          continue;
        }
        db.transaction(() => {
          db.prepare(`
            INSERT INTO wallet_transactions (
              id,wallet_id,reference_type,reference_id,transaction_type,amount_kes,status,description,completed_at
            ) VALUES (?, ?, 'ticket_refund', ?, 'deposit', ?, 'completed', ?, datetime('now'))
          `).run(
            crypto.randomUUID(), wallet.id, order.id, order.amountKes,
            `Ticket refund: ${description}`
          );
        })();
        creditedCount += 1;
        creditedKes += order.amountKes;
        if (order.email && typeof emailGateway.sendWalletCredit === 'function' && emailGateway.isConfigured()) {
          const snapshot = walletSnapshot(wallet.id);
          try {
            await emailGateway.sendWalletCredit(order.email, {
              amountKes: order.amountKes,
              balanceKes: snapshot.balanceKes,
              transactionType: 'refund',
              description
            });
          } catch (error) {
            console.error(`Bulk ticket refund email failed for order ${order.id}:`, error.message);
          }
        }
      } catch (error) {
        if (String(error.message).includes('UNIQUE constraint failed')) {
          skippedCount += 1;
        } else {
          failedCount += 1;
          failures.push({ orderId: order.id, reason: error.message });
        }
      }
    }
    res.status(201).json({ eligibleCount: orders.length, creditedCount, creditedKes, skippedCount, failedCount, failures });
  });

  app.post('/api/wallet/admin/credit', requireAdmin, async (req, res) => {
    const emailInput = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const phoneInput = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const amountKes = req.body?.amountKes;
    const transactionType = req.body?.transactionType || 'admin_credit';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    if (!emailInput && !phoneInput) {
      return res.status(400).json({ error: 'Enter a valid ticket buyer account email or linked phone number.' });
    }
    if (!Number.isSafeInteger(amountKes) || amountKes < 1 || amountKes > 10000000) {
      return res.status(400).json({ error: 'Enter a wallet credit from KES 1 to KES 10,000,000.' });
    }
    if (!['admin_credit','refund','discount'].includes(transactionType)) {
      return res.status(400).json({ error: 'Choose admin credit, refund, or discount.' });
    }
    if (!description || description.length > 500) {
      return res.status(400).json({ error: 'Enter a short reason for the wallet credit.' });
    }
    let account = null;
    let wallet = null;
    if (emailInput) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailInput)) {
        return res.status(400).json({ error: 'Enter a valid ticket buyer account email or linked phone number.' });
      }
      account = db.prepare('SELECT id,display_name AS displayName,email FROM accounts WHERE email=? COLLATE NOCASE').get(emailInput);
      if (!account) return res.status(404).json({ error: 'No Valor Africa account exists for that email.' });
    } else {
      let phone;
      try {
        phone = normalizePhone(phoneInput);
      } catch (error) {
        return res.status(400).json({ error: error.message });
      }
      wallet = db.prepare(`
        SELECT w.id,w.phone,w.account_type AS accountType,w.account_id AS accountId,
          a.email,a.display_name AS displayName
        FROM wallets w LEFT JOIN accounts a ON a.id=w.account_id
        WHERE w.phone=? COLLATE NOCASE
      `).get(phone);
      if (!wallet) {
        const walletId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO wallets (id,phone,account_type,account_id)
          VALUES (?, ?, 'buyer', NULL)
        `).run(walletId, phone);
        wallet = db.prepare('SELECT id,phone,account_type AS accountType,account_id AS accountId FROM wallets WHERE id=?').get(walletId);
        account = null;
      } else if (wallet.accountId) {
        account = { id: wallet.accountId, displayName: wallet.displayName, email: wallet.email };
      }
    }
    if (!wallet) wallet = walletForAccount(account.id);
    if (!wallet) return res.status(409).json({ error: 'This buyer has not linked a Valor Wallet yet.' });
    const creditLabel = transactionType === 'refund'
      ? 'Refund'
      : transactionType === 'discount'
        ? 'Discount'
        : 'Admin wallet credit';
    db.prepare(`
      INSERT INTO wallet_transactions (
        id,wallet_id,reference_type,reference_id,transaction_type,amount_kes,status,description,completed_at
      ) VALUES (?,?,?,?, 'deposit', ?, 'completed', ?, datetime('now'))
    `).run(
      crypto.randomUUID(), wallet.id, 'admin_credit', String(req.admin && req.admin.id || ''),
      amountKes, `${creditLabel}: ${description}`
    );
    const snapshot = walletSnapshot(wallet.id);
    let emailSent = false;
    if (account && typeof emailGateway.sendWalletCredit === 'function' && emailGateway.isConfigured()) {
      try {
        await emailGateway.sendWalletCredit(account.email, {
          amountKes,
          balanceKes: snapshot.balanceKes,
          transactionType,
          description
        });
        emailSent = true;
      } catch (error) {
        console.error('Wallet credit notification email could not be sent:', error.message);
      }
    }
    return res.status(201).json({
      email: account?.email || null,
      displayName: account?.displayName || '',
      balanceKes: snapshot.balanceKes,
      creditedKes: amountKes,
      transactionType,
      description,
      emailSent
    });
  });

  const walletTransactionTypes = new Set([
    'deposit', 'ticket_purchase', 'ad_purchase', 'merchandise_purchase',
    'gift_card_purchase', 'gift_card_redemption', 'gift_card_refund', 'merchant_voucher_purchase'
  ]);
  const walletTransactionStatuses = new Set(['pending', 'completed', 'failed', 'review']);

  function walletTransactionFilters(query, walletId) {
    const clauses = ['wallet_id=?'];
    const params = [walletId];
    const { type, status, from, to } = query || {};
    if (type !== undefined && type !== '' && type !== 'all') {
      if (!walletTransactionTypes.has(type)) throw Object.assign(new Error('Unknown transaction type filter.'), { statusCode: 400 });
      clauses.push('transaction_type=?');
      params.push(type);
    }
    if (status !== undefined && status !== '' && status !== 'all') {
      if (!walletTransactionStatuses.has(status)) throw Object.assign(new Error('Unknown transaction status filter.'), { statusCode: 400 });
      clauses.push('status=?');
      params.push(status);
    }
    if (from !== undefined && from !== '') {
      if (!Number.isFinite(Date.parse(from))) throw Object.assign(new Error('Enter a valid "from" date.'), { statusCode: 400 });
      clauses.push("date(created_at) >= date(?)");
      params.push(from);
    }
    if (to !== undefined && to !== '') {
      if (!Number.isFinite(Date.parse(to))) throw Object.assign(new Error('Enter a valid "to" date.'), { statusCode: 400 });
      clauses.push("date(created_at) <= date(?)");
      params.push(to);
    }
    return { where: clauses.join(' AND '), params };
  }

  app.get('/api/wallet/transactions', requireAccount, (req, res) => {
    const wallet = walletForAccount(req.account.id);
    if (!wallet) return res.json({ transactions: [], total: 0, hasMore: false });
    let where, params;
    try {
      ({ where, params } = walletTransactionFilters(req.query, wallet.id));
    } catch (error) {
      return res.status(error.statusCode || 400).json({ error: error.message });
    }
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    const total = db.prepare(`SELECT COUNT(*) AS count FROM wallet_transactions WHERE ${where}`).get(...params).count;
    const transactions = db.prepare(`
      SELECT id,transaction_type AS type,amount_kes AS amountKes,status,receipt,description,created_at AS createdAt
      FROM wallet_transactions WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?
    `).all(...params, limit, offset);
    res.json({ transactions, total, hasMore: offset + transactions.length < total });
  });

  function escapeCsvField(value) {
    const text = String(value === null || value === undefined ? '' : value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  app.get('/api/wallet/transactions/export', requireAccount, (req, res) => {
    const wallet = walletForAccount(req.account.id);
    if (!wallet) return res.status(409).json({ error: 'Link your phone wallet before exporting transactions.' });
    let where, params;
    try {
      ({ where, params } = walletTransactionFilters(req.query, wallet.id));
    } catch (error) {
      return res.status(error.statusCode || 400).json({ error: error.message });
    }
    const transactions = db.prepare(`
      SELECT transaction_type AS type,amount_kes AS amountKes,status,receipt,description,created_at AS createdAt
      FROM wallet_transactions WHERE ${where} ORDER BY created_at DESC,id DESC LIMIT 5000
    `).all(...params);
    const header = ['Date', 'Type', 'Description', 'Amount (KES)', 'Status', 'M-Pesa receipt'];
    const rows = transactions.map((transaction) => [
      transaction.createdAt, transaction.type, transaction.description,
      transaction.amountKes, transaction.status, transaction.receipt || ''
    ]);
    const csv = [header, ...rows].map((row) => row.map(escapeCsvField).join(',')).join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="valor-wallet-transactions-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  });

  app.get('/api/shop/products', (req, res) => {
    const products = db.prepare(`
      SELECT id,name,description,price_kes,image_url,stock,active
      FROM merchandise_products WHERE active=1 ORDER BY created_at DESC,id
    `).all();
    res.json({ products: products.map(publicMerchandiseProduct) });
  });

  app.post('/api/orders/merchandise', requireAccount, (req, res) => {
    const wallet = walletForAccount(req.account.id);
    if (!wallet) return res.status(409).json({ error: 'Link your phone wallet before paying for merchandise.' });
    const { items, customerName, phone, deliveryAddress, clientRequestId } = req.body || {};
    if (req.body && req.body.paymentMethod !== undefined && req.body.paymentMethod !== 'wallet') {
      return res.status(400).json({ error: 'PayPal and crypto payments are not available for merchandise yet. Choose Valor Wallet.' });
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > 20) {
      return res.status(400).json({ error: 'Choose 1–20 merchandise items for your order.' });
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientRequestId || '')) {
      return res.status(400).json({ error: 'Refresh the shop and try your order again.' });
    }
    if (typeof customerName !== 'string' || !customerName.trim() || customerName.trim().length > 120) {
      return res.status(400).json({ error: 'Enter your name (120 characters maximum).' });
    }
    const normalizedContactPhone = normalizePhone(phone);
    if (!normalizedContactPhone) return res.status(400).json({ error: 'Enter a valid Kenyan contact number.' });
    if (typeof deliveryAddress !== 'string' || !deliveryAddress.trim() || deliveryAddress.trim().length > 500) {
      return res.status(400).json({ error: 'Enter delivery details (500 characters maximum).' });
    }

    const productQuantities = new Map();
    for (const item of items) {
      if (!item || typeof item.productId !== 'string' || !item.productId ||
          !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10 ||
          productQuantities.has(item.productId)) {
        return res.status(400).json({ error: 'Each item must have a unique product and a quantity from 1 to 10.' });
      }
      productQuantities.set(item.productId, item.quantity);
    }

    try {
      const order = db.transaction(() => {
        const existing = db.prepare(`
          SELECT id,amount_kes AS amountKes FROM merchandise_orders
          WHERE account_id=? AND client_request_id=?
        `).get(req.account.id, clientRequestId);
        if (existing) {
          const balanceKes = walletAvailableBalance(wallet.id);
          return { ...existing, balanceKes, duplicate: true };
        }

        const orderItems = [];
        let amountKes = 0;
        for (const [productId, quantity] of productQuantities) {
          const product = db.prepare(`
            SELECT id,name,price_kes,stock FROM merchandise_products
            WHERE id=? AND active=1
          `).get(productId);
          if (!product) throw Object.assign(new Error('A merchandise item in your cart is no longer available.'), { statusCode: 409 });
          if (product.stock !== null && product.stock < quantity) {
            throw Object.assign(new Error(`${product.name} does not have enough stock for that quantity.`), { statusCode: 409 });
          }
          const lineTotal = product.price_kes * quantity;
          if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(amountKes + lineTotal)) {
            throw Object.assign(new Error('Your merchandise order total is too large.'), { statusCode: 400 });
          }
          amountKes += lineTotal;
          orderItems.push({ ...product, quantity });
        }

        const balanceKes = walletAvailableBalance(wallet.id);
        if (balanceKes < amountKes) {
          throw Object.assign(new Error('Your wallet balance is too low. Add funds and try again.'), { statusCode: 402 });
        }

        const orderId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO merchandise_orders (
            id,account_id,wallet_id,client_request_id,customer_name,phone,delivery_address,amount_kes
          ) VALUES (?,?,?,?,?,?,?,?)
        `).run(orderId, req.account.id, wallet.id, clientRequestId, customerName.trim(), normalizedContactPhone, deliveryAddress.trim(), amountKes);

        const insertItem = db.prepare(`
          INSERT INTO merchandise_order_items (order_id,product_id,product_name,quantity,unit_price_kes)
          VALUES (?,?,?,?,?)
        `);
        const updateStock = db.prepare("UPDATE merchandise_products SET stock=stock-?,updated_at=datetime('now') WHERE id=? AND stock>=?");
        for (const item of orderItems) {
          insertItem.run(orderId, item.id, item.name, item.quantity, item.price_kes);
          if (item.stock !== null && updateStock.run(item.quantity, item.id, item.quantity).changes !== 1) {
            throw Object.assign(new Error(`${item.name} just sold out. Refresh the shop and try again.`), { statusCode: 409 });
          }
        }
        db.prepare(`
          INSERT INTO wallet_transactions (
            id,wallet_id,merchandise_order_id,transaction_type,amount_kes,status,description,completed_at
          ) VALUES (?,?,?,'merchandise_purchase',?,'completed',?,datetime('now'))
        `).run(crypto.randomUUID(), wallet.id, orderId, -amountKes, `Merchandise order ${orderId}`);

        return { id: orderId, amountKes, balanceKes: balanceKes - amountKes, duplicate: false };
      })();
      return res.status(order.duplicate ? 200 : 201).json({
        orderId: order.id,
        status: 'paid',
        amountKes: order.amountKes,
        balanceKes: order.balanceKes,
        message: order.duplicate
          ? 'This merchandise order was already paid from your Valor Wallet.'
          : 'Your merchandise order is paid with Valor Wallet. Our team will contact you about delivery.'
      });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      throw error;
    }
  });

  // ---- Shop cart checkout (shop.html) ----
  // Prices and sizes come from src/shop-catalog.json, never from the browser.
  const shopCatalog = new Map(require('./shop-catalog.json').map((product) => [product.id, product]));
  const SHOP_SIZES = ['S', 'M', 'L', 'XL', 'XXL'];
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  function shopOrderItems(orderId) {
    return db.prepare(`
      SELECT product_id AS productId,product_name AS name,size,quantity,unit_price_kes AS unitPriceKes
      FROM shop_order_items WHERE order_id=? ORDER BY id
    `).all(orderId);
  }

  // Emails info@ about a newly paid shop order. Never blocks or fails the order itself.
  function alertNewShopOrder(orderId) {
    const order = db.prepare(`
      SELECT id,customer_name AS customerName,phone,delivery_address AS deliveryAddress,amount_kes AS amountKes,
        payment_method AS paymentMethod,mpesa_receipt AS receipt
      FROM shop_orders WHERE id=? AND status='paid'
    `).get(orderId);
    if (!order) return;
    Promise.resolve()
      .then(() => shopOrderEmailGateway.sendNewOrderAlert({ ...order, items: shopOrderItems(order.id) }, 'https://admin.valorafrica.co.ke/admin'))
      .catch((error) => console.error(`New shop order alert for ${order.id} was not sent: ${error.message}`));
  }

  app.get('/api/shop/catalog', (req, res) => {
    res.json({ sizes: SHOP_SIZES, products: [...shopCatalog.values()] });
  });

  app.post('/api/shop/orders', requireAccount, async (req, res, next) => {
    const body = req.body || {};
    const paymentMethod = body.paymentMethod || 'mpesa';
    const customerName = typeof body.customerName === 'string' ? body.customerName.trim() : '';
    const deliveryAddress = typeof body.deliveryAddress === 'string' ? body.deliveryAddress.trim() : '';
    if (!['mpesa', 'wallet'].includes(paymentMethod)) return res.status(400).json({ error: 'Choose M-Pesa or Valor Wallet.' });
    if (!UUID_V4.test(body.clientRequestId || '')) return res.status(400).json({ error: 'Refresh the shop and try your order again.' });
    if (!customerName || customerName.length > 120) return res.status(400).json({ error: 'Enter your name (120 characters maximum).' });
    if (!deliveryAddress || deliveryAddress.length > 500) return res.status(400).json({ error: 'Enter where we should deliver your order (500 characters maximum).' });
    const phone = normalizePhone(body.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a Kenyan Safaricom number: 0712345678, 0112345678, or +254712345678.' });
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 20) {
      return res.status(400).json({ error: 'Your cart must have between 1 and 20 items.' });
    }
    const lines = [];
    const seen = new Set();
    let amountKes = 0;
    for (const item of body.items) {
      const product = item && shopCatalog.get(item.productId);
      if (!product) return res.status(409).json({ error: 'An item in your cart is no longer available. Refresh the shop and try again.' });
      const size = product.sized ? item.size : '';
      if (product.sized && !SHOP_SIZES.includes(size)) return res.status(400).json({ error: `Choose a size for ${product.name}.` });
      if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 10) {
        return res.status(400).json({ error: 'Choose a quantity from 1 to 10 for each item.' });
      }
      const key = `${product.id}|${size}`;
      if (seen.has(key)) return res.status(400).json({ error: 'Your cart lists the same item twice. Refresh the shop and try again.' });
      seen.add(key);
      lines.push({ product, size, quantity: item.quantity });
      amountKes += product.priceKes * item.quantity;
    }
    const wallet = paymentMethod === 'wallet' ? walletForAccount(req.account.id) : null;
    if (paymentMethod === 'wallet' && !wallet) return res.status(409).json({ error: 'Link and verify your Valor Wallet before paying with it.' });
    if (paymentMethod === 'mpesa' && paymentsUnavailable(res)) return;

    let order;
    try {
      order = db.transaction(() => {
        const duplicate = db.prepare('SELECT id,status,amount_kes AS amountKes FROM shop_orders WHERE account_id=? AND client_request_id=?')
          .get(req.account.id, body.clientRequestId);
        if (duplicate) return { ...duplicate, duplicate: true };
        if (wallet) {
          const balanceKes = walletAvailableBalance(wallet.id);
          if (balanceKes < amountKes) throw Object.assign(new Error('Your wallet balance is too low. Add funds or pay with M-Pesa.'), { statusCode: 402 });
        }
        const id = crypto.randomUUID();
        const status = wallet ? 'paid' : 'pending';
        db.prepare(`
          INSERT INTO shop_orders (id,account_id,client_request_id,customer_name,phone,delivery_address,amount_kes,payment_method,status,paid_at)
          VALUES (?,?,?,?,?,?,?,?,?,CASE WHEN ?='paid' THEN datetime('now') END)
        `).run(id, req.account.id, body.clientRequestId, customerName, phone, deliveryAddress, amountKes, paymentMethod, status, status);
        const insertItem = db.prepare(`
          INSERT INTO shop_order_items (order_id,product_id,product_name,size,quantity,unit_price_kes) VALUES (?,?,?,?,?,?)
        `);
        for (const line of lines) insertItem.run(id, line.product.id, line.product.name, line.size, line.quantity, line.product.priceKes);
        if (wallet) recordWalletTransaction(wallet.id, -amountKes, 'merchandise_purchase', 'shop_order', id, `Valor shop order ${id}`);
        return { id, status, amountKes, duplicate: false };
      })();
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      return next(error);
    }
    if (order.duplicate || order.status === 'paid') {
      if (!order.duplicate) alertNewShopOrder(order.id);
      return res.status(order.duplicate ? 200 : 201).json({
        orderId: order.id,
        status: order.status,
        amountKes: order.amountKes,
        message: order.status === 'paid'
          ? 'Your order is paid. We will call you to arrange free delivery.'
          : 'Your M-Pesa payment is still processing.'
      });
    }
    try {
      const checkout = await paymentGateway.initiateStkPush({ id: order.id, amountKes: order.amountKes, phone, orderType: 'shop' });
      db.prepare("UPDATE shop_orders SET checkout_request_id=?,merchant_request_id=? WHERE id=? AND status='pending'")
        .run(checkout.checkoutRequestId, checkout.merchantRequestId, order.id);
      return res.status(201).json({ orderId: order.id, status: 'pending', amountKes: order.amountKes, message: checkout.customerMessage });
    } catch (error) {
      db.prepare("UPDATE shop_orders SET status='failed' WHERE id=? AND status='pending'").run(order.id);
      console.error('M-Pesa shop checkout could not be started:', error.message);
      return res.status(502).json({ error: 'M-Pesa could not start the payment. Please try again shortly.' });
    }
  });

  app.get('/api/shop/orders/:id', requireAccount, (req, res) => {
    const order = db.prepare(`
      SELECT id,status,amount_kes AS amountKes,payment_method AS paymentMethod,mpesa_receipt AS receipt,
        created_at AS createdAt,paid_at AS paidAt
      FROM shop_orders WHERE id=? AND account_id=?
    `).get(req.params.id, req.account.id);
    if (!order) return res.status(404).json({ error: 'Shop order not found.' });
    res.json({ ...order, items: shopOrderItems(order.id) });
  });

  async function completeShopOrderMpesaPayment(callback, order) {
    if (order.status !== 'pending') return;
    if (Number(callback.ResultCode) !== 0) {
      db.prepare("UPDATE shop_orders SET status='failed' WHERE id=? AND status='pending'").run(order.id);
      return;
    }
    const query = await paymentGateway.queryStkPush(order.checkout_request_id, order.merchant_request_id);
    if (String(query.CheckoutRequestID) !== order.checkout_request_id || String(query.ResultCode) !== '0') return;
    const metadata = callback.CallbackMetadata && callback.CallbackMetadata.Item;
    const values = Array.isArray(metadata) ? Object.fromEntries(metadata.map((item) => [item.Name, item.Value])) : {};
    if (Number(values.Amount) !== order.amount_kes || typeof values.MpesaReceiptNumber !== 'string' || !values.MpesaReceiptNumber) {
      db.prepare("UPDATE shop_orders SET status='review' WHERE id=? AND status='pending'").run(order.id);
      return;
    }
    const paid = db.prepare("UPDATE shop_orders SET status='paid',mpesa_receipt=?,paid_at=datetime('now') WHERE id=? AND status='pending'")
      .run(values.MpesaReceiptNumber, order.id);
    if (paid.changes === 1) alertNewShopOrder(order.id);
  }

  app.get('/api/gift-cards/catalog', (req, res) => {
    res.json({
      issuer: 'Valor Africa',
      currency: 'KES',
      minimumAmountKes: 500,
      maximumAmountKes: 150000,
      amountsKes: [500,1000,2500,5000,10000,25000],
      redemption: 'Redeem to a linked Valor Wallet. Wallet value can be used for eligible Valor merchandise and event tickets.',
      expiry: null
    });
  });

  app.post('/api/gift-cards/purchase', requireAccount, giftPurchaseLimiter, async (req, res, next) => {
    const body = req.body || {};
    const amountKes = body.amountKes;
    const paymentMethod = body.paymentMethod || 'wallet';
    const clientRequestId = body.clientRequestId;
    const recipientName = typeof body.recipientName === 'string' ? body.recipientName.trim() : '';
    const recipientContact = typeof body.recipientContact === 'string' ? body.recipientContact.trim() : '';
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!Number.isSafeInteger(amountKes) || amountKes < 500 || amountKes > 150000) {
      return res.status(400).json({ error: 'Choose a gift amount from KES 500 to KES 150,000.' });
    }
    if (!['wallet','mpesa'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'Choose Valor Wallet or M-Pesa.' });
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientRequestId || '')) {
      return res.status(400).json({ error: 'Refresh and retry your gift-card purchase.' });
    }
    if (!recipientName || recipientName.length > 120 || recipientContact.length > 160 || message.length > 500) {
      return res.status(400).json({ error: 'Add a recipient name (120 characters maximum), optional contact (160 characters), and message (500 characters maximum).' });
    }
    const wallet = paymentMethod === 'wallet' ? walletForAccount(req.account.id) : null;
    if (paymentMethod === 'wallet' && !wallet) {
      return res.status(409).json({ error: 'Link a Valor Wallet before paying with wallet balance.' });
    }
    const phone = paymentMethod === 'wallet' ? wallet.phone : normalizePhone(body.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a valid Kenyan M-Pesa number.' });
    if (paymentMethod === 'mpesa' && paymentsUnavailable(res)) return;

    const code = createGiftCardCode();
    let protectedCode;
    try {
      protectedCode = protectGiftCode(code);
    } catch (error) {
      return next(error);
    }
    let purchase;
    try {
      purchase = db.transaction(() => {
        const duplicate = db.prepare(`
          SELECT id,amount_kes AS amountKes,payment_method AS paymentMethod,status,
            recipient_name AS recipientName,recipient_contact AS recipientContact,message
          FROM gift_card_purchases WHERE account_id=? AND client_request_id=?
        `).get(req.account.id, clientRequestId);
        if (duplicate) {
          if (duplicate.amountKes !== amountKes || duplicate.paymentMethod !== paymentMethod ||
              duplicate.recipientName !== recipientName || duplicate.recipientContact !== recipientContact ||
              duplicate.message !== message) {
            throw Object.assign(new Error('This retry key was already used for a different gift-card purchase. Refresh and try again.'), { statusCode: 409 });
          }
          return { ...duplicate, duplicate: true };
        }
        if (wallet) {
          const balanceKes = walletAvailableBalance(wallet.id);
          if (balanceKes < amountKes) {
            throw Object.assign(new Error('Your wallet balance is too low. Add funds and try again.'), { statusCode: 402 });
          }
        }
        const id = crypto.randomUUID();
        const status = paymentMethod === 'wallet' ? 'paid' : 'pending';
        db.prepare(`
          INSERT INTO gift_card_purchases (
            id,account_id,amount_kes,payment_method,status,client_request_id,
            recipient_name,recipient_contact,message,phone,paid_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='paid' THEN datetime('now') END)
        `).run(
          id, req.account.id, amountKes, paymentMethod, status, clientRequestId,
          recipientName, recipientContact, message, phone, status
        );
        const cardId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO gift_cards (
            id,purchase_id,purchaser_account_id,code_hash,code_ciphertext,code_nonce,code_auth_tag,amount_kes,status,issued_at
          ) VALUES (?,?,?,?,?,?,?,?,?,CASE WHEN ?='issued' THEN datetime('now') END)
        `).run(
          cardId, id, req.account.id, giftCardCodeHash(code), protectedCode.codeCiphertext,
          protectedCode.codeNonce, protectedCode.codeAuthTag, amountKes, status === 'paid' ? 'issued' : 'pending',
          status === 'paid' ? 'issued' : 'pending'
        );
        if (wallet) {
          recordWalletTransaction(
            wallet.id, -amountKes, 'gift_card_purchase', 'gift_card_purchase', id,
            `Valor gift card for ${recipientName}`
          );
          addGiftCardLedgerEntry(cardId, 'issued', amountKes, req.account.id, id, 'Gift card purchase paid from Valor Wallet.');
        }
        return { id, amountKes, paymentMethod, status, duplicate: false };
      })();
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      return next(error);
    }
    if (purchase.duplicate) {
      return res.status(200).json({
        purchaseId: purchase.id,
        status: purchase.status,
        message: purchase.status === 'pending' ? 'Your M-Pesa payment is still processing.' : 'This gift-card purchase was already recorded.'
      });
    }
    if (paymentMethod === 'wallet') {
      return res.status(201).json({
        purchaseId: purchase.id,
        status: 'paid',
        amountKes,
        message: 'Your Valor gift card is ready. Copy its code from Your gifts and share it with the recipient.'
      });
    }
    try {
      const checkout = await paymentGateway.initiateStkPush({
        id: purchase.id,
        amountKes,
        phone,
        orderType: 'gift_card'
      });
      db.prepare('UPDATE gift_card_purchases SET checkout_request_id=?,merchant_request_id=? WHERE id=? AND status=?')
        .run(checkout.checkoutRequestId, checkout.merchantRequestId, purchase.id, 'pending');
      return res.status(201).json({
        purchaseId: purchase.id,
        status: 'pending',
        message: checkout.customerMessage
      });
    } catch (error) {
      db.transaction(() => {
        db.prepare("UPDATE gift_card_purchases SET status='failed' WHERE id=? AND status='pending'").run(purchase.id);
        db.prepare("UPDATE gift_cards SET status='revoked' WHERE purchase_id=? AND status='pending'").run(purchase.id);
      })();
      console.error('M-Pesa gift-card checkout could not be started:', error.message);
      return res.status(502).json({ error: 'M-Pesa could not start the gift-card payment. Please try again shortly.' });
    }
  });

  app.get('/api/gift-cards/mine', requireAccount, (req, res, next) => {
    try {
      const purchases = db.prepare(`
        SELECT p.id,p.amount_kes AS amountKes,p.payment_method AS paymentMethod,p.status,
          p.recipient_name AS recipientName,p.recipient_contact AS recipientContact,p.message,
          p.created_at AS createdAt,p.paid_at AS paidAt,g.id AS giftCardId,g.status AS cardStatus,
          (SELECT r.status FROM gift_refund_requests r WHERE r.instrument_type='gift_card'
            AND r.instrument_id=p.id LIMIT 1) AS refundStatus,
          g.code_ciphertext,g.code_nonce,g.code_auth_tag
        FROM gift_card_purchases p JOIN gift_cards g ON g.purchase_id=p.id
        WHERE p.account_id=? ORDER BY p.created_at DESC LIMIT 50
      `).all(req.account.id).map((purchase) => ({
        purchaseId: purchase.id,
        giftCardId: purchase.giftCardId,
        amountKes: purchase.amountKes,
        paymentMethod: purchase.paymentMethod,
        status: purchase.status,
        cardStatus: purchase.cardStatus,
        refundStatus: purchase.refundStatus,
        recipientName: purchase.recipientName,
        recipientContact: purchase.recipientContact,
        message: purchase.message,
        createdAt: purchase.createdAt,
        paidAt: purchase.paidAt,
        code: purchase.cardStatus === 'issued' ? revealGiftCode(purchase) : ''
      }));
      return res.json({ purchases });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/gift-cards/redeem', requireAccount, giftCodeAttemptLimiter, (req, res) => {
    const wallet = walletForAccount(req.account.id);
    if (!wallet) return res.status(409).json({ error: 'Link and verify a Valor Wallet before redeeming gift credit.' });
    const code = normalizeGiftCardCode(req.body && req.body.code);
    if (!/^VA[0-9A-F]{36}$/.test(code)) return res.status(400).json({ error: 'Enter a valid Valor gift-card code.' });
    try {
      const result = db.transaction(() => {
        const card = db.prepare(`
          SELECT id,amount_kes AS amountKes,status FROM gift_cards WHERE code_hash=?
        `).get(sha256(code));
        if (!card || card.status !== 'issued') {
          throw Object.assign(new Error('This gift-card code is invalid, already redeemed, or not yet paid.'), { statusCode: 404 });
        }
        const updated = db.prepare(`
          UPDATE gift_cards SET status='redeemed',redeemed_by_account_id=?,redeemed_at=datetime('now')
          WHERE id=? AND status='issued'
        `).run(req.account.id, card.id);
        if (updated.changes !== 1) throw Object.assign(new Error('This gift card has already been redeemed.'), { statusCode: 409 });
        const purchase = db.prepare('SELECT purchase_id AS purchaseId FROM gift_cards WHERE id=?').get(card.id);
        recordWalletTransaction(
          wallet.id, card.amountKes, 'gift_card_redemption', 'gift_card', card.id,
          `Valor gift card redeemed (${card.id})`
        );
        addGiftCardLedgerEntry(card.id, 'redeemed', -card.amountKes, req.account.id, wallet.id, 'Gift card value transferred to Valor Wallet.');
        return { ...card, purchaseId: purchase.purchaseId };
      })();
      const snapshot = walletSnapshot(wallet.id);
      return res.status(200).json({
        status: 'redeemed',
        amountKes: result.amountKes,
        purchaseId: result.purchaseId,
        balanceKes: snapshot.balanceKes,
        message: `KES ${result.amountKes.toLocaleString('en-KE')} Valor credit was added to your wallet.`
      });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      throw error;
    }
  });

  app.post('/api/gift-refunds', requireAccount, (req, res) => {
    const { instrumentType, instrumentId, reason } = req.body || {};
    if (!['gift_card','merchant_voucher'].includes(instrumentType) ||
        typeof instrumentId !== 'string' || !instrumentId ||
        typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) {
      return res.status(400).json({ error: 'Choose a gift or voucher order and explain the refund request (1,000 characters maximum).' });
    }
    const owned = instrumentType === 'gift_card'
      ? db.prepare(`
        SELECT 1 FROM gift_cards g JOIN gift_card_purchases p ON p.id=g.purchase_id
        WHERE p.id=? AND p.account_id=? AND g.status='issued' AND p.status='paid'
      `).get(instrumentId, req.account.id)
      : db.prepare(`
        SELECT 1 FROM merchant_voucher_orders
        WHERE id=? AND account_id=? AND status='paid'
      `).get(instrumentId, req.account.id);
    if (!owned) return res.status(409).json({ error: 'Only paid, unused gift cards or voucher orders can be submitted for support review.' });
    try {
      const id = crypto.randomUUID();
      db.prepare(`
        INSERT INTO gift_refund_requests (id,account_id,instrument_type,instrument_id,reason)
        VALUES (?,?,?,?,?)
      `).run(id, req.account.id, instrumentType, instrumentId, reason.trim());
      return res.status(201).json({ requestId: id, status: 'pending', message: 'Your refund request was sent to Valor support for review.' });
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        return res.status(409).json({ error: 'A refund request for this purchase is already on file.' });
      }
      throw error;
    }
  });

  app.get('/api/gift-vouchers', (req, res) => {
    const vouchers = db.prepare(`
      SELECT v.id,v.title,v.description,v.face_value_kes AS faceValueKes,
        v.sale_price_kes AS salePriceKes,v.redemption_instructions AS redemptionInstructions,
        v.terms,m.id AS merchantId,m.business_name AS merchantName,m.website_url AS merchantWebsite,
        (SELECT COUNT(*) FROM merchant_voucher_codes c WHERE c.voucher_id=v.id AND c.status='available') AS stock
      FROM merchant_vouchers v JOIN gift_merchants m ON m.id=v.merchant_id
      WHERE v.active=1 AND m.status='approved'
        AND EXISTS (SELECT 1 FROM merchant_voucher_codes c WHERE c.voucher_id=v.id AND c.status='available')
      ORDER BY v.created_at DESC LIMIT 100
    `).all();
    return res.json({ vouchers });
  });

  app.post('/api/gift-merchants/applications', requireAccount, merchantApplicationLimiter, (req, res) => {
    const body = req.body || {};
    const businessName = typeof body.businessName === 'string' ? body.businessName.trim() : '';
    const websiteUrl = typeof body.websiteUrl === 'string' ? body.websiteUrl.trim() : '';
    const contactName = typeof body.contactName === 'string' ? body.contactName.trim() : '';
    const contactPhone = normalizePhone(body.contactPhone);
    const details = typeof body.details === 'string' ? body.details.trim() : '';
    if (!businessName || businessName.length > 160 || !contactName || contactName.length > 120 ||
        !contactPhone || !details || details.length > 2000) {
      return res.status(400).json({ error: 'Enter a business name, authorized contact, valid Kenyan contact number, and business details (2,000 characters maximum).' });
    }
    if (websiteUrl) {
      try {
        const website = new URL(websiteUrl);
        if (website.protocol !== 'https:' || website.hostname.length > 253) throw new Error('invalid');
      } catch (error) {
        return res.status(400).json({ error: 'Merchant websites must be valid HTTPS URLs.' });
      }
    }
    const id = crypto.randomUUID();
    try {
      db.prepare(`
        INSERT INTO gift_merchants (id,account_id,business_name,website_url,contact_name,contact_phone,application_details)
        VALUES (?,?,?,?,?,?,?)
      `).run(id, req.account.id, businessName, websiteUrl, contactName, contactPhone, details);
      return res.status(201).json({ merchantId: id, status: 'pending', message: 'Your merchant application was sent for verification.' });
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        return res.status(409).json({ error: 'Your account already has a gift merchant application.' });
      }
      throw error;
    }
  });

  app.get('/api/gift-merchants/mine', requireAccount, (req, res) => {
    const merchant = db.prepare(`
      SELECT id,business_name AS businessName,website_url AS websiteUrl,contact_name AS contactName,
        contact_phone AS contactPhone,application_details AS applicationDetails,status,admin_note AS adminNote,
        created_at AS createdAt
      FROM gift_merchants WHERE account_id=?
    `).get(req.account.id);
    if (!merchant) return res.json({ merchant: null, vouchers: [], orders: [], dueKes: 0 });
    const vouchers = db.prepare(`
      SELECT v.id,v.title,v.description,v.face_value_kes AS faceValueKes,v.sale_price_kes AS salePriceKes,
        v.redemption_instructions AS redemptionInstructions,v.terms,v.active,
        (SELECT COUNT(*) FROM merchant_voucher_codes c WHERE c.voucher_id=v.id AND c.status='available') AS stock,
        (SELECT COUNT(*) FROM merchant_voucher_orders o WHERE o.voucher_id=v.id AND o.status='paid') AS sold
      FROM merchant_vouchers v WHERE v.merchant_id=? ORDER BY v.created_at DESC
    `).all(merchant.id);
    const orders = db.prepare(`
      SELECT o.id,o.voucher_title AS title,o.amount_kes AS amountKes,o.face_value_kes AS faceValueKes,
        o.status,o.payment_method AS paymentMethod,o.mpesa_receipt AS receipt,
        o.unused_confirmed AS unusedConfirmed,o.created_at AS createdAt,o.paid_at AS paidAt
      FROM merchant_voucher_orders o WHERE o.merchant_id=?
      ORDER BY o.created_at DESC LIMIT 100
    `).all(merchant.id);
    const refundRequests = db.prepare(`
      SELECT r.id AS requestId,r.reason,r.created_at AS createdAt,
        o.id AS orderId,o.voucher_title AS title,o.amount_kes AS amountKes,
        o.unused_confirmed AS unusedConfirmed
      FROM gift_refund_requests r
      JOIN merchant_voucher_orders o ON o.id=r.instrument_id
      WHERE r.instrument_type='merchant_voucher' AND r.status='pending' AND o.merchant_id=?
      ORDER BY r.created_at DESC LIMIT 100
    `).all(merchant.id);
    const totals = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN o.status='paid' THEN o.amount_kes ELSE 0 END),0) AS salesKes,
        COALESCE((SELECT SUM(p.amount_kes) FROM merchant_payouts p WHERE p.merchant_id=?),0) AS paidOutKes
      FROM merchant_voucher_orders o WHERE o.merchant_id=?
    `).get(merchant.id, merchant.id);
    return res.json({
      merchant,
      vouchers,
      orders,
      refundRequests,
      salesKes: totals.salesKes,
      paidOutKes: totals.paidOutKes,
      dueKes: totals.salesKes - totals.paidOutKes
    });
  });

  app.post('/api/gift-merchants/vouchers', requireAccount, (req, res) => {
    const merchant = db.prepare('SELECT id,status FROM gift_merchants WHERE account_id=?').get(req.account.id);
    if (!merchant || merchant.status !== 'approved') {
      return res.status(403).json({ error: 'Only approved gift merchants can list vouchers.' });
    }
    const body = req.body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    const faceValueKes = body.faceValueKes;
    const salePriceKes = body.salePriceKes;
    const redemptionInstructions = typeof body.redemptionInstructions === 'string' ? body.redemptionInstructions.trim() : '';
    const terms = typeof body.terms === 'string' ? body.terms.trim() : '';
    if (!title || title.length > 120 || !description || description.length > 2000 ||
        !Number.isSafeInteger(faceValueKes) || faceValueKes < 1 ||
        !Number.isSafeInteger(salePriceKes) || salePriceKes < 1 || salePriceKes > faceValueKes ||
        !redemptionInstructions || redemptionInstructions.length > 2000 || terms.length > 2000) {
      return res.status(400).json({ error: 'Provide a title, description, face value, sale price no greater than face value, redemption instructions, and terms within the stated limits.' });
    }
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO merchant_vouchers (
        id,merchant_id,title,description,face_value_kes,sale_price_kes,
        redemption_instructions,terms,active
      ) VALUES (?,?,?,?,?,?,?,?,1)
    `).run(id, merchant.id, title, description, faceValueKes, salePriceKes, redemptionInstructions, terms);
    return res.status(201).json({ voucherId: id, active: true });
  });

  app.patch('/api/gift-merchants/vouchers/:id', requireAccount, (req, res) => {
    const merchant = db.prepare('SELECT id,status FROM gift_merchants WHERE account_id=?').get(req.account.id);
    const existing = merchant && db.prepare('SELECT * FROM merchant_vouchers WHERE id=? AND merchant_id=?').get(req.params.id, merchant.id);
    if (!existing) return res.status(404).json({ error: 'Voucher not found in your merchant account.' });
    if (merchant.status !== 'approved') return res.status(403).json({ error: 'Your merchant account must be approved to edit voucher listings.' });
    const body = req.body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : existing.title;
    const description = typeof body.description === 'string' ? body.description.trim() : existing.description;
    const faceValueKes = body.faceValueKes === undefined ? existing.face_value_kes : body.faceValueKes;
    const salePriceKes = body.salePriceKes === undefined ? existing.sale_price_kes : body.salePriceKes;
    const redemptionInstructions = typeof body.redemptionInstructions === 'string'
      ? body.redemptionInstructions.trim()
      : existing.redemption_instructions;
    const terms = typeof body.terms === 'string' ? body.terms.trim() : existing.terms;
    const active = body.active === undefined ? Boolean(existing.active) : body.active;
    if (!title || title.length > 120 || !description || description.length > 2000 ||
        !Number.isSafeInteger(faceValueKes) || faceValueKes < 1 ||
        !Number.isSafeInteger(salePriceKes) || salePriceKes < 1 || salePriceKes > faceValueKes ||
        !redemptionInstructions || redemptionInstructions.length > 2000 || terms.length > 2000 ||
        typeof active !== 'boolean') {
      return res.status(400).json({ error: 'Voucher fields are invalid.' });
    }
    db.prepare(`
      UPDATE merchant_vouchers SET title=?,description=?,face_value_kes=?,sale_price_kes=?,
        redemption_instructions=?,terms=?,active=?,updated_at=datetime('now')
      WHERE id=? AND merchant_id=?
    `).run(title, description, faceValueKes, salePriceKes, redemptionInstructions, terms, active ? 1 : 0, existing.id, merchant.id);
    return res.json({ voucherId: existing.id, active });
  });

  app.post('/api/gift-merchants/vouchers/:id/inventory', requireAccount, (req, res, next) => {
    const merchant = db.prepare('SELECT id,status FROM gift_merchants WHERE account_id=?').get(req.account.id);
    const voucher = merchant && db.prepare('SELECT id FROM merchant_vouchers WHERE id=? AND merchant_id=?').get(req.params.id, merchant.id);
    if (!merchant || merchant.status !== 'approved' || !voucher) {
      return res.status(404).json({ error: 'Approved merchant voucher not found.' });
    }
    const codesValue = req.body && req.body.codes;
    if (typeof codesValue !== 'string' || codesValue.length > 12000) {
      return res.status(400).json({ error: 'Add up to 100 unique voucher codes, one per line.' });
    }
    const codes = codesValue.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
    if (!codes.length || codes.length > 100 || codes.some((value) => value.length < 4 || value.length > 120 || /[\u0000-\u001f]/.test(value)) ||
        new Set(codes.map((value) => value.toUpperCase())).size !== codes.length) {
      return res.status(400).json({ error: 'Add 1–100 unique codes (4–120 characters each), one per line.' });
    }
    try {
      const protectedCodes = codes.map((code) => ({
        hash: sha256(code),
        ...protectGiftCode(code)
      }));
      db.transaction(() => {
        for (const code of protectedCodes) {
          db.prepare(`
            INSERT INTO merchant_voucher_codes (
              id,voucher_id,code_hash,code_ciphertext,code_nonce,code_auth_tag
            ) VALUES (?,?,?,?,?,?)
          `).run(
            crypto.randomUUID(), voucher.id, code.hash, code.codeCiphertext, code.codeNonce, code.codeAuthTag
          );
        }
      })();
      return res.status(201).json({ added: codes.length, message: 'Codes were encrypted and added to your inventory. Code values are not shown again.' });
    } catch (error) {
      if (String(error.message).includes('UNIQUE constraint failed')) {
        return res.status(409).json({ error: 'One or more codes already exist in marketplace inventory. No codes were added.' });
      }
      return next(error);
    }
  });

  app.post('/api/gift-merchants/refunds/:requestId/confirm-unused', requireAccount, (req, res) => {
    const merchant = db.prepare('SELECT id,status FROM gift_merchants WHERE account_id=?').get(req.account.id);
    if (!merchant || merchant.status !== 'approved') return res.status(403).json({ error: 'An approved merchant account is required.' });
    const request = db.prepare(`
      SELECT r.id,r.instrument_id AS instrumentId,o.id AS orderId
      FROM gift_refund_requests r JOIN merchant_voucher_orders o ON o.id=r.instrument_id
      WHERE r.id=? AND r.instrument_type='merchant_voucher' AND r.status='pending' AND o.merchant_id=?
    `).get(req.params.requestId, merchant.id);
    if (!request) return res.status(404).json({ error: 'Pending refund request not found for your merchant account.' });
    const updated = db.prepare('UPDATE merchant_voucher_orders SET unused_confirmed=1 WHERE id=? AND status=?')
      .run(request.orderId, 'paid');
    if (updated.changes !== 1) return res.status(409).json({ error: 'This voucher order is no longer eligible for unused confirmation.' });
    return res.json({ message: 'You confirmed the voucher is unused. Valor support will review the refund request.' });
  });

  app.post('/api/merchant-voucher-orders', requireAccount, giftPurchaseLimiter, async (req, res, next) => {
    const body = req.body || {};
    const voucherId = typeof body.voucherId === 'string' ? body.voucherId : '';
    const paymentMethod = body.paymentMethod || 'wallet';
    const clientRequestId = body.clientRequestId;
    const buyerName = typeof body.buyerName === 'string' ? body.buyerName.trim() : '';
    if (!voucherId || !buyerName || buyerName.length > 120 ||
        !['wallet','mpesa'].includes(paymentMethod) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientRequestId || '')) {
      return res.status(400).json({ error: 'Choose a voucher, enter your name, select a supported payment method, and refresh the purchase request.' });
    }
    const wallet = paymentMethod === 'wallet' ? walletForAccount(req.account.id) : null;
    if (paymentMethod === 'wallet' && !wallet) return res.status(409).json({ error: 'Link a Valor Wallet before paying with wallet balance.' });
    const phone = paymentMethod === 'wallet' ? wallet.phone : normalizePhone(body.phone);
    if (!phone) return res.status(400).json({ error: 'Enter a valid Kenyan M-Pesa number.' });
    if (paymentMethod === 'mpesa' && paymentsUnavailable(res)) return;
    let order;
    try {
      order = db.transaction(() => {
        const duplicate = db.prepare(`
          SELECT id,voucher_id AS voucherId,status,payment_method AS paymentMethod
          FROM merchant_voucher_orders WHERE account_id=? AND client_request_id=?
        `).get(req.account.id, clientRequestId);
        if (duplicate) {
          if (duplicate.voucherId !== voucherId || duplicate.paymentMethod !== paymentMethod) {
            throw Object.assign(new Error('This retry key was already used for a different voucher purchase. Refresh and try again.'), { statusCode: 409 });
          }
          return { ...duplicate, duplicate: true };
        }
        const voucher = db.prepare(`
          SELECT v.*,m.status AS merchantStatus,m.id AS merchantId
          FROM merchant_vouchers v JOIN gift_merchants m ON m.id=v.merchant_id
          WHERE v.id=? AND v.active=1 AND m.status='approved'
        `).get(voucherId);
        if (!voucher) throw Object.assign(new Error('This merchant voucher is unavailable.'), { statusCode: 404 });
        const code = db.prepare(`
          SELECT id FROM merchant_voucher_codes WHERE voucher_id=? AND status='available'
          ORDER BY created_at,id LIMIT 1
        `).get(voucherId);
        if (!code) throw Object.assign(new Error('This voucher just sold out. Refresh the listings.'), { statusCode: 409 });
        if (wallet) {
          const balanceKes = walletAvailableBalance(wallet.id);
          if (balanceKes < voucher.sale_price_kes) {
            throw Object.assign(new Error('Your wallet balance is too low. Add funds and try again.'), { statusCode: 402 });
          }
        }
        const id = crypto.randomUUID();
        const status = paymentMethod === 'wallet' ? 'paid' : 'pending';
        db.prepare(`
          INSERT INTO merchant_voucher_orders (
            id,account_id,merchant_id,voucher_id,code_id,amount_kes,face_value_kes,voucher_title,
            redemption_instructions,voucher_terms,payment_method,status,client_request_id,buyer_name,phone,paid_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='paid' THEN datetime('now') END)
        `).run(
          id, req.account.id, voucher.merchantId, voucher.id, code.id, voucher.sale_price_kes,
          voucher.face_value_kes, voucher.title, voucher.redemption_instructions, voucher.terms,
          paymentMethod, status, clientRequestId, buyerName, phone, status
        );
        const reserved = db.prepare(`
          UPDATE merchant_voucher_codes SET status=?,order_id=? WHERE id=? AND status='available'
        `).run(status === 'paid' ? 'sold' : 'reserved', id, code.id);
        if (reserved.changes !== 1) throw Object.assign(new Error('This voucher just sold out. Refresh the listings.'), { statusCode: 409 });
        if (wallet) {
          recordWalletTransaction(
            wallet.id, -voucher.sale_price_kes, 'merchant_voucher_purchase',
            'merchant_voucher_order', id, `Merchant voucher: ${voucher.title}`
          );
        }
        if (status === 'paid') {
          db.prepare(`
            INSERT INTO merchant_voucher_ledger
              (id,merchant_id,order_id,transaction_type,amount_kes,reference_id,description)
            VALUES (?,?,?,'sale',?,?,?)
          `).run(`sale-${id}`, voucher.merchantId, id, voucher.sale_price_kes, id, 'Confirmed merchant voucher sale.');
        }
        return { id, amountKes: voucher.sale_price_kes, paymentMethod, status, duplicate: false };
      })();
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      return next(error);
    }
    if (order.duplicate) {
      return res.json({ orderId: order.id, status: order.status, message: 'This voucher purchase was already recorded.' });
    }
    if (paymentMethod === 'wallet') {
      return res.status(201).json({
        orderId: order.id,
        status: 'paid',
        amountKes: order.amountKes,
        message: 'Your voucher purchase is paid. View the code and redemption instructions in Your gifts.'
      });
    }
    try {
      const checkout = await paymentGateway.initiateStkPush({
        id: order.id,
        amountKes: order.amountKes,
        phone,
        orderType: 'merchant_voucher'
      });
      db.prepare('UPDATE merchant_voucher_orders SET checkout_request_id=?,merchant_request_id=? WHERE id=? AND status=?')
        .run(checkout.checkoutRequestId, checkout.merchantRequestId, order.id, 'pending');
      return res.status(201).json({ orderId: order.id, status: 'pending', message: checkout.customerMessage });
    } catch (error) {
      db.transaction(() => {
        db.prepare("UPDATE merchant_voucher_orders SET status='failed' WHERE id=? AND status='pending'").run(order.id);
        db.prepare("UPDATE merchant_voucher_codes SET status='available',order_id=NULL WHERE order_id=? AND status='reserved'").run(order.id);
      })();
      console.error('M-Pesa merchant voucher checkout could not be started:', error.message);
      return res.status(502).json({ error: 'M-Pesa could not start the voucher payment. Please try again shortly.' });
    }
  });

  app.get('/api/merchant-voucher-orders/mine', requireAccount, (req, res, next) => {
    try {
      const orders = db.prepare(`
        SELECT o.id,o.voucher_title AS title,o.amount_kes AS amountKes,o.face_value_kes AS faceValueKes,
          o.redemption_instructions AS redemptionInstructions,o.voucher_terms AS terms,
          o.status,o.mpesa_receipt AS receipt,o.created_at AS createdAt,o.paid_at AS paidAt,
          (SELECT r.status FROM gift_refund_requests r WHERE r.instrument_type='merchant_voucher'
            AND r.instrument_id=o.id LIMIT 1) AS refundStatus,
          m.business_name AS merchantName,m.website_url AS merchantWebsite,
          c.code_ciphertext,c.code_nonce,c.code_auth_tag
        FROM merchant_voucher_orders o
        JOIN gift_merchants m ON m.id=o.merchant_id
        JOIN merchant_voucher_codes c ON c.id=o.code_id
        WHERE o.account_id=? ORDER BY o.created_at DESC LIMIT 50
      `).all(req.account.id).map((order) => ({
        orderId: order.id,
        title: order.title,
        amountKes: order.amountKes,
        faceValueKes: order.faceValueKes,
        redemptionInstructions: order.redemptionInstructions,
        terms: order.terms,
        status: order.status,
        refundStatus: order.refundStatus,
        receipt: order.receipt,
        createdAt: order.createdAt,
        paidAt: order.paidAt,
        merchantName: order.merchantName,
        merchantWebsite: order.merchantWebsite,
        code: order.status === 'paid' ? revealGiftCode(order) : ''
      }));
      return res.json({ orders });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/wallet/deposits', requireAccount, async (req, res) => {
    const wallet = walletForAccount(req.account.id);
    if (!wallet) return res.status(409).json({ error: 'Verify and link your phone number before adding wallet funds.' });
    const paymentMethod = (req.body && req.body.paymentMethod) || 'mpesa';
    if (!['mpesa', 'nowpayments', 'paypal'].includes(paymentMethod)) {
      return res.status(400).json({ error: 'Choose M-Pesa, NOWPayments, or PayPal as the deposit method.' });
    }
    const amountKes = req.body && req.body.amountKes;
    if (!Number.isSafeInteger(amountKes) || amountKes < 100 || amountKes > 150000) {
      return res.status(400).json({ error: 'Deposit an amount from KES 100 to KES 150,000.' });
    }

    if (paymentMethod === 'nowpayments') {
      if (!nowpaymentsGateway.isConfigured()) {
        return res.status(503).json({ error: 'Crypto deposits are not enabled yet. Choose M-Pesa.' });
      }
      const id = crypto.randomUUID();
      db.prepare(`
        INSERT INTO wallet_transactions (id,wallet_id,transaction_type,amount_kes,status,description)
        VALUES (?,?,'deposit',?,'pending','Crypto wallet deposit')
      `).run(id, wallet.id, amountKes);
      try {
        const baseUrl = publicSiteUrl.replace(/\/+$/, '');
        const invoice = await nowpaymentsGateway.createInvoice({
          id,
          amountKes,
          description: 'Valor Wallet deposit',
          successUrl: `${baseUrl}/wallet.html?deposit=${encodeURIComponent(id)}&payment=nowpayments`,
          cancelUrl: `${baseUrl}/wallet.html?checkout=cancelled`
        });
        if (!invoice || typeof invoice.id !== 'string' || typeof invoice.url !== 'string' ||
            !Number.isFinite(invoice.priceAmountUsd) || invoice.priceAmountUsd <= 0) {
          throw new Error('NOWPayments did not return a valid invoice.');
        }
        db.prepare(`
          UPDATE wallet_transactions SET nowpayments_invoice_id=?,nowpayments_price_amount_usd=?
          WHERE id=? AND status='pending'
        `).run(invoice.id, invoice.priceAmountUsd, id);
        return res.status(201).json({
          transactionId: id,
          status: 'pending',
          paymentMethod: 'nowpayments',
          checkoutUrl: invoice.url,
          cryptoPriceAmountUsd: invoice.priceAmountUsd,
          message: 'Continue to NOWPayments to complete your crypto deposit.'
        });
      } catch (error) {
        db.prepare("UPDATE wallet_transactions SET status='failed',description=? WHERE id=? AND status='pending'")
          .run('NOWPayments could not start the wallet deposit.', id);
        console.error('NOWPayments wallet deposit could not be started:', error.message);
        return res.status(502).json({ error: 'NOWPayments could not start checkout. Please try again shortly.' });
      }
    }

    if (paymentMethod === 'paypal') {
      if (!paypalGateway.isConfigured()) {
        return res.status(503).json({ error: 'PayPal deposits are not enabled yet. Choose M-Pesa.' });
      }
      const id = crypto.randomUUID();
      db.prepare(`
        INSERT INTO wallet_transactions (id,wallet_id,transaction_type,amount_kes,status,description)
        VALUES (?,?,'deposit',?,'pending','PayPal wallet deposit')
      `).run(id, wallet.id, amountKes);
      try {
        const baseUrl = publicSiteUrl.replace(/\/+$/, '');
        const order = await paypalGateway.createOrder({
          id,
          amountKes,
          description: 'Valor Wallet deposit',
          returnUrl: `${baseUrl}/wallet.html?deposit=${encodeURIComponent(id)}&payment=paypal`,
          cancelUrl: `${baseUrl}/wallet.html?checkout=cancelled`
        });
        db.prepare(`
          UPDATE wallet_transactions SET paypal_order_id=?,paypal_amount_usd=?
          WHERE id=? AND status='pending'
        `).run(order.orderId, order.amountUsd, id);
        return res.status(201).json({
          transactionId: id,
          status: 'pending',
          paymentMethod: 'paypal',
          checkoutUrl: order.approveUrl,
          cryptoPriceAmountUsd: order.amountUsd,
          message: 'Continue to PayPal to complete your deposit.'
        });
      } catch (error) {
        db.prepare("UPDATE wallet_transactions SET status='failed',description=? WHERE id=? AND status='pending'")
          .run('PayPal could not start the wallet deposit.', id);
        console.error('PayPal wallet deposit could not be started:', error.message);
        return res.status(502).json({ error: 'PayPal could not start checkout. Please try again shortly.' });
      }
    }

    if (paymentsUnavailable(res)) return;
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO wallet_transactions (id,wallet_id,transaction_type,amount_kes,status,description)
      VALUES (?,?, 'deposit', ?, 'pending', 'M-Pesa wallet deposit')
    `).run(id, wallet.id, amountKes);
    try {
      const checkout = await paymentGateway.initiateStkPush({
        id,
        amountKes,
        phone: wallet.phone,
        orderType: 'wallet'
      });
      db.prepare('UPDATE wallet_transactions SET checkout_request_id=?,merchant_request_id=? WHERE id=?')
        .run(checkout.checkoutRequestId, checkout.merchantRequestId, id);
      res.status(201).json({
        transactionId: id,
        status: 'pending',
        paymentMethod: 'mpesa',
        message: checkout.customerMessage
      });
    } catch (error) {
      db.prepare("UPDATE wallet_transactions SET status='failed',description=? WHERE id=? AND status='pending'")
        .run('M-Pesa could not start the wallet deposit.', id);
      console.error('M-Pesa wallet deposit could not be started:', error.message);
      res.status(502).json({ error: `M-Pesa could not start the deposit prompt: ${error.message}` });
    }
  });

  app.post('/api/wallet/deposits/:id/paypal-capture', requireAccount, async (req, res, next) => {
    const wallet = walletForAccount(req.account.id);
    const deposit = wallet && db.prepare(`
      SELECT * FROM wallet_transactions WHERE id=? AND wallet_id=? AND transaction_type='deposit' AND paypal_order_id IS NOT NULL
    `).get(req.params.id, wallet.id);
    if (!deposit) return res.status(404).json({ error: 'Deposit not found.' });
    if (deposit.status !== 'pending') {
      return res.json({ status: deposit.status });
    }
    try {
      const capture = await paypalGateway.captureOrder(deposit.paypal_order_id);
      if (capture.customId !== deposit.id) {
        db.prepare("UPDATE wallet_transactions SET status='review',description=? WHERE id=? AND status='pending'")
          .run('PayPal capture did not match this deposit; support review is required.', deposit.id);
        return res.status(409).json({ error: 'This PayPal payment could not be matched to your deposit.' });
      }
      if (capture.status !== 'COMPLETED' && capture.captureStatus !== 'COMPLETED') {
        return res.status(202).json({ status: 'pending', message: 'PayPal has not completed this payment yet.' });
      }
      if (!Number.isFinite(capture.amountValue) ||
          Math.round(capture.amountValue * 100) !== Math.round(deposit.paypal_amount_usd * 100) ||
          String(capture.amountCurrency).toUpperCase() !== 'USD') {
        db.prepare("UPDATE wallet_transactions SET status='review',description=? WHERE id=? AND status='pending'")
          .run('PayPal payment amount did not match this deposit; support review is required.', deposit.id);
        return res.status(409).json({ error: 'The PayPal payment amount did not match this deposit.' });
      }
      db.prepare(`
        UPDATE wallet_transactions SET status='completed',description=?,completed_at=datetime('now')
        WHERE id=? AND status='pending'
      `).run('PayPal deposit confirmed.', deposit.id);
      return res.json({ status: 'completed' });
    } catch (error) {
      console.error('PayPal capture failed:', error.message);
      return res.status(502).json({ error: 'Could not confirm your PayPal payment. Please try again shortly.' });
    }
  });

  app.post('/api/auth/login', loginLimiter, (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    if (username.length > 120 || password.length > 256) return res.status(400).json({ error: 'Invalid admin credentials.' });
    if (isAdminLocked(username)) {
      return res.status(429).json({ error: 'Too many failed sign-ins for this admin. Try again in 15 minutes.' });
    }
    const token = login(username, password);
    if (!token) return res.status(401).json({ error: 'Invalid admin credentials.' });
    res.json({ token, expiresIn: '8h' });
  });

  app.get('/api/auth/config', (req, res) => {
    res.json({
      googleClientId,
      emailAuthConfigured: emailGateway.isConfigured(),
      phoneLinkSmsConfigured: smsGateway.isConfigured()
    });
  });

  app.post('/api/auth/email/register', accountLoginLimiter, accountCodeLimiter, async (req, res) => {
    if (!emailGateway.isConfigured()) {
      return res.status(503).json({ error: 'Email sign-up is not available until Resend is configured.' });
    }
    const { password, displayName = '' } = req.body || {};
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Choose a password between 8 and 128 characters.' });
    }
    if (typeof displayName !== 'string' || displayName.trim().length > 120) {
      return res.status(400).json({ error: 'Your name must be 120 characters or fewer.' });
    }
    const weakRegistrationPassword = weakPasswordReason(password, req.accountEmail);
    if (weakRegistrationPassword) return res.status(400).json({ error: weakRegistrationPassword });
    const existing = db.prepare('SELECT email_verified_at AS emailVerifiedAt FROM accounts WHERE email=?').get(req.accountEmail);
    if (existing && existing.emailVerifiedAt) {
      return res.status(409).json({ error: 'An account already exists with this email. Please sign in instead.' });
    }
    const passwordHash = await require('bcryptjs').hash(password, 12);
    if (existing) {
      db.prepare('UPDATE accounts SET password_hash=?,display_name=? WHERE email=?')
        .run(passwordHash, displayName.trim(), req.accountEmail);
    } else {
      db.prepare('INSERT INTO accounts (id,email,display_name,password_hash) VALUES (?,?,?,?)')
        .run(crypto.randomUUID(), req.accountEmail, displayName.trim(), passwordHash);
    }
    try {
      await issueAccountCode(req.accountEmail, 'verify');
    } catch (error) {
      console.error('Account verification email could not be sent:', error.message);
      return res.status(502).json({ error: 'Could not send the verification email. Please try again shortly.' });
    }
    res.status(202).json({ message: 'Check your email for a six-digit verification code.' });
  });

  app.post('/api/auth/email/resend-verification', accountLoginLimiter, accountCodeLimiter, async (req, res) => {
    if (!emailGateway.isConfigured()) {
      return res.status(503).json({ error: 'Email verification is unavailable until Resend is configured.' });
    }
    const account = db.prepare('SELECT email_verified_at AS emailVerifiedAt FROM accounts WHERE email=?').get(req.accountEmail);
    if (account && !account.emailVerifiedAt) {
      try {
        await issueAccountCode(req.accountEmail, 'verify');
      } catch (error) {
        console.error('Account verification email could not be resent:', error.message);
        return res.status(502).json({ error: 'Could not send the verification email. Please try again shortly.' });
      }
    }
    res.status(202).json({ message: 'If your account needs verification, a code has been sent.' });
  });

  app.post('/api/auth/email/verify', accountLoginLimiter, (req, res) => {
    const email = normalizedEmail(req.body && req.body.email);
    const code = req.body && req.body.code;
    if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter your email and six-digit verification code.' });
    }
    if (!verifyAccountCode(email, 'verify', code)) {
      return res.status(401).json({ error: 'That verification code is incorrect or expired.' });
    }
    const account = db.prepare('SELECT id FROM accounts WHERE email=?').get(email);
    if (!account) return res.status(401).json({ error: 'That verification code is incorrect or expired.' });
    db.transaction(() => {
      db.prepare("UPDATE accounts SET email_verified_at=datetime('now') WHERE id=?").run(account.id);
      db.prepare('DELETE FROM account_email_codes WHERE email=? AND purpose=?').run(email, 'verify');
    })();
    res.json(createAccountSession(account.id));
  });

  app.post('/api/auth/email/login', accountLoginLimiter, async (req, res) => {
    const email = normalizedEmail(req.body && req.body.email);
    const password = req.body && req.body.password;
    if (!email || typeof password !== 'string' || !password || password.length > 128) {
      return res.status(400).json({ error: 'Enter a valid email and password.' });
    }
    if (accountPasswordLockout.isLocked(email)) {
      return res.status(429).json({ error: 'Too many failed sign-ins for this email. Try again in 15 minutes or reset your password.' });
    }
    const account = db.prepare('SELECT id,password_hash,email_verified_at FROM accounts WHERE email=?').get(email);
    // Always run one bcrypt comparison so unknown emails answer as slowly as wrong passwords.
    const passwordMatches = await require('bcryptjs').compare(password, (account && account.password_hash) || dummyAccountPasswordHash);
    if (!account || !account.password_hash || !passwordMatches) {
      accountPasswordLockout.fail(email);
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    accountPasswordLockout.reset(email);
    if (!account.email_verified_at) {
      return res.status(403).json({ error: 'Verify your email address before signing in.' });
    }
    res.json(createAccountSession(account.id));
  });

  app.post('/api/auth/email/forgot-password', accountLoginLimiter, accountCodeLimiter, async (req, res) => {
    if (!emailGateway.isConfigured()) {
      return res.status(503).json({ error: 'Password recovery is unavailable until Resend is configured.' });
    }
    const account = db.prepare('SELECT id FROM accounts WHERE email=? AND email_verified_at IS NOT NULL').get(req.accountEmail);
    if (account && db.prepare('SELECT password_hash FROM accounts WHERE id=?').get(account.id).password_hash) {
      try {
        await issueAccountCode(req.accountEmail, 'reset');
      } catch (error) {
        console.error('Password reset email could not be sent:', error.message);
        return res.status(502).json({ error: 'Could not send the password reset email. Please try again shortly.' });
      }
    }
    res.status(202).json({ message: 'If a password account exists for that email, a reset code has been sent.' });
  });

  app.post('/api/auth/email/reset-password', accountLoginLimiter, (req, res) => {
    const email = normalizedEmail(req.body && req.body.email);
    const code = req.body && req.body.code;
    const password = req.body && req.body.password;
    if (!email || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter your email and six-digit password reset code.' });
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return res.status(400).json({ error: 'Choose a password between 8 and 128 characters.' });
    }
    const weakResetPassword = weakPasswordReason(password, email);
    if (weakResetPassword) return res.status(400).json({ error: weakResetPassword });
    if (!verifyAccountCode(email, 'reset', code)) {
      return res.status(401).json({ error: 'That password reset code is incorrect or expired.' });
    }
    const account = db.prepare('SELECT id FROM accounts WHERE email=? AND email_verified_at IS NOT NULL').get(email);
    if (!account) return res.status(401).json({ error: 'That password reset code is incorrect or expired.' });
    db.transaction(() => {
      db.prepare('UPDATE accounts SET password_hash=? WHERE id=?')
        .run(require('bcryptjs').hashSync(password, 12), account.id);
      db.prepare('DELETE FROM account_email_codes WHERE email=? AND purpose=?').run(email, 'reset');
      db.prepare('DELETE FROM account_sessions WHERE account_id=?').run(account.id);
    })();
    accountPasswordLockout.reset(email);
    res.json({ passwordReset: true, message: 'Your password has been reset. Sign in with your new password.' });
  });

  app.post('/api/auth/google', accountLoginLimiter, async (req, res) => {
    const idToken = req.body && req.body.idToken;
    if (typeof idToken !== 'string' || !idToken || idToken.length > 10000) {
      return res.status(400).json({ error: 'A valid Google sign-in credential is required.' });
    }
    let profile;
    try {
      profile = await verifyGoogleToken(idToken);
    } catch (error) {
      console.error('Google sign-in token verification failed:', error.message);
      return res.status(401).json({ error: 'Google sign-in could not be verified. Please try again.' });
    }
    const email = normalizedEmail(profile && profile.email);
    if (!email || profile.email_verified !== true || typeof profile.sub !== 'string' || !profile.sub) {
      return res.status(401).json({ error: 'Google must confirm your email address before you can sign in.' });
    }
    const displayName = typeof profile.name === 'string' ? profile.name.slice(0, 120) : '';
    let account = db.prepare('SELECT id,email_verified_at AS emailVerifiedAt,google_sub AS googleSub FROM accounts WHERE google_sub=?')
      .get(profile.sub);
    if (!account) {
      const byEmail = db.prepare('SELECT id,email_verified_at AS emailVerifiedAt,google_sub AS googleSub FROM accounts WHERE email=?')
        .get(email);
      if (byEmail && !byEmail.emailVerifiedAt) {
        return res.status(409).json({ error: 'Verify your existing email account before signing in with Google using this address.' });
      }
      if (byEmail && byEmail.googleSub && byEmail.googleSub !== profile.sub) {
        return res.status(409).json({ error: 'This email is already connected to a different Google account.' });
      }
      if (byEmail) {
        account = byEmail;
        db.prepare('UPDATE accounts SET google_sub=?,display_name=CASE WHEN display_name=? THEN ? ELSE display_name END WHERE id=?')
          .run(profile.sub, '', displayName, account.id);
      } else {
        const accountId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO accounts (id,email,display_name,google_sub,email_verified_at)
          VALUES (?,?,?,?,datetime('now'))
        `).run(accountId, email, displayName, profile.sub);
        account = { id: accountId };
      }
    }
    res.json(createAccountSession(account.id));
  });

  app.get('/api/auth/account', requireAccount, (req, res) => {
    res.json({
      account: {
        id: req.account.id,
        email: req.account.email,
        displayName: req.account.displayName,
        emailVerifiedAt: req.account.emailVerifiedAt,
        marketingEmailsOptOut: Boolean(req.account.marketingEmailsOptOut)
      }
    });
  });

  app.post('/api/auth/account/logout', requireAccount, (req, res) => {
    db.prepare('DELETE FROM account_sessions WHERE token_hash=?').run(req.account.sessionTokenHash);
    res.json({ signedOut: true });
  });

  app.post('/api/account/preferences', requireAccount, (req, res) => {
    const { marketingEmailsOptOut } = req.body || {};
    if (typeof marketingEmailsOptOut !== 'boolean') {
      return res.status(400).json({ error: 'marketingEmailsOptOut must be true or false.' });
    }
    db.prepare('UPDATE accounts SET marketing_emails_opt_out=? WHERE id=?')
      .run(marketingEmailsOptOut ? 1 : 0, req.account.id);
    res.json({ marketingEmailsOptOut });
  });

  app.post('/api/account/unsubscribe', (req, res) => {
    const token = req.body && req.body.token;
    if (typeof token !== 'string' || !token) {
      return res.status(400).json({ error: 'A valid unsubscribe link is required.' });
    }
    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({ error: 'This unsubscribe link is invalid or has expired.' });
    }
    if (payload.purpose !== 'unsubscribe-marketing' || typeof payload.sub !== 'string') {
      return res.status(401).json({ error: 'This unsubscribe link is invalid or has expired.' });
    }
    const result = db.prepare('UPDATE accounts SET marketing_emails_opt_out=1 WHERE id=?').run(payload.sub);
    if (result.changes === 0) return res.status(404).json({ error: 'Account not found.' });
    res.json({ unsubscribed: true });
  });

  app.post('/api/account/events/:eventId/view', requireAccount, (req, res) => {
    const event = db.prepare("SELECT id FROM events WHERE id=? AND deleted_at IS NULL").get(req.params.eventId);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    db.prepare(`
      INSERT INTO event_views (account_id,event_id,first_viewed_at,last_viewed_at)
      VALUES (?,?,datetime('now'),datetime('now'))
      ON CONFLICT(account_id,event_id) DO UPDATE SET last_viewed_at=datetime('now')
    `).run(req.account.id, event.id);
    res.status(204).end();
  });

  app.post('/api/reminders/admin/send', requireAdmin, async (req, res, next) => {
    try {
      const summary = await app.locals.sendDueReminderEmails();
      res.json({
        configured: reminderEmailGateway.isConfigured(),
        ...summary
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/partner-terms/current', (req, res) => {
    res.json({
      version: PARTNER_TERMS_VERSION,
      status: 'draft',
      title: 'Valor Africa Partner Participation Terms',
      documentUrl: '/partner-terms.html'
    });
  });

  app.get('/api/partner-terms/me', requireAccount, (req, res) => {
    const acknowledgement = db.prepare(`
      SELECT terms_version AS version,signer_name AS signerName,
        acknowledged_at AS acknowledgedAt
      FROM partner_terms_acknowledgements
      WHERE account_id=? AND terms_version=?
    `).get(req.account.id, PARTNER_TERMS_VERSION);
    res.json({ version: PARTNER_TERMS_VERSION, status: 'draft', acknowledgement: acknowledgement || null });
  });

  app.post('/api/partner-terms/acknowledge', requireAccount, (req, res) => {
    const { version, signerName, acknowledged } = req.body || {};
    if (version !== PARTNER_TERMS_VERSION) {
      return res.status(409).json({ error: 'These terms have changed. Reload the current partner terms and try again.' });
    }
    if (acknowledged !== true) {
      return res.status(400).json({ error: 'Confirm that you have read and acknowledge the draft terms.' });
    }
    if (typeof signerName !== 'string' || signerName.trim().length < 3 || signerName.trim().length > 160) {
      return res.status(400).json({ error: 'Enter your full name (3–160 characters) to record your acknowledgement.' });
    }
    db.prepare(`
      INSERT INTO partner_terms_acknowledgements
        (account_id,terms_version,signer_name,account_email)
      VALUES (?,?,?,?)
      ON CONFLICT(account_id,terms_version) DO NOTHING
    `).run(req.account.id, PARTNER_TERMS_VERSION, signerName.trim(), req.account.email);
    const acknowledgement = db.prepare(`
      SELECT terms_version AS version,signer_name AS signerName,
        acknowledged_at AS acknowledgedAt
      FROM partner_terms_acknowledgements
      WHERE account_id=? AND terms_version=?
    `).get(req.account.id, PARTNER_TERMS_VERSION);
    res.status(201).json({
      acknowledgement,
      message: 'Your acknowledgement of this draft has been recorded. It is not a binding agreement until the terms are legally reviewed and approved.'
    });
  });

  function affiliateEarnings(partnerId) {
    const earnedKes = db.prepare(`
      SELECT COALESCE(SUM(ROUND(amount_kes * affiliate_commission_percent / 100.0)),0) AS amount
      FROM orders
      WHERE affiliate_partner_id=? AND order_type='ticket' AND status IN ('paid','confirmed')
    `).get(partnerId).amount;
    const paidKes = db.prepare('SELECT COALESCE(SUM(amount_kes),0) AS amount FROM affiliate_payouts WHERE partner_id=?')
      .get(partnerId).amount;
    return { earnedKes, paidKes, dueKes: Math.max(0, earnedKes - paidKes) };
  }

  function allocateAffiliateReferralCode() {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = crypto.randomBytes(5).toString('hex').toUpperCase();
      if (!db.prepare('SELECT 1 FROM affiliate_partners WHERE referral_code=?').get(candidate)) return candidate;
    }
    return null;
  }

  db.prepare("SELECT id,referral_code AS referralCode FROM affiliate_partners WHERE status='pending'").all()
    .forEach((partner) => {
      const referralCode = partner.referralCode || allocateAffiliateReferralCode();
      if (!referralCode) throw new Error('Could not allocate a unique referral code for an existing creator application.');
      db.prepare(`
        UPDATE affiliate_partners SET status='approved',commission_percent=?,referral_code=?,
          admin_note='',reviewed_at=NULL WHERE id=? AND status='pending'
      `).run(CREATOR_COMMISSION_PERCENT, referralCode, partner.id);
    });

  app.post('/api/partners/visit', partnerReferralLimiter, (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    if (!/^[A-F0-9]{10}$/.test(code)) return res.status(400).json({ error: 'Enter a valid partner referral link.' });
    const partner = db.prepare(`
      SELECT id FROM affiliate_partners
      WHERE referral_code=? AND status='approved' AND commission_percent IS NOT NULL
    `).get(code);
    if (!partner) return res.status(404).json({ error: 'This partner referral link is not active.' });
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
    db.prepare(`
      INSERT INTO affiliate_referral_visits (token_hash,partner_id,expires_at)
      VALUES (?,?,?)
    `).run(sha256(token), partner.id, expiresAt);
    res.status(201).json({ referralToken: token, expiresAt });
  });

  app.get('/api/partners/me', requireAccount, (req, res) => {
    let partner = db.prepare(`
      SELECT id,social_platform AS socialPlatform,profile_url AS profileUrl,
        audience_description AS audienceDescription,status,referral_code AS referralCode,
        commission_percent AS commissionPercent,admin_note AS adminNote,
        created_at AS createdAt,reviewed_at AS reviewedAt
      FROM affiliate_partners WHERE account_id=?
    `).get(req.account.id);
    if (!partner) return res.json({ partner: null });
    if (partner.status === 'pending') {
      const referralCode = partner.referralCode || allocateAffiliateReferralCode();
      if (!referralCode) return res.status(503).json({ error: 'Could not allocate a unique referral code. Please refresh and retry.' });
      db.prepare(`
        UPDATE affiliate_partners SET status='approved',commission_percent=?,referral_code=?,
          admin_note='',reviewed_at=NULL WHERE id=? AND status='pending'
      `).run(CREATOR_COMMISSION_PERCENT, referralCode, partner.id);
      partner = db.prepare(`
        SELECT id,social_platform AS socialPlatform,profile_url AS profileUrl,
          audience_description AS audienceDescription,status,referral_code AS referralCode,
          commission_percent AS commissionPercent,admin_note AS adminNote,
          created_at AS createdAt,reviewed_at AS reviewedAt
        FROM affiliate_partners WHERE id=?
      `).get(partner.id);
    }
    const totals = affiliateEarnings(partner.id);
    const clicks = db.prepare('SELECT COUNT(*) AS count FROM affiliate_referral_visits WHERE partner_id=?')
      .get(partner.id).count;
    const conversions = db.prepare(`
      SELECT COUNT(*) AS count FROM orders
      WHERE affiliate_partner_id=? AND order_type='ticket' AND amount_kes>0 AND status IN ('paid','confirmed')
    `).get(partner.id).count;
    const payouts = db.prepare(`
      SELECT amount_kes AS amountKes,reference,note,created_at AS createdAt
      FROM affiliate_payouts WHERE partner_id=? ORDER BY created_at DESC LIMIT 50
    `).all(partner.id);
    res.json({
      partner: {
        ...partner,
        referralUrl: partner.referralCode ? `${publicSiteUrl}/events.html?ref=${partner.referralCode}` : null,
        clicks,
        conversions,
        ...totals,
        payouts
      }
    });
  });

  app.post('/api/partners/apply', requireAccount, requirePartnerTermsAcknowledgement, partnerApplicationLimiter, (req, res) => {
    const socialPlatform = req.body?.socialPlatform;
    const profileUrl = typeof req.body?.profileUrl === 'string' ? req.body.profileUrl.trim() : '';
    const audienceDescription = typeof req.body?.audienceDescription === 'string' ? req.body.audienceDescription.trim() : '';
    if (!['Instagram','TikTok','YouTube','Facebook','Other'].includes(socialPlatform)) {
      return res.status(400).json({ error: 'Choose a supported social platform.' });
    }
    if (profileUrl.length > 2048) return res.status(400).json({ error: 'Profile link must be 2,048 characters or fewer.' });
    try {
      const url = new URL(profileUrl);
      if (url.protocol !== 'https:') return res.status(400).json({ error: 'Use a secure HTTPS link to your public profile.' });
    } catch (error) {
      return res.status(400).json({ error: 'Enter a valid public social profile link.' });
    }
    if (audienceDescription.length < 20 || audienceDescription.length > 1500) {
      return res.status(400).json({ error: 'Describe your audience and how you would promote events (20–1,500 characters).' });
    }
    const existing = db.prepare(`
      SELECT id,status,referral_code AS referralCode,commission_percent AS commissionPercent
      FROM affiliate_partners WHERE account_id=?
    `).get(req.account.id);
    if (existing && existing.status === 'suspended') {
      return res.status(409).json({ error: 'Your creator account is paused. Contact Valor Africa if you need help.' });
    }
    const id = existing ? existing.id : crypto.randomUUID();
    const referralCode = existing?.referralCode || allocateAffiliateReferralCode();
    if (!referralCode) return res.status(503).json({ error: 'Could not allocate a unique referral code. Please retry.' });
    const commissionPercent = existing?.status === 'approved' && existing.commissionPercent
      ? existing.commissionPercent
      : CREATOR_COMMISSION_PERCENT;
    if (existing) {
      db.prepare(`
        UPDATE affiliate_partners SET social_platform=?,profile_url=?,audience_description=?,
          status='approved',referral_code=?,commission_percent=?,admin_note='',reviewed_at=NULL WHERE id=?
      `).run(socialPlatform, profileUrl, audienceDescription, referralCode, commissionPercent, id);
    } else {
      db.prepare(`
        INSERT INTO affiliate_partners
          (id,account_id,social_platform,profile_url,audience_description,status,referral_code,commission_percent)
        VALUES (?,?,?,?,?,'approved',?,?)
      `).run(id, req.account.id, socialPlatform, profileUrl, audienceDescription, referralCode, CREATOR_COMMISSION_PERCENT);
    }
    res.status(existing && existing.status === 'approved' ? 200 : 201).json({
      status: 'approved',
      referralCode,
      commissionPercent,
      message: `Your creator account is active. Your referral link is ready, with a ${commissionPercent}% commission on eligible paid ticket sales.`
    });
  });

  const SPONSORSHIP_TRIAL_DAYS = 7;
  const sponsorshipTiers = {
    community: { label: 'Community Sponsor', priceKes: 25000, days: 14, rank: 1 },
    city: { label: 'City Sponsor', priceKes: 75000, days: 30, rank: 2 },
    premium: { label: 'Premium Partner', priceKes: 200000, days: 60, rank: 3 }
  };

  app.get('/api/partnership-applications/sponsorship-tiers', (req, res) => {
    res.json({
      tiers: Object.entries(sponsorshipTiers).map(([id, tier]) => ({ id, label: tier.label, priceKes: tier.priceKes }))
    });
  });

  app.get('/api/sponsorships/tiers', (req, res) => {
    res.json({
      tiers: Object.entries(sponsorshipTiers).map(([id, tier]) => ({
        id, label: tier.label, priceKes: tier.priceKes, days: tier.days
      }))
    });
  });

  app.get('/api/sponsorships/active', (req, res) => {
    const rows = db.prepare(`
      SELECT id AS trackingId,tier,brand_name AS brandName,
        website_url AS websiteUrl,logo_url AS logoUrl,ends_at AS endsAt
      FROM sponsorship_purchases
      WHERE status='active' AND julianday(ends_at) > julianday('now')
      ORDER BY is_trial, CASE tier WHEN 'premium' THEN 0 WHEN 'city' THEN 1 ELSE 2 END, paid_at DESC
      LIMIT 30
    `).all();
    res.json({ sponsors: rows });
  });

  app.get('/api/sponsorships/featured-billboard', (req, res) => {
    const rows = db.prepare(`
      SELECT id,brand_name AS brandName,tagline,website_url AS websiteUrl,
        video_url AS videoUrl,video_poster_url AS videoPosterUrl
      FROM sponsorship_purchases
      WHERE status='active' AND julianday(ends_at) > julianday('now') AND video_url != ''
      ORDER BY is_trial, COALESCE(paid_at, starts_at) DESC
      LIMIT 10
    `).all();
    const absolutize = (value) => (value && value.startsWith('/') ? `${req.protocol}://${req.get('host')}${value}` : value);
    res.json({
      sponsors: rows.map((row) => ({ ...row, videoUrl: absolutize(row.videoUrl), videoPosterUrl: absolutize(row.videoPosterUrl) }))
    });
  });

  app.get('/api/sponsorships/:id/click', sponsorshipClickLimiter, (req, res) => {
    const placement = typeof req.query.placement === 'string' ? req.query.placement : '';
    if (!['home-sponsor-strip', 'homepage-billboard'].includes(placement)) {
      return res.status(400).json({ error: 'Choose a supported sponsorship placement.' });
    }
    const purchase = db.prepare(`
      SELECT id,website_url AS websiteUrl FROM sponsorship_purchases
      WHERE id=? AND status='active' AND julianday(starts_at) <= julianday('now')
        AND julianday(ends_at) > julianday('now')
    `).get(req.params.id);
    if (!purchase || !purchase.websiteUrl) return res.status(404).json({ error: 'Active sponsor website not found.' });
    let destination;
    try {
      destination = new URL(purchase.websiteUrl);
    } catch (error) {
      return res.status(409).json({ error: 'This sponsor website is not a valid approved destination.' });
    }
    if (destination.protocol !== 'https:' || destination.username || destination.password) {
      return res.status(409).json({ error: 'This sponsor website is not a valid approved destination.' });
    }
    db.prepare(`
      INSERT INTO sponsorship_clicks (id,sponsorship_purchase_id,placement)
      VALUES (?,?,?)
    `).run(crypto.randomUUID(), purchase.id, placement);
    res.set('Cache-Control', 'no-store');
    res.redirect(302, destination.href);
  });

  app.get('/api/sponsorships/:id/events/:eventId/click', sponsorshipClickLimiter, (req, res) => {
    const campaignEvent = db.prepare(`
      SELECT p.id AS purchaseId,e.id AS eventId,e.slug
      FROM sponsorship_purchases p
      JOIN sponsorship_campaign_events ce ON ce.sponsorship_purchase_id=p.id
        AND ce.event_id=? AND ce.active=1
      JOIN events e ON e.id=ce.event_id
      WHERE p.id=? AND p.status='active'
        AND julianday(p.starts_at) <= julianday('now') AND julianday(p.ends_at) > julianday('now')
        AND e.status='approved' AND e.deleted_at IS NULL
        AND julianday(e.starts_at) > julianday('now')
    `).get(req.params.eventId, req.params.id);
    if (!campaignEvent) return res.status(404).json({ error: 'This sponsorship event link is no longer active.' });
    const clickId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO sponsorship_clicks (id,sponsorship_purchase_id,event_id,placement)
      VALUES (?,?,?,'event-referral')
    `).run(clickId, campaignEvent.purchaseId, campaignEvent.eventId);
    const destination = new URL('/event.html', publicSiteUrl);
    destination.searchParams.set('slug', campaignEvent.slug);
    destination.searchParams.set('sponsor_click', clickId);
    destination.searchParams.set('sponsor_event', campaignEvent.eventId);
    res.set('Cache-Control', 'no-store');
    res.redirect(302, destination.href);
  });

  app.post('/api/sponsorships/:id/viewable-impressions', sponsorshipImpressionLimiter, (req, res) => {
    const impressionId = typeof req.body?.impressionId === 'string' ? req.body.impressionId.trim() : '';
    const placement = typeof req.body?.placement === 'string' ? req.body.placement.trim() : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(impressionId)) {
      return res.status(400).json({ error: 'A valid impression ID is required.' });
    }
    if (!['home-sponsor-strip', 'homepage-billboard'].includes(placement)) {
      return res.status(400).json({ error: 'Choose a supported sponsorship placement.' });
    }
    const sponsorship = db.prepare(`
      SELECT id FROM sponsorship_purchases
      WHERE id=? AND status='active' AND julianday(starts_at) <= julianday('now')
        AND julianday(ends_at) > julianday('now')
    `).get(req.params.id);
    if (!sponsorship) return res.status(404).json({ error: 'Active sponsorship not found.' });
    const result = db.prepare(`
      INSERT OR IGNORE INTO sponsorship_viewable_impressions
        (impression_id,sponsorship_purchase_id,placement)
      VALUES (?,?,?)
    `).run(impressionId, sponsorship.id, placement);
    res.status(202).json({ recorded: result.changes === 1 });
  });

  app.put('/api/sponsorships/:id/events', requireAccount, requirePartnerTermsAcknowledgement, (req, res) => {
    const purchase = db.prepare(`
      SELECT id FROM sponsorship_purchases
      WHERE id=? AND account_id=? AND status='active'
        AND julianday(starts_at) <= julianday('now') AND julianday(ends_at) > julianday('now')
    `).get(req.params.id, req.account.id);
    if (!purchase) return res.status(404).json({ error: 'Active sponsorship not found in your account.' });
    const eventIds = req.body?.eventIds;
    if (!Array.isArray(eventIds) || eventIds.length > 10 ||
        eventIds.some((id) => typeof id !== 'string' || !id.trim()) ||
        new Set(eventIds).size !== eventIds.length) {
      return res.status(400).json({ error: 'Choose up to 10 unique events for this campaign.' });
    }
    const eligibleEvents = eventIds.length
      ? db.prepare(`
          SELECT id FROM events
          WHERE id IN (${eventIds.map(() => '?').join(',')})
            AND status='approved' AND deleted_at IS NULL
            AND julianday(starts_at) > julianday('now')
        `).all(...eventIds)
      : [];
    if (eligibleEvents.length !== eventIds.length) {
      return res.status(400).json({ error: 'Choose only published upcoming events.' });
    }
    db.transaction(() => {
      db.prepare(`
        UPDATE sponsorship_campaign_events SET active=0,updated_at=datetime('now')
        WHERE sponsorship_purchase_id=?
      `).run(purchase.id);
      const upsert = db.prepare(`
        INSERT INTO sponsorship_campaign_events (sponsorship_purchase_id,event_id)
        VALUES (?,?)
        ON CONFLICT(sponsorship_purchase_id,event_id)
        DO UPDATE SET active=1,updated_at=datetime('now')
      `);
      eventIds.forEach((eventId) => upsert.run(purchase.id, eventId));
    })();
    res.json({ eventIds });
  });

  app.get('/api/sponsorships/:id/report', requireAccount, (req, res) => {
    const campaign = db.prepare(`
      SELECT id,tier,brand_name AS brandName,amount_kes AS amountKes,status,
        starts_at AS startsAt,ends_at AS endsAt,created_at AS createdAt,is_trial AS isTrial
      FROM sponsorship_purchases WHERE id=? AND account_id=?
    `).get(req.params.id, req.account.id);
    if (!campaign) return res.status(404).json({ error: 'Sponsorship campaign not found in your account.' });
    const defaultStart = (campaign.startsAt || campaign.createdAt).slice(0, 10);
    const today = new Date().toISOString().slice(0, 10);
    const defaultEnd = campaign.endsAt && campaign.endsAt.slice(0, 10) < today
      ? campaign.endsAt.slice(0, 10)
      : today;
    const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : defaultStart;
    const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : defaultEnd;
    const validDate = (value) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const date = new Date(`${value}T00:00:00.000Z`);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!validDate(startDate) || !validDate(endDate) || startDate > endDate) {
      return res.status(400).json({ error: 'Choose a valid date range.' });
    }
    if ((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86400000 > 365) {
      return res.status(400).json({ error: 'Campaign reports can cover up to 366 days at a time.' });
    }

    const impressions = db.prepare(`
      SELECT placement,COUNT(*) AS count
      FROM sponsorship_viewable_impressions
      WHERE sponsorship_purchase_id=? AND date(created_at) BETWEEN ? AND ?
      GROUP BY placement
    `).all(campaign.id, startDate, endDate);
    const clicks = db.prepare(`
      SELECT placement,COUNT(*) AS count
      FROM sponsorship_clicks
      WHERE sponsorship_purchase_id=? AND date(created_at) BETWEEN ? AND ?
      GROUP BY placement
    `).all(campaign.id, startDate, endDate);
    const placements = new Map();
    impressions.forEach((row) => placements.set(row.placement, { placement: row.placement, impressions: row.count, clicks: 0 }));
    clicks.forEach((row) => {
      const entry = placements.get(row.placement) || { placement: row.placement, impressions: 0, clicks: 0 };
      entry.clicks = row.count;
      placements.set(row.placement, entry);
    });
    const placementReport = Array.from(placements.values()).map((entry) => ({
      ...entry,
      clickThroughRate: entry.impressions ? entry.clicks / entry.impressions : null
    }));
    const homePlacement = placements.get('home-sponsor-strip') || { impressions: 0, clicks: 0 };
    const eventLinkClicks = db.prepare(`
      SELECT COUNT(*) AS count FROM sponsorship_clicks
      WHERE sponsorship_purchase_id=? AND placement='event-referral'
        AND date(created_at) BETWEEN ? AND ?
    `).get(campaign.id, startDate, endDate).count;
    const sales = db.prepare(`
      SELECT COUNT(*) AS paidOrders,COALESCE(SUM(quantity*admits),0) AS tickets,
        COALESCE(SUM(amount_kes),0) AS salesKes
      FROM orders
      WHERE sponsorship_purchase_id=? AND order_type='ticket' AND status='paid'
        AND amount_kes>0 AND date(paid_at) BETWEEN ? AND ?
    `).get(campaign.id, startDate, endDate);
    const events = db.prepare(`
      SELECT ce.event_id AS eventId,e.title,e.slug,e.city,e.starts_at AS startsAt,ce.active
      FROM sponsorship_campaign_events ce JOIN events e ON e.id=ce.event_id
      WHERE ce.sponsorship_purchase_id=?
      ORDER BY e.starts_at
    `).all(campaign.id);
    const deliveries = db.prepare(`
      SELECT d.id,d.event_id AS eventId,e.title AS eventTitle,
        d.attendance_count AS attendanceCount,d.check_in_count AS checkInCount,
        d.samples_redeemed AS samplesRedeemed,d.other_deliverables AS otherDeliverables,
        d.status,d.submitted_at AS submittedAt,d.verified_at AS verifiedAt,
        d.verification_note AS verificationNote,a.username AS verifiedBy
      FROM sponsorship_event_deliveries d
      JOIN events e ON e.id=d.event_id
      LEFT JOIN admins a ON a.id=d.verified_by_admin_id
      WHERE d.sponsorship_purchase_id=?
      ORDER BY e.starts_at DESC
    `).all(campaign.id);
    const totalClicks = placementReport.reduce((total, entry) => total + entry.clicks, 0);
    const paidOrders = sales.paidOrders;
    res.json({
      campaign,
      range: { startDate, endDate },
      placements: placementReport,
      metrics: {
        impressions: placementReport.reduce((total, entry) => total + entry.impressions, 0),
        clicks: totalClicks,
        homepageClickThroughRate: homePlacement.impressions ? homePlacement.clicks / homePlacement.impressions : null,
        eventLinkClicks,
        attributedPaidOrders: paidOrders,
        attributedTickets: sales.tickets,
        attributedSalesKes: sales.salesKes,
        ticketConversionRate: eventLinkClicks ? paidOrders / eventLinkClicks : null,
        costPerClickKes: totalClicks && !campaign.isTrial ? campaign.amountKes / totalClicks : null
      },
      events,
      deliveries
    });
  });

  app.get('/api/sponsorships/me', requireAccount, (req, res) => {
    const purchases = db.prepare(`
      SELECT id AS purchaseId,tier,brand_name AS brandName,status,
        payment_method AS paymentMethod,amount_kes AS amountKes,
        result_description AS resultDescription,starts_at AS startsAt,
        ends_at AS endsAt,created_at AS createdAt,
        website_url AS websiteUrl,logo_url AS logoUrl,
        video_url AS videoUrl,video_poster_url AS videoPosterUrl,tagline,is_trial AS isTrial,
        (SELECT COUNT(*) FROM sponsorship_viewable_impressions i
          WHERE i.sponsorship_purchase_id=sponsorship_purchases.id) AS viewableImpressions
      FROM sponsorship_purchases
      WHERE account_id=?
      ORDER BY created_at DESC
      LIMIT 100
    `).all(req.account.id);
    const campaignEvents = db.prepare(`
      SELECT ce.sponsorship_purchase_id AS purchaseId,e.id AS eventId,e.title,e.slug,
        e.city,e.starts_at AS startsAt,ce.active
      FROM sponsorship_campaign_events ce JOIN events e ON e.id=ce.event_id
      JOIN sponsorship_purchases p ON p.id=ce.sponsorship_purchase_id
      WHERE p.account_id=?
      ORDER BY e.starts_at
    `).all(req.account.id);
    const eventsByPurchase = new Map();
    campaignEvents.forEach((event) => {
      const events = eventsByPurchase.get(event.purchaseId) || [];
      events.push(event);
      eventsByPurchase.set(event.purchaseId, events);
    });
    res.json({
      purchases: purchases.map((purchase) => ({
        ...purchase,
        events: eventsByPurchase.get(purchase.purchaseId) || []
      }))
    });
  });

  app.get('/api/partnership-applications/me', requireAccount, (req, res) => {
    db.prepare(`
      UPDATE partnership_applications SET status='approved',updated_at=datetime('now')
      WHERE account_id=? AND application_type!='investment' AND status='pending'
    `).run(req.account.id);
    db.prepare(`
      UPDATE partnership_applications SET status='received',updated_at=datetime('now')
      WHERE account_id=? AND application_type='investment' AND status='pending'
    `).run(req.account.id);
    const applications = db.prepare(`
      SELECT id,application_type AS type,organization_name AS organizationName,
        website_url AS websiteUrl,application_details AS applicationDetails,
        requested_support AS requestedSupport,sponsorship_tier AS sponsorshipTier,status,admin_note AS adminNote,
        created_at AS createdAt,updated_at AS updatedAt,reviewed_at AS reviewedAt
      FROM partnership_applications WHERE account_id=? ORDER BY application_type
    `).all(req.account.id);
    res.json({ applications });
  });

  app.post('/api/partnership-applications', requireAccount, requirePartnerTermsAcknowledgement, partnerApplicationLimiter, (req, res) => {
    const type = req.body?.type;
    const organizationName = typeof req.body?.organizationName === 'string' ? req.body.organizationName.trim() : '';
    const websiteUrl = typeof req.body?.websiteUrl === 'string' ? req.body.websiteUrl.trim() : '';
    const applicationDetails = typeof req.body?.applicationDetails === 'string' ? req.body.applicationDetails.trim() : '';
    const requestedSupport = typeof req.body?.requestedSupport === 'string' ? req.body.requestedSupport.trim() : '';
    const sponsorshipTier = typeof req.body?.sponsorshipTier === 'string' ? req.body.sponsorshipTier.trim() : '';
    if (!PARTNER_APPLICATION_TYPES.includes(type)) {
      return res.status(400).json({ error: 'Choose a supported partner program.' });
    }
    if (!organizationName || organizationName.length > 160) {
      return res.status(400).json({ error: 'Organization name is required and must be 160 characters or fewer.' });
    }
    if (type !== 'sponsor' && sponsorshipTier) {
      return res.status(400).json({ error: 'Sponsorship packages are only available for sponsor applications.' });
    }
    if (sponsorshipTier && !Object.keys(sponsorshipTiers).includes(sponsorshipTier)) {
      return res.status(400).json({ error: 'Choose a valid sponsorship package, or leave it blank for a custom proposal.' });
    }
    if (websiteUrl) {
      if (websiteUrl.length > 2048) return res.status(400).json({ error: 'Website link must be 2,048 characters or fewer.' });
      try {
        if (new URL(websiteUrl).protocol !== 'https:') return res.status(400).json({ error: 'Website links must use HTTPS.' });
      } catch (error) {
        return res.status(400).json({ error: 'Enter a valid HTTPS website link.' });
      }
    }
    if (applicationDetails.length < 30 || applicationDetails.length > 3000) {
      return res.status(400).json({ error: 'Tell us about your organization and proposal (30–3,000 characters).' });
    }
    if (requestedSupport.length > 1000) return res.status(400).json({ error: 'Requested support must be 1,000 characters or fewer.' });
    const existing = db.prepare(`
      SELECT id,status FROM partnership_applications WHERE account_id=? AND application_type=?
    `).get(req.account.id, type);
    const id = existing ? existing.id : crypto.randomUUID();
    const tierToStore = type === 'sponsor' ? sponsorshipTier : '';
    const status = type === 'investment' ? 'received' : 'approved';
    if (existing) {
      db.prepare(`
        UPDATE partnership_applications SET organization_name=?,website_url=?,application_details=?,
          requested_support=?,sponsorship_tier=?,status=?,admin_note='',updated_at=datetime('now'),
          reviewed_at=NULL WHERE id=?
      `).run(organizationName, websiteUrl, applicationDetails, requestedSupport, tierToStore, status, id);
    } else {
      db.prepare(`
        INSERT INTO partnership_applications
          (id,account_id,application_type,organization_name,website_url,application_details,requested_support,sponsorship_tier,status)
        VALUES (?,?,?,?,?,?,?,?,?)
      `).run(id, req.account.id, type, organizationName, websiteUrl, applicationDetails, requestedSupport, tierToStore, status);
    }
    res.status(existing ? 200 : 201).json({
      id,
      status,
      message: type === 'investment'
        ? 'Your non-binding investment inquiry is recorded without an application review. It is not an investment offer or commitment; any investment would require separate due diligence and signed legal documents.'
        : `Your ${type} application is active immediately. No manual application review is required. Any custom service scope or price will be shown online before you purchase.`
    });
  });

  app.get('/api/partnership-applications/admin', requireAdmin, (req, res) => {
    const type = PARTNER_APPLICATION_TYPES.includes(req.query.type) ? req.query.type : null;
    const applications = (type
      ? db.prepare(`
          SELECT p.id,p.account_id AS accountId,a.email,a.display_name AS displayName,
            p.application_type AS type,p.organization_name AS organizationName,
            p.website_url AS websiteUrl,p.application_details AS applicationDetails,
            p.requested_support AS requestedSupport,p.sponsorship_tier AS sponsorshipTier,p.status,p.admin_note AS adminNote,
            p.created_at AS createdAt,p.updated_at AS updatedAt
          FROM partnership_applications p JOIN accounts a ON a.id=p.account_id
          WHERE p.application_type=? ORDER BY p.created_at DESC LIMIT 500
        `).all(type)
      : db.prepare(`
          SELECT p.id,p.account_id AS accountId,a.email,a.display_name AS displayName,
            p.application_type AS type,p.organization_name AS organizationName,
            p.website_url AS websiteUrl,p.application_details AS applicationDetails,
            p.requested_support AS requestedSupport,p.sponsorship_tier AS sponsorshipTier,p.status,p.admin_note AS adminNote,
            p.created_at AS createdAt,p.updated_at AS updatedAt
          FROM partnership_applications p JOIN accounts a ON a.id=p.account_id
          ORDER BY CASE p.status WHEN 'received' THEN 0 WHEN 'pending' THEN 1 WHEN 'contacted' THEN 2 ELSE 3 END,p.created_at DESC
          LIMIT 500
        `).all());
    res.json({ applications });
  });

  app.patch('/api/partnership-applications/admin/:id', requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT id FROM partnership_applications WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Partnership application not found.' });
    const { status, adminNote = '' } = req.body || {};
    if (!['received','contacted','approved','rejected','closed'].includes(status)) {
      return res.status(400).json({ error: 'Choose received, contacted, approved, rejected, or closed status.' });
    }
    if (typeof adminNote !== 'string' || adminNote.length > 1000) {
      return res.status(400).json({ error: 'Admin note must be 1,000 characters or fewer.' });
    }
    db.prepare(`
      UPDATE partnership_applications SET status=?,admin_note=?,updated_at=datetime('now'),
        reviewed_at=datetime('now') WHERE id=?
    `).run(status, adminNote.trim(), existing.id);
    res.json({ id: existing.id, status, message: 'Partnership application updated.' });
  });

  app.get('/api/partners/admin', requireAdmin, (req, res) => {
    const partners = db.prepare(`
      SELECT p.id,p.account_id AS accountId,a.email,a.display_name AS displayName,
        p.social_platform AS socialPlatform,p.profile_url AS profileUrl,
        p.audience_description AS audienceDescription,p.status,p.referral_code AS referralCode,
        p.commission_percent AS commissionPercent,p.admin_note AS adminNote,
        p.created_at AS createdAt,p.reviewed_at AS reviewedAt,
        (SELECT COUNT(*) FROM affiliate_referral_visits v WHERE v.partner_id=p.id) AS clicks,
        (SELECT COUNT(*) FROM orders o WHERE o.affiliate_partner_id=p.id AND o.order_type='ticket'
          AND o.amount_kes>0 AND o.status IN ('paid','confirmed')) AS conversions,
        (SELECT COALESCE(SUM(ROUND(o.amount_kes * o.affiliate_commission_percent / 100.0)),0)
          FROM orders o WHERE o.affiliate_partner_id=p.id AND o.order_type='ticket'
          AND o.status IN ('paid','confirmed')) AS earnedKes,
        (SELECT COALESCE(SUM(amount_kes),0) FROM affiliate_payouts ap WHERE ap.partner_id=p.id) AS paidKes
      FROM affiliate_partners p JOIN accounts a ON a.id=p.account_id
      ORDER BY CASE p.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,p.created_at DESC
      LIMIT 500
    `).all();
    res.json({
      partners: partners.map((partner) => ({
        ...partner,
        dueKes: Math.max(0, partner.earnedKes - partner.paidKes),
        referralUrl: partner.referralCode ? `${publicSiteUrl}/events.html?ref=${partner.referralCode}` : null
      }))
    });
  });

  app.patch('/api/partners/admin/:id', requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT * FROM affiliate_partners WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Creator partner not found.' });
    const { status, commissionPercent, adminNote = '' } = req.body || {};
    if (!['approved','rejected','suspended'].includes(status)) {
      return res.status(400).json({ error: 'Choose approved, rejected, or suspended status.' });
    }
    if (typeof adminNote !== 'string' || adminNote.length > 1000) {
      return res.status(400).json({ error: 'Admin note must be 1,000 characters or fewer.' });
    }
    if (status === 'approved' && (!Number.isFinite(commissionPercent) || commissionPercent <= 0 || commissionPercent > 100)) {
      return res.status(400).json({ error: 'Enter the individually agreed commission rate (greater than 0 and no more than 100 percent).' });
    }
    let referralCode = existing.referral_code;
    if (status === 'approved' && !referralCode) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = crypto.randomBytes(5).toString('hex').toUpperCase();
        if (!db.prepare('SELECT 1 FROM affiliate_partners WHERE referral_code=?').get(candidate)) {
          referralCode = candidate;
          break;
        }
      }
      if (!referralCode) return res.status(503).json({ error: 'Could not allocate a unique referral code. Please retry.' });
    }
    db.prepare(`
      UPDATE affiliate_partners SET status=?,commission_percent=?,referral_code=?,admin_note=?,
        reviewed_at=datetime('now') WHERE id=?
    `).run(status, status === 'approved' ? commissionPercent : existing.commission_percent, referralCode, adminNote.trim(), existing.id);
    res.json({ id: existing.id, status, commissionPercent: status === 'approved' ? commissionPercent : existing.commission_percent, referralCode });
  });

  app.post('/api/partners/admin/:id/payout', requireAdmin, (req, res) => {
    const partner = db.prepare('SELECT id,status FROM affiliate_partners WHERE id=?').get(req.params.id);
    if (!partner) return res.status(404).json({ error: 'Creator partner not found.' });
    const { amountKes, reference, note = '' } = req.body || {};
    if (!Number.isSafeInteger(amountKes) || amountKes < 1) {
      return res.status(400).json({ error: 'Payout amount must be a positive whole KES amount.' });
    }
    if (typeof reference !== 'string' || !reference.trim() || reference.trim().length > 120) {
      return res.status(400).json({ error: 'Enter the payout receipt or reference (120 characters maximum).' });
    }
    if (typeof note !== 'string' || note.length > 500) {
      return res.status(400).json({ error: 'Payout note must be 500 characters or fewer.' });
    }
    try {
      db.transaction(() => {
        const totals = affiliateEarnings(partner.id);
        if (db.prepare('SELECT 1 FROM affiliate_payouts WHERE partner_id=? AND reference=?').get(partner.id, reference.trim())) {
          throw Object.assign(new Error('That payout reference has already been recorded for this partner.'), { statusCode: 409 });
        }
        if (amountKes > totals.dueKes) {
          throw Object.assign(new Error(`Payout cannot exceed the KES ${totals.dueKes.toLocaleString('en-KE')} balance due.`), { statusCode: 409 });
        }
        db.prepare(`
          INSERT INTO affiliate_payouts (id,partner_id,amount_kes,reference,note,admin_id)
          VALUES (?,?,?,?,?,?)
        `).run(crypto.randomUUID(), partner.id, amountKes, reference.trim(), note.trim(), req.admin.sub);
      })();
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      throw error;
    }
    res.status(201).json({ message: 'Manual payout recorded.' });
  });

  app.get('/sitemap-events.xml', (req, res) => {
    // Keep in sync with the city filter chips in events.html (#allCities) — a city
    // outside this list has no matching chip, so a landing page for it wouldn't
    // get the city-specific title/description events.js applies on load.
    const knownCities = ['Nairobi', 'Mombasa', 'Kisumu', 'Nakuru', 'Eldoret', 'Naivasha', 'Nyeri', 'Kitale', 'Malindi'];
    const rows = db.prepare(`
      SELECT slug, city, starts_at, created_at, reviewed_at
      FROM events
      WHERE status = 'approved' AND deleted_at IS NULL
      ORDER BY starts_at DESC
      LIMIT 5000
    `).all();
    const escapeXml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
    }[char]));
    const eventUrls = rows.map((row) => {
      const lastmod = (row.reviewed_at || row.created_at || '').slice(0, 10);
      const loc = `${publicSiteUrl}/event.html?slug=${encodeURIComponent(row.slug)}`;
      return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <priority>0.7</priority>\n  </url>`;
    });
    const upcomingRows = db.prepare(`
      SELECT DISTINCT city FROM events
      WHERE status = 'approved' AND deleted_at IS NULL
        AND julianday(starts_at) > julianday('now') AND julianday(ends_at) > julianday('now')
    `).all();
    const liveCities = new Set(upcomingRows.map((row) => row.city));
    const cityUrls = knownCities
      .filter((city) => liveCities.has(city))
      .map((city) => {
        const loc = `${publicSiteUrl}/events.html?city=${encodeURIComponent(city)}`;
        return `  <url>\n    <loc>${escapeXml(loc)}</loc>\n    <priority>0.6</priority>\n  </url>`;
      });
    const urls = [...eventUrls, ...cityUrls].join('\n');
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
  });

  app.get('/api/events', (req, res) => {
    const rows = db.prepare(`
      SELECT e.*,
        COALESCE((
          SELECT SUM(o.quantity*o.admits) FROM orders o
          WHERE o.event_id=e.id AND o.order_type='ticket' AND o.status IN ('paid','confirmed')
        ),0) AS tickets_sold
      FROM events e
      WHERE e.status = 'approved' AND e.deleted_at IS NULL
        AND julianday(e.ends_at) > julianday('now')
        AND (
          julianday(e.starts_at) > julianday('now')
          OR (
            e.category = 'Movies & Cinema'
            AND EXISTS (
              SELECT 1 FROM json_each(CASE WHEN json_valid(e.tags_json) THEN e.tags_json ELSE '[]' END) tag
              WHERE tag.type = 'text'
                AND tag.value LIKE 'Showtime: %'
                AND julianday(substr(tag.value, 11)) > julianday('now')
            )
          )
        )
      ORDER BY e.starts_at ASC LIMIT 100
    `).all();
    res.json({ events: rows.map((row) => ({ ...publicEventWithNextMovieShowtime(row), ticketsSold: row.tickets_sold })) });
  });

  app.get('/api/events/:eventId/reviews', (req, res, next) => {
    try {
      const eventExists = db.prepare(`SELECT 1 FROM events WHERE id=? LIMIT 1`).get(req.params.eventId);
      if (!eventExists) return res.status(404).json({ error: 'This event is not available.' });
      const summary = db.prepare(`
        SELECT
          SUM(CASE WHEN f.loved=1 THEN 1 ELSE 0 END) AS loveCount,
          COUNT(CASE WHEN julianday(e.ends_at) <= julianday('now') THEN f.rating END) AS ratingCount,
          AVG(CASE WHEN julianday(e.ends_at) <= julianday('now') THEN f.rating END) AS averageRating,
          SUM(CASE WHEN julianday(e.ends_at) <= julianday('now') AND TRIM(f.review) <> '' THEN 1 ELSE 0 END) AS reviewCount
        FROM event_feedback f
        JOIN events e ON e.id=f.event_id
        WHERE event_id=? AND (loved=1 OR rating IS NOT NULL OR TRIM(review) <> '')
      `).get(req.params.eventId);
      const reviews = db.prepare(`
        SELECT COALESCE(NULLIF(TRIM(a.display_name), ''), 'Valor attendee') AS displayName,
          f.rating,f.review,f.updated_at AS updatedAt
        FROM event_feedback f
        JOIN accounts a ON a.id=f.account_id
        JOIN events e ON e.id=f.event_id
        WHERE f.event_id=? AND TRIM(f.review) <> '' AND julianday(e.ends_at) <= julianday('now')
        ORDER BY datetime(f.updated_at) DESC
        LIMIT 20
      `).all(req.params.eventId);
      res.json({
        averageRating: summary.averageRating === null ? null : Number(Number(summary.averageRating).toFixed(1)),
        ratingCount: summary.ratingCount || 0,
        loveCount: summary.loveCount || 0,
        reviewCount: summary.reviewCount || 0,
        reviews: reviews.map((review) => ({
          displayName: review.displayName,
          rating: review.rating,
          review: review.review,
          updatedAt: review.updatedAt
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/reviews/highlights', (req, res, next) => {
    try {
      const rows = db.prepare(`
        SELECT e.title AS eventTitle, e.slug AS eventSlug, e.city,
          f.rating, f.review, f.updated_at AS updatedAt,
          COALESCE(NULLIF(TRIM(a.display_name), ''), 'Valor attendee') AS displayName
        FROM event_feedback f
        JOIN events e ON e.id = f.event_id
        JOIN accounts a ON a.id = f.account_id
        WHERE e.status='approved' AND e.deleted_at IS NULL
          AND f.rating IS NOT NULL AND TRIM(f.review) <> ''
          AND julianday(e.ends_at) <= julianday('now')
        ORDER BY datetime(f.updated_at) DESC
        LIMIT 9
      `).all();
      res.json({
        highlights: rows.map((row) => ({
          eventTitle: row.eventTitle,
          eventSlug: row.eventSlug,
          city: row.city,
          rating: row.rating,
          review: row.review,
          displayName: row.displayName,
          updatedAt: row.updatedAt
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/events/by-slug/:slug', (req, res) => {
    const row = db.prepare(`
      SELECT e.*,
        (SELECT COALESCE(SUM(o.quantity*o.admits),0) FROM orders o
          WHERE o.event_id=e.id AND o.order_type='ticket' AND o.status IN ('paid','confirmed')) AS tickets_sold
      FROM events e WHERE e.slug = ? AND e.status = 'approved' AND e.deleted_at IS NULL
    `).get(req.params.slug);
    if (!row) return res.status(404).json({ error: 'This event is not available.' });
    res.json({
      event: {
        ...publicEventWithNextMovieShowtime(row),
        ticketsSold: row.tickets_sold,
        soldOut: row.capacity !== null && row.tickets_sold >= row.capacity
      }
    });
  });

  // Social apps (WhatsApp, Facebook, X, Slack, Telegram) fetch a shared link's HTML directly and
  // read its <meta> tags without running JavaScript, so event.html's client-rendered Event meta
  // never reaches them — every shared event looked like the generic homepage. This endpoint
  // server-renders the real title/description/image for that one event, then sends a human
  // visitor straight on to the interactive page; share links should point here, not at event.html.
  app.get('/share/event/:slug', (req, res) => {
    const row = db.prepare(`
      SELECT title, description, poster_url, starts_at, venue_name, city
      FROM events WHERE slug = ? AND status = 'approved' AND deleted_at IS NULL
    `).get(req.params.slug);
    const eventUrl = `${publicSiteUrl}/event/${encodeURIComponent(req.params.slug)}/`;
    if (!row) {
      res.redirect(302, `${publicSiteUrl}/events.html`);
      return;
    }
    const title = `${row.title} | Valor Africa Events`;
    const rawDescription = (row.description && row.description.trim().replace(/\s+/g, ' '))
      || `Event details and tickets for ${row.title} on Valor Africa Events.`;
    const description = rawDescription.length > 300 ? `${rawDescription.slice(0, 299)}…` : rawDescription;
    const imageUrl = row.poster_url
      ? `${req.protocol}://${req.get('host')}${row.poster_url}`
      : `${publicSiteUrl}/images/events/valor-event-default.jpg`;
    res.type('html').send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta name="robots" content="noindex, follow">
<link rel="canonical" href="${escapeHtml(eventUrl)}">
<meta property="og:type" content="event">
<meta property="og:site_name" content="Valor Africa Events">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(eventUrl)}">
<meta property="og:image" content="${escapeHtml(imageUrl)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${escapeHtml(imageUrl)}">
<meta http-equiv="refresh" content="0; url=${escapeHtml(eventUrl)}">
</head>
<body>
<p>Loading <a href="${escapeHtml(eventUrl)}">${escapeHtml(row.title)}</a>&hellip;</p>
<script>location.replace(${JSON.stringify(eventUrl)});</script>
</body>
</html>
`);
  });

  app.post('/api/events/:id/views', eventViewLimiter, (req, res) => {
    const event = db.prepare("SELECT id FROM events WHERE id=? AND status='approved' AND deleted_at IS NULL").get(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    const adClickId = typeof req.body?.valorAdClickId === 'string' ? req.body.valorAdClickId.trim() : '';
    if (adClickId) {
      if (!uuidPattern.test(adClickId)) return res.status(400).json({ error: 'The promoted event referral link is invalid.' });
      db.prepare(`
        UPDATE ad_booking_clicks SET viewed_at=COALESCE(viewed_at,datetime('now'))
        WHERE id=? AND event_id=? AND datetime(created_at)>=datetime('now','-30 days')
      `).run(adClickId, event.id);
    }
    const today = new Date().toISOString().slice(0, 10);
    db.prepare(`
      INSERT INTO event_view_daily (event_id,view_date,view_count) VALUES (?,?,1)
      ON CONFLICT(event_id,view_date) DO UPDATE SET view_count=view_count+1
    `).run(event.id, today);
    res.status(204).end();
  });

  // First-party activity analytics. The browser only sends these after the visitor accepts
  // optional cookies (scripts/privacy-consent.js); withdrawing consent calls /forget.
  const activityEventTypes = new Set([
    'page_view','search','filter','event_view','favorite','share',
    'checkout_start','checkout_submit','checkout_result','sign_in'
  ]);
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const keptPathParameters = ['slug', 'category', 'city'];
  const ACTIVITY_RETENTION_DAYS = 395;

  // Keep only the path plus a few non-identifying parameters: order, ticket, and share links
  // carry access tokens or personal data in their query strings.
  function activityPath(value) {
    if (typeof value !== 'string' || !value.startsWith('/')) return '';
    let url;
    try {
      url = new URL(value, 'https://valorafrica.co.ke');
    } catch (error) {
      return '';
    }
    const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
    const kept = new URLSearchParams();
    keptPathParameters.forEach((key) => {
      const parameter = url.searchParams.get(key);
      if (parameter) kept.set(key, parameter);
    });
    const query = kept.toString();
    return `${pathname}${query ? `?${query}` : ''}`.slice(0, 300);
  }

  function activityText(value, maximum) {
    return typeof value === 'string' ? value.trim().slice(0, maximum) : '';
  }

  app.post('/api/analytics/events', activityLimiter, (req, res) => {
    const { visitorId, sessionId, events: batch } = req.body || {};
    if (typeof visitorId !== 'string' || !uuidPattern.test(visitorId)
        || typeof sessionId !== 'string' || !uuidPattern.test(sessionId)) {
      return res.status(400).json({ error: 'A valid visitor and session ID are required.' });
    }
    if (!Array.isArray(batch) || !batch.length || batch.length > 25) {
      return res.status(400).json({ error: 'Send between 1 and 25 activity events.' });
    }
    const accountId = findAccountForToken(bearerToken(req))?.id || null;
    const rows = batch
      .filter((entry) => entry && typeof entry === 'object' && activityEventTypes.has(entry.type))
      .map((entry) => ({
        type: entry.type,
        path: activityPath(entry.path),
        referrerPath: activityPath(entry.referrerPath),
        eventId: activityText(entry.eventId, 64) || null,
        value: activityText(entry.value, 120)
      }));
    const insert = db.prepare(`
      INSERT INTO activity_events (visitor_id,session_id,account_id,event_type,path,referrer_path,event_id,value)
      VALUES (?,?,?,?,?,?,?,?)
    `);
    db.transaction(() => {
      rows.forEach((row) => insert.run(
        visitorId, sessionId, accountId, row.type, row.path, row.referrerPath, row.eventId, row.value
      ));
    })();
    res.status(202).json({ recorded: rows.length });
  });

  app.post('/api/analytics/consent', consentChoiceLimiter, (req, res) => {
    const choice = req.body?.choice;
    if (!['accepted', 'rejected'].includes(choice)) return res.status(400).json({ error: 'Choose accepted or rejected.' });
    db.prepare(`
      INSERT INTO consent_choice_daily (choice_date,choice,choice_count) VALUES (?,?,1)
      ON CONFLICT(choice_date,choice) DO UPDATE SET choice_count=choice_count+1
    `).run(new Date().toISOString().slice(0, 10), choice);
    res.status(204).end();
  });

  app.post('/api/analytics/forget', consentChoiceLimiter, (req, res) => {
    const visitorId = req.body?.visitorId;
    if (typeof visitorId !== 'string' || !uuidPattern.test(visitorId)) {
      return res.status(400).json({ error: 'A valid visitor ID is required.' });
    }
    db.prepare('DELETE FROM activity_events WHERE visitor_id=?').run(visitorId);
    res.status(204).end();
  });

  app.locals.purgeOldActivity = () => db.prepare(
    `DELETE FROM activity_events WHERE created_at < datetime('now', ?)`
  ).run(`-${ACTIVITY_RETENTION_DAYS} days`).changes;

  app.get('/api/analytics/admin/summary', requireAdmin, (req, res) => {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const since = `-${days} days`;
    const windowStart = db.prepare("SELECT datetime('now', ?) AS start").get(since).start;
    const totals = db.prepare(`
      SELECT COUNT(DISTINCT visitor_id) AS visitors,COUNT(DISTINCT session_id) AS sessions,
        SUM(event_type='page_view') AS pageViews,
        COUNT(DISTINCT account_id) AS signedInVisitors
      FROM activity_events WHERE created_at >= ?
    `).get(windowStart);
    const dailyRows = db.prepare(`
      SELECT substr(created_at,1,10) AS date,COUNT(DISTINCT visitor_id) AS visitors,
        SUM(event_type='page_view') AS pageViews
      FROM activity_events WHERE created_at >= ?
      GROUP BY substr(created_at,1,10)
    `).all(windowStart);
    const dailyByDate = new Map(dailyRows.map((row) => [row.date, row]));
    const daily = [];
    for (let offset = days - 1; offset >= 0; offset -= 1) {
      const date = new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
      const row = dailyByDate.get(date);
      daily.push({ date, visitors: row ? row.visitors : 0, pageViews: row ? row.pageViews : 0 });
    }
    const topPages = db.prepare(`
      SELECT path,COUNT(*) AS views,COUNT(DISTINCT visitor_id) AS visitors
      FROM activity_events WHERE event_type='page_view' AND created_at >= ?
      GROUP BY path ORDER BY views DESC LIMIT 15
    `).all(windowStart);
    const navigation = db.prepare(`
      SELECT fromPath,toPath,COUNT(*) AS count FROM (
        SELECT LAG(path) OVER (PARTITION BY session_id ORDER BY id) AS fromPath,path AS toPath
        FROM activity_events WHERE event_type='page_view' AND created_at >= ?
      )
      WHERE fromPath IS NOT NULL AND fromPath != toPath
      GROUP BY fromPath,toPath ORDER BY count DESC LIMIT 15
    `).all(windowStart);
    const funnelCounts = db.prepare(`
      SELECT
        COUNT(DISTINCT CASE WHEN event_type='event_view' THEN session_id END) AS viewed,
        COUNT(DISTINCT CASE WHEN event_type='checkout_start' THEN session_id END) AS started,
        COUNT(DISTINCT CASE WHEN event_type='checkout_submit' THEN session_id END) AS submitted,
        COUNT(DISTINCT CASE WHEN event_type='checkout_result' AND value IN ('paid','confirmed') THEN session_id END) AS completed
      FROM activity_events WHERE created_at >= ?
    `).get(windowStart);
    const funnelSteps = [
      ['viewed', 'Viewed an event'],
      ['started', 'Started checkout'],
      ['submitted', 'Submitted payment details'],
      ['completed', 'Got a paid or free ticket']
    ];
    const funnel = funnelSteps.map(([key, label], index) => {
      const count = funnelCounts[key];
      const previous = index ? funnelCounts[funnelSteps[index - 1][0]] : null;
      return { step: key, label, sessions: count, fromPrevious: previous ? count / previous : null };
    });
    const rankedValues = (type) => db.prepare(`
      SELECT lower(value) AS value,COUNT(*) AS count
      FROM activity_events WHERE event_type=? AND value != '' AND created_at >= ?
      GROUP BY lower(value) ORDER BY count DESC LIMIT 15
    `).all(type, windowStart);
    const topEvents = db.prepare(`
      SELECT a.event_id AS eventId,e.title,
        SUM(a.event_type='event_view') AS views,
        SUM(a.event_type='favorite' AND a.value='loved') AS favourites,
        SUM(a.event_type='share') AS shares
      FROM activity_events a LEFT JOIN events e ON e.id=a.event_id
      WHERE a.event_id IS NOT NULL AND a.created_at >= ?
      GROUP BY a.event_id ORDER BY views DESC,favourites DESC LIMIT 10
    `).all(windowStart);
    const consentRows = db.prepare(`
      SELECT choice,SUM(choice_count) AS count FROM consent_choice_daily
      WHERE choice_date >= ? GROUP BY choice
    `).all(windowStart.slice(0, 10));
    const accepted = consentRows.find((row) => row.choice === 'accepted')?.count || 0;
    const rejected = consentRows.find((row) => row.choice === 'rejected')?.count || 0;
    res.json({
      days,
      totals: {
        visitors: totals.visitors,
        sessions: totals.sessions,
        pageViews: totals.pageViews || 0,
        signedInVisitors: totals.signedInVisitors
      },
      daily,
      topPages,
      navigation,
      funnel,
      searches: rankedValues('search'),
      filters: rankedValues('filter'),
      topEvents,
      consent: { accepted, rejected, acceptanceRate: accepted + rejected ? accepted / (accepted + rejected) : null }
    });
  });

  app.get('/api/events/mine', requireAccount, (req, res) => {
    const events = db.prepare(`
      SELECT e.*,
        (SELECT COALESCE(SUM(o.quantity*o.admits),0) FROM orders o
          WHERE o.event_id=e.id AND o.order_type='ticket' AND o.status IN ('paid','confirmed')) AS tickets_sold,
        (SELECT COUNT(*) FROM tickets t
          WHERE t.event_id=e.id AND t.checked_in_at IS NOT NULL) AS checked_in,
        (SELECT COALESCE(SUM(o.amount_kes),0) FROM orders o
          WHERE o.event_id=e.id AND o.order_type='ticket' AND o.status IN ('paid','confirmed')) AS gross_kes,
        (SELECT COUNT(*) FROM orders o
          WHERE o.event_id=e.id AND o.order_type='ticket' AND o.status IN ('pending','paid','confirmed','review')) AS active_orders,
        (SELECT COUNT(*) FROM ad_bookings b
          WHERE b.event_id=e.id AND b.status IN ('pending_payment','active')) AS active_promotions
      FROM events e
      WHERE e.organizer_account_id=?
      ORDER BY e.created_at DESC LIMIT 200
    `).all(req.account.id);
    res.json({
      events: events.map((event) => ({
        ...publicEvent(event),
        reviewNote: event.review_note,
        ticketsSold: event.tickets_sold,
        checkedIn: event.checked_in,
        grossKes: event.gross_kes,
        archived: Boolean(event.deleted_at),
        regularPrice: event.regular_price,
        earlyBirdPrice: event.early_bird_price,
        earlyBirdEnds: event.early_bird_ends,
        vipPrice: event.vip_price,
        organizerName: event.organizer_name,
        organizerEmail: event.organizer_email,
        organizerPhone: event.organizer_phone,
        hasActiveOrders: event.active_orders > 0,
        hasActivePromotion: event.active_promotions > 0
      }))
    });
  });

  function getAdBookingAnalytics(bookingId) {
    const metrics = db.prepare(`
      SELECT COUNT(DISTINCT c.id) AS clicks,
        COUNT(DISTINCT CASE WHEN c.viewed_at IS NOT NULL THEN c.id END) AS views,
        COUNT(DISTINCT CASE WHEN o.amount_kes > 0 THEN o.id END) AS checkouts,
        COUNT(DISTINCT CASE WHEN o.amount_kes > 0 THEN c.id END) AS checkoutClicks,
        COUNT(DISTINCT CASE WHEN o.status='paid' AND o.amount_kes > 0 THEN o.id END) AS paidOrders,
        COUNT(DISTINCT CASE WHEN o.status='paid' AND o.amount_kes > 0 THEN c.id END) AS convertedClicks,
        COALESCE(SUM(CASE WHEN o.status='paid' AND o.amount_kes > 0
          THEN o.quantity*COALESCE(o.admits,1) ELSE 0 END),0) AS ticketsSold,
        COALESCE(SUM(CASE WHEN o.status='paid' AND o.amount_kes > 0
          THEN o.amount_kes ELSE 0 END),0) AS grossKes
      FROM ad_booking_clicks c
      LEFT JOIN orders o ON o.valor_ad_click_id=c.id AND o.order_type='ticket'
      WHERE c.ad_booking_id=?
    `).get(bookingId);
    return {
      clicks: metrics.clicks,
      views: metrics.views,
      checkouts: metrics.checkouts,
      paidOrders: metrics.paidOrders,
      ticketsSold: metrics.ticketsSold,
      grossKes: metrics.grossKes,
      clickToViewRate: metrics.clicks ? metrics.views / metrics.clicks : 0,
      checkoutRate: metrics.clicks ? metrics.checkoutClicks / metrics.clicks : 0,
      purchaseRate: metrics.clicks ? metrics.convertedClicks / metrics.clicks : 0
    };
  }

  app.get('/api/events/mine/:id/ad-analytics', requireAccount, (req, res) => {
    const event = db.prepare(`
      SELECT id,title FROM events WHERE id=? AND organizer_account_id=? AND deleted_at IS NULL
    `).get(req.params.id, req.account.id);
    if (!event) return res.status(404).json({ error: 'Event not found in your organizer account.' });

    const adBookings = db.prepare(`
      SELECT b.id,b.status,b.starts_at AS startsAt,b.ends_at AS endsAt,b.created_at AS createdAt,
        b.days,b.placement,b.total_price_kes AS priceKes,p.name AS packageName
      FROM ad_bookings b JOIN ad_packages p ON p.id=b.package_id
      WHERE b.event_id=?
      ORDER BY b.created_at ASC
    `).all(event.id);

    const today = new Date();
    const todayStr = today.toISOString().slice(0, 10);
    const fallbackStart = new Date(today.getTime() - 29 * 86400000).toISOString().slice(0, 10);
    const earliestBookingStart = adBookings
      .map((booking) => booking.startsAt || booking.createdAt)
      .filter(Boolean)
      .sort()[0];
    const startDate = earliestBookingStart && earliestBookingStart.slice(0, 10) < fallbackStart
      ? earliestBookingStart.slice(0, 10)
      : fallbackStart;

    const viewRows = db.prepare(`
      SELECT view_date AS date,view_count AS views FROM event_view_daily
      WHERE event_id=? AND view_date BETWEEN ? AND ?
    `).all(event.id, startDate, todayStr);
    const viewsByDate = new Map(viewRows.map((row) => [row.date, row.views]));

    const ticketRows = db.prepare(`
      SELECT substr(COALESCE(paid_at,created_at),1,10) AS date,
        COALESCE(SUM(quantity*admits),0) AS ticketsSold, COALESCE(SUM(amount_kes),0) AS grossKes
      FROM orders
      WHERE event_id=? AND order_type='ticket' AND status IN ('paid','confirmed')
        AND substr(COALESCE(paid_at,created_at),1,10) BETWEEN ? AND ?
      GROUP BY date
    `).all(event.id, startDate, todayStr);
    const ticketsByDate = new Map(ticketRows.map((row) => [row.date, row]));

    const daily = [];
    for (let cursor = new Date(`${startDate}T00:00:00Z`); cursor <= today; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      const date = cursor.toISOString().slice(0, 10);
      const ticketRow = ticketsByDate.get(date);
      daily.push({
        date,
        views: viewsByDate.get(date) || 0,
        ticketsSold: ticketRow ? ticketRow.ticketsSold : 0,
        grossKes: ticketRow ? ticketRow.grossKes : 0
      });
    }

    const totals = daily.reduce((acc, day) => ({
      views: acc.views + day.views,
      ticketsSold: acc.ticketsSold + day.ticketsSold,
      grossKes: acc.grossKes + day.grossKes
    }), { views: 0, ticketsSold: 0, grossKes: 0 });

    res.json({
      event: { id: event.id, title: event.title },
      adBookings: adBookings.map((booking) => ({
        id: booking.id,
        status: booking.status,
        startsAt: booking.startsAt,
        endsAt: booking.endsAt,
        packageName: booking.packageName,
        placement: booking.placement,
        days: booking.days,
        priceKes: booking.priceKes,
        ...getAdBookingAnalytics(booking.id)
      })),
      rangeStart: startDate,
      rangeEnd: todayStr,
      daily,
      totals
    });
  });

  app.get('/api/promotions/bookings/sponsored', requireAccount, (req, res) => {
    const bookings = db.prepare(`
      SELECT b.id,b.status,b.starts_at AS startsAt,b.ends_at AS endsAt,
        b.created_at AS createdAt,b.days,b.placement,b.total_price_kes AS priceKes,
        p.name AS packageName,e.id AS eventId,e.title AS eventTitle
      FROM ad_bookings b
      JOIN ad_packages p ON p.id=b.package_id
      JOIN events e ON e.id=b.event_id
      JOIN sponsorship_campaign_events ce ON ce.event_id=e.id AND ce.active=1
      JOIN sponsorship_purchases sp ON sp.id=ce.sponsorship_purchase_id
        AND sp.account_id=? AND sp.status='active'
        AND julianday(sp.starts_at)<=julianday('now')
        AND julianday(sp.ends_at)>julianday('now')
      WHERE b.status IN ('active','expired')
        AND EXISTS (
          SELECT 1 FROM orders paid_ad
          WHERE paid_ad.ad_booking_id=b.id AND paid_ad.order_type='ad' AND paid_ad.status='paid'
        )
      GROUP BY b.id
      ORDER BY b.created_at DESC
    `).all(req.account.id);
    res.json({
      adBookings: bookings.map((booking) => ({
        ...booking,
        ...getAdBookingAnalytics(booking.id)
      }))
    });
  });

  app.get('/api/events/mine/:id/sponsorship-deliveries', requireAccount, (req, res) => {
    const event = db.prepare(`
      SELECT id,starts_at AS startsAt,ends_at AS endsAt
      FROM events WHERE id=? AND organizer_account_id=? AND deleted_at IS NULL
    `).get(req.params.id, req.account.id);
    if (!event) return res.status(404).json({ error: 'Event not found in your organizer account.' });
    const deliveries = db.prepare(`
      SELECT p.id AS campaignId,p.brand_name AS brandName,p.tier,
        d.id AS deliveryId,d.attendance_count AS attendanceCount,
        d.check_in_count AS checkInCount,d.samples_redeemed AS samplesRedeemed,
        d.other_deliverables AS otherDeliverables,d.status,d.submitted_at AS submittedAt,
        d.verified_at AS verifiedAt,d.verification_note AS verificationNote,
        a.username AS verifiedBy
      FROM sponsorship_campaign_events ce
      JOIN sponsorship_purchases p ON p.id=ce.sponsorship_purchase_id
      JOIN events e ON e.id=ce.event_id
      LEFT JOIN sponsorship_event_deliveries d
        ON d.sponsorship_purchase_id=p.id AND d.event_id=ce.event_id
      LEFT JOIN admins a ON a.id=d.verified_by_admin_id
      WHERE ce.event_id=? AND p.status IN ('active','cancelled')
        AND julianday(e.starts_at) <= julianday('now')
      ORDER BY p.created_at DESC
    `).all(event.id);
    res.json({
      event: { id: event.id, startsAt: event.startsAt, endsAt: event.endsAt },
      deliveries
    });
  });

  app.post('/api/events/mine/:id/sponsorship-deliveries', requireAccount, sponsorshipDeliveryLimiter, (req, res) => {
    const event = db.prepare(`
      SELECT id,starts_at AS startsAt,ends_at AS endsAt
      FROM events WHERE id=? AND organizer_account_id=? AND deleted_at IS NULL
    `).get(req.params.id, req.account.id);
    if (!event) return res.status(404).json({ error: 'Event not found in your organizer account.' });
    if (Date.parse(event.endsAt) > Date.now() ||
        Date.parse(event.endsAt) < Date.now() - 90 * 86400000) {
      return res.status(409).json({ error: 'Sponsor delivery reports can be submitted after the event and within 90 days.' });
    }
    const { campaignId, attendanceCount, checkInCount, samplesRedeemed, otherDeliverables = '' } = req.body || {};
    if (typeof campaignId !== 'string' || !campaignId) return res.status(400).json({ error: 'Choose a sponsorship campaign.' });
    for (const [label, value] of [
      ['Attendance', attendanceCount],
      ['Check-ins', checkInCount],
      ['Samples redeemed', samplesRedeemed]
    ]) {
      if (!Number.isSafeInteger(value) || value < 0 || value > 10000000) {
        return res.status(400).json({ error: `${label} must be a whole number from 0 to 10,000,000.` });
      }
    }
    if (typeof otherDeliverables !== 'string' || otherDeliverables.length > 2000) {
      return res.status(400).json({ error: 'Other deliverables must be 2,000 characters or fewer.' });
    }
    const campaignEvent = db.prepare(`
      SELECT ce.sponsorship_purchase_id AS campaignId
      FROM sponsorship_campaign_events ce
      JOIN sponsorship_purchases p ON p.id=ce.sponsorship_purchase_id
      WHERE ce.sponsorship_purchase_id=? AND ce.event_id=?
        AND p.status IN ('active','cancelled')
        AND julianday(?) BETWEEN julianday(p.starts_at) AND julianday(p.ends_at)
    `).get(campaignId, event.id, event.startsAt);
    if (!campaignEvent) return res.status(404).json({ error: 'This event is not linked to that sponsorship campaign.' });

    const existing = db.prepare(`
      SELECT id,status,submitted_by_account_id AS submittedBy
      FROM sponsorship_event_deliveries
      WHERE sponsorship_purchase_id=? AND event_id=?
    `).get(campaignEvent.campaignId, event.id);
    if (existing?.status === 'verified') {
      return res.status(409).json({ error: 'This delivery report has already been verified and cannot be changed.' });
    }
    const deliveryId = existing ? existing.id : crypto.randomUUID();
    if (existing) {
      db.prepare(`
        UPDATE sponsorship_event_deliveries
        SET submitted_by_account_id=?,attendance_count=?,check_in_count=?,samples_redeemed=?,
          other_deliverables=?,status='pending',submitted_at=datetime('now'),
          verified_by_admin_id=NULL,verified_at=NULL,verification_note=''
        WHERE id=?
      `).run(
        req.account.id, attendanceCount, checkInCount, samplesRedeemed,
        otherDeliverables.trim(), deliveryId
      );
    } else {
      db.prepare(`
        INSERT INTO sponsorship_event_deliveries
          (id,sponsorship_purchase_id,event_id,submitted_by_account_id,
           attendance_count,check_in_count,samples_redeemed,other_deliverables)
        VALUES (?,?,?,?,?,?,?,?)
      `).run(
        deliveryId, campaignEvent.campaignId, event.id, req.account.id,
        attendanceCount, checkInCount, samplesRedeemed, otherDeliverables.trim()
      );
    }
    res.status(existing ? 200 : 201).json({ deliveryId, status: 'pending' });
  });

  function eventHasActiveOrders(eventId) {
    return Boolean(db.prepare(`
      SELECT 1 FROM orders
      WHERE event_id=? AND order_type='ticket' AND status IN ('pending','paid','confirmed','review')
      LIMIT 1
    `).get(eventId));
  }

  function eventHasActiveAdvertising(eventId) {
    return Boolean(db.prepare(`
      SELECT 1 FROM ad_bookings WHERE event_id=? AND status IN ('pending_payment','active') LIMIT 1
    `).get(eventId));
  }

  app.patch('/api/events/mine/:id', requireAccount, (req, res, next) => {
    imageUpload(req, res, (error) => {
      if (error) return next(error);
      const existing = db.prepare(`
        SELECT * FROM events WHERE id=? AND organizer_account_id=? AND deleted_at IS NULL
      `).get(req.params.id, req.account.id);
      if (!existing) return res.status(404).json({ error: 'Event not found in your organizer account.' });
      if (eventHasActiveOrders(existing.id)) {
        return res.status(409).json({ error: 'This event has ticket orders in progress or tickets sold. Contact Valor Africa support before changing event details.' });
      }
      if (eventHasActiveAdvertising(existing.id)) {
        return res.status(409).json({ error: 'This event has an active or pending promotion. Contact Valor Africa support before changing event details.' });
      }
      if (req.file && !validImage(req.file.buffer)) return res.status(400).json({ error: 'The uploaded file is not a supported image.' });
      if (!req.file && !existing.poster_url) {
        return res.status(400).json({ error: 'An event poster is required to publish this event.' });
      }
      const input = {
        title: req.body.title,
        description: req.body.description,
        category: req.body.category,
        format: req.body.format,
        timezone: req.body.timezone,
        startsAt: req.body.startsAt,
        endsAt: req.body.endsAt,
        venueName: req.body.venueName || '',
        meetingUrl: req.body.meetingUrl || '',
        city: req.body.city,
        capacity: req.body.capacity || '',
        regularPrice: req.body.regularPrice,
        earlyBirdPrice: req.body.earlyBirdPrice || '',
        earlyBirdEnds: req.body.earlyBirdEnds || '',
        vipPrice: req.body.vipPrice || '',
        slug: req.body.slug || '',
        tags: req.body.tags || '',
        performers: req.body.performers || '',
        ticketTypes: req.body.ticketTypes || '',
        organizerName: req.body.organizerName,
        organizerEmail: req.body.organizerEmail,
        organizerPhone: req.body.organizerPhone
      };
      const invalid = validateEvent(input);
      if (invalid) return res.status(400).json({ error: invalid });
      const slug = input.slug.trim() || slugify(input.title);
      const posterUrl = req.file
        ? `/uploads/events/${req.params.id}-${crypto.randomUUID()}.${validImage(req.file.buffer)}`
        : existing.poster_url;
      if (req.file) {
        try {
          fs.writeFileSync(path.join(uploadDirectory, path.basename(posterUrl)), req.file.buffer);
        } catch (writeError) {
          return next(writeError);
        }
      }
      try {
        db.prepare(`
          UPDATE events SET
            slug=@slug,title=@title,description=@description,category=@category,format=@format,
            timezone=@timezone,starts_at=@startsAt,ends_at=@endsAt,venue_name=@venueName,
            meeting_url=@meetingUrl,city=@city,capacity=@capacity,regular_price=@regularPrice,
            early_bird_price=@earlyBirdPrice,early_bird_ends=@earlyBirdEnds,vip_price=@vipPrice,
            tags_json=@tags,performers_json=@performers,ticket_types_json=@ticketTypes,poster_url=@posterUrl,organizer_name=@organizerName,
            organizer_email=@organizerEmail,organizer_phone=@organizerPhone,updated_at=datetime('now')
          WHERE id=@id AND organizer_account_id=@organizerAccountId AND deleted_at IS NULL
        `).run({
          ...input,
          id: existing.id,
          organizerAccountId: req.account.id,
          slug,
          startsAt: new Date(input.startsAt).toISOString(),
          endsAt: new Date(input.endsAt).toISOString(),
          capacity: input.capacity ? Number(input.capacity) : null,
          regularPrice: Number(input.regularPrice),
          earlyBirdPrice: input.earlyBirdPrice ? Number(input.earlyBirdPrice) : null,
          earlyBirdEnds: input.earlyBirdPrice ? new Date(input.earlyBirdEnds).toISOString() : null,
          vipPrice: input.vipPrice ? Number(input.vipPrice) : null,
          tags: JSON.stringify(input.tags.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 12)),
          performers: JSON.stringify(parsePerformers(input.performers)),
          ticketTypes: JSON.stringify(parseTicketTypes(input.ticketTypes).types),
          posterUrl
        });
      } catch (updateError) {
        if (req.file) {
          try {
            fs.unlinkSync(path.join(uploadDirectory, path.basename(posterUrl)));
          } catch (cleanupError) {
            console.error('Could not remove an unlinked event poster:', cleanupError.message);
          }
        }
        if (updateError.errcode === 2067 || updateError.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/.test(updateError.message)) {
          return res.status(409).json({ error: 'That event URL is already in use. Choose a different slug.' });
        }
        throw updateError;
      }
      if (req.file && existing.poster_url.startsWith('/uploads/events/')) {
        try {
          fs.unlinkSync(path.join(uploadDirectory, path.basename(existing.poster_url)));
        } catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT') console.error('Could not remove the replaced event poster:', cleanupError.message);
        }
      }
      if (existing.status === 'approved') seoRebuild.request();
      res.json({ id: existing.id, slug, status: existing.status, message: 'Your event changes have been saved.' });
    });
  });

  app.delete('/api/events/mine/:id', requireAccount, (req, res) => {
    const existing = db.prepare(`
      SELECT id FROM events WHERE id=? AND organizer_account_id=? AND deleted_at IS NULL
    `).get(req.params.id, req.account.id);
    if (!existing) return res.status(404).json({ error: 'Event not found in your organizer account.' });
    if (eventHasActiveOrders(existing.id)) {
      return res.status(409).json({ error: 'This event has ticket orders in progress or tickets sold. Contact Valor Africa support before removing it.' });
    }
    if (eventHasActiveAdvertising(existing.id)) {
      return res.status(409).json({ error: 'This event has an active or pending promotion. Contact Valor Africa support before removing it.' });
    }
    db.prepare('UPDATE events SET deleted_at=datetime(\'now\'),updated_at=datetime(\'now\') WHERE id=? AND organizer_account_id=?')
      .run(existing.id, req.account.id);
    seoRebuild.request();
    res.json({ id: existing.id, archived: true, message: 'The event has been removed from public listings. Its records have been retained.' });
  });

  app.post('/api/events/submissions', requireAccount, submissionLimiter, (req, res, next) => {
    imageUpload(req, res, (error) => {
      if (error) return next(error);
      if (req.body.website) return res.status(400).json({ error: 'Invalid event submission.' });
      const input = {
        title: req.body.title,
        description: req.body.description,
        category: req.body.category,
        format: req.body.format,
        timezone: req.body.timezone,
        startsAt: req.body.startsAt,
        endsAt: req.body.endsAt,
        venueName: req.body.venueName || '',
        meetingUrl: req.body.meetingUrl || '',
        city: req.body.city,
        capacity: req.body.capacity || '',
        regularPrice: req.body.regularPrice,
        earlyBirdPrice: req.body.earlyBirdPrice || '',
        earlyBirdEnds: req.body.earlyBirdEnds || '',
        vipPrice: req.body.vipPrice || '',
        slug: req.body.slug || '',
        tags: req.body.tags || '',
        performers: req.body.performers || '',
        ticketTypes: req.body.ticketTypes || '',
        organizerName: req.body.organizerName,
        organizerEmail: req.body.organizerEmail,
        organizerPhone: req.body.organizerPhone
      };
      const invalid = validateEvent(input);
      if (invalid) return res.status(400).json({ error: invalid });
      if (req.file && !validImage(req.file.buffer)) return res.status(400).json({ error: 'The uploaded file is not a supported image.' });
      if (!req.file) return res.status(400).json({ error: 'An event poster is required to publish this event.' });

      const id = crypto.randomUUID();
      const slug = input.slug ? input.slug.trim() : slugify(input.title);
      let posterUrl = '';
      if (req.file) {
        const extension = validImage(req.file.buffer);
        const filename = `${id}.${extension}`;
        try {
          fs.writeFileSync(path.join(uploadDirectory, filename), req.file.buffer, { flag: 'wx' });
        } catch (error) {
          return next(error);
        }
        posterUrl = `/uploads/events/${filename}`;
      }
      try {
        db.prepare(`
          INSERT INTO events (
            id, slug, title, description, category, format, timezone, starts_at, ends_at,
            venue_name, meeting_url, city, capacity, regular_price, early_bird_price,
            early_bird_ends, vip_price, tags_json, performers_json, ticket_types_json, poster_url, organizer_name, organizer_email,
            organizer_phone, organizer_account_id, status
          ) VALUES (
            @id, @slug, @title, @description, @category, @format, @timezone, @startsAt, @endsAt,
            @venueName, @meetingUrl, @city, @capacity, @regularPrice, @earlyBirdPrice,
            @earlyBirdEnds, @vipPrice, @tags, @performers, @ticketTypes, @posterUrl, @organizerName, @organizerEmail,
            @organizerPhone, @organizerAccountId, 'approved'
          )
        `).run({
          ...input,
          id,
          slug,
          startsAt: new Date(input.startsAt).toISOString(),
          endsAt: new Date(input.endsAt).toISOString(),
          earlyBirdEnds: input.earlyBirdEnds ? new Date(input.earlyBirdEnds).toISOString() : null,
          capacity: input.capacity ? Number(input.capacity) : null,
          regularPrice: Number(input.regularPrice),
          earlyBirdPrice: input.earlyBirdPrice ? Number(input.earlyBirdPrice) : null,
          vipPrice: input.vipPrice ? Number(input.vipPrice) : null,
          tags: JSON.stringify(input.tags.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 12)),
          performers: JSON.stringify(parsePerformers(input.performers)),
          ticketTypes: JSON.stringify(parseTicketTypes(input.ticketTypes).types),
          posterUrl,
          organizerAccountId: req.account.id
        });
      } catch (error) {
        if (posterUrl) {
          try {
            fs.unlinkSync(path.join(uploadDirectory, path.basename(posterUrl)));
          } catch (cleanupError) {
            console.error('Could not remove an unlinked event poster:', cleanupError.message);
          }
        }
        if (error.errcode === 2067 || error.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/.test(error.message)) {
          return res.status(409).json({ error: 'That event URL is already in use. Choose a different slug.' });
        }
        throw error;
      }
      seoRebuild.request();
      res.status(201).json({
        id,
        slug,
        status: 'approved',
        message: 'Your event is now live on Valor Africa.'
      });
    });
  });

  app.get('/api/events/admin/submissions', requireAdmin, (req, res) => {
    const status = ['pending','approved','rejected'].includes(req.query.status) ? req.query.status : null;
    const rows = status
      ? db.prepare('SELECT * FROM events WHERE status = ? ORDER BY created_at DESC LIMIT 200').all(status)
      : db.prepare('SELECT * FROM events ORDER BY created_at DESC LIMIT 200').all();
    res.json({
      events: rows.map((row) => ({
        ...publicEvent(row),
        organizer: { name: row.organizer_name, email: row.organizer_email, phone: row.organizer_phone },
        reviewNote: row.review_note,
        premiumUntil: activePremiumUntil(row.id)
      }))
    });
  });

  // When the event's Premium placement (paid or granted by an admin) runs until, or '' if none.
  function activePremiumUntil(eventId) {
    const row = db.prepare(`
      SELECT MAX(ends_at) AS endsAt FROM ad_bookings
      WHERE event_id=? AND placement='premium' AND status='active'
        AND julianday(starts_at) <= julianday('now') AND julianday(ends_at) > julianday('now')
    `).get(eventId);
    return (row && row.endsAt) || '';
  }

  // Admin grants an event free Premium placement: the PREMIUM badge, first place in the homepage
  // featured carousel and the sponsored rail, exactly as the paid Premium Placement package does.
  // It runs for the given number of days, never past the end of the event.
  app.post('/api/events/admin/:id/premium', requireAdmin, (req, res) => {
    const days = Number(req.body && req.body.days);
    if (!Number.isSafeInteger(days) || days < 1 || days > 90) return res.status(400).json({ error: 'Choose between 1 and 90 days.' });
    const event = db.prepare(`
      SELECT id,ends_at FROM events
      WHERE id=? AND status='approved' AND deleted_at IS NULL AND julianday(ends_at) > julianday('now')
    `).get(req.params.id);
    if (!event) return res.status(404).json({ error: 'Only published events that have not ended can be made premium.' });
    const packageRow = db.prepare("SELECT id FROM ad_packages WHERE placement='premium' ORDER BY active DESC, created_at ASC LIMIT 1").get();
    if (!packageRow) return res.status(409).json({ error: 'Create a Premium advertising package first.' });
    const startsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    const endsAt = new Date(Math.min(startsAt.getTime() + days * 86400000, Date.parse(event.ends_at)));
    db.prepare(`
      INSERT INTO ad_bookings (id,event_id,package_id,status,starts_at,ends_at,days,placement,total_price_kes)
      VALUES (?,?,?,'active',?,?,?,'premium',0)
    `).run(crypto.randomUUID(), event.id, packageRow.id, startsAt.toISOString(), endsAt.toISOString(), days);
    res.status(201).json({ id: event.id, premiumUntil: activePremiumUntil(event.id) });
  });

  // Ends admin-granted Premium placement now. Paid promotions are left untouched.
  app.delete('/api/events/admin/:id/premium', requireAdmin, (req, res) => {
    const result = db.prepare(`
      UPDATE ad_bookings SET status='cancelled', ends_at=?
      WHERE event_id=? AND placement='premium' AND status='active' AND total_price_kes=0
        AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.ad_booking_id=ad_bookings.id)
    `).run(new Date().toISOString(), req.params.id);
    if (!result.changes) return res.status(404).json({ error: 'This event has no admin-granted Premium placement to remove.' });
    res.json({ id: req.params.id, premiumUntil: activePremiumUntil(req.params.id) });
  });

  app.get('/api/orders/admin', requireAdmin, (req, res) => {
    const eventOrders = db.prepare(`
      SELECT o.id,o.order_type AS orderType,o.status,o.buyer_name AS buyerName,o.phone,
        o.ticket_type AS ticketType,o.quantity,o.amount_kes AS amountKes,
        o.mpesa_receipt AS receipt,o.result_description AS resultDescription,
        o.created_at AS createdAt,o.paid_at AS paidAt,e.title AS eventTitle,
        p.name AS adPackage
      FROM orders o
      LEFT JOIN events e ON e.id=o.event_id
      LEFT JOIN ad_bookings b ON b.id=o.ad_booking_id
      LEFT JOIN ad_packages p ON p.id=b.package_id
      ORDER BY o.created_at DESC LIMIT 200
    `).all();
    const merchandiseOrders = db.prepare(`
      SELECT id,'merchandise' AS orderType,status,customer_name AS buyerName,phone,
        '' AS ticketType,
        (SELECT COALESCE(SUM(quantity),0) FROM merchandise_order_items WHERE order_id=merchandise_orders.id) AS quantity,
        amount_kes AS amountKes,'' AS receipt,'Paid with Valor Wallet.' AS resultDescription,
        created_at AS createdAt,'Merchandise order' AS eventTitle,'' AS adPackage,
        delivery_address AS deliveryAddress
      FROM merchandise_orders ORDER BY created_at DESC LIMIT 200
    `).all().map((order) => ({
      ...order,
      items: db.prepare(`
        SELECT product_name AS name,quantity,unit_price_kes AS unitPriceKes
        FROM merchandise_order_items WHERE order_id=?
      `).all(order.id)
    }));
    const shopOrders = db.prepare(`
      SELECT id,'merchandise' AS orderType,status,customer_name AS buyerName,phone,'' AS ticketType,
        (SELECT COALESCE(SUM(quantity),0) FROM shop_order_items WHERE order_id=shop_orders.id) AS quantity,
        amount_kes AS amountKes,COALESCE(mpesa_receipt,'') AS receipt,
        CASE payment_method WHEN 'wallet' THEN 'Shop order paid with Valor Wallet. Free delivery.'
          ELSE 'Shop order by M-Pesa. Free delivery.' END AS resultDescription,
        created_at AS createdAt,'Shop order' AS eventTitle,'' AS adPackage,delivery_address AS deliveryAddress
      FROM shop_orders ORDER BY created_at DESC LIMIT 200
    `).all().map((order) => ({
      ...order,
      items: shopOrderItems(order.id).map((item) => ({ ...item, name: item.size ? `${item.name} (size ${item.size})` : item.name }))
    }));
    const orders = [...eventOrders, ...merchandiseOrders, ...shopOrders]
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, 200);
    res.json({ orders });
  });

  app.get('/api/gift-merchants/admin', requireAdmin, (req, res) => {
    const merchants = db.prepare(`
      SELECT m.id,m.business_name AS businessName,m.website_url AS websiteUrl,
        m.contact_name AS contactName,m.contact_phone AS contactPhone,
        m.application_details AS applicationDetails,m.status,m.admin_note AS adminNote,
        m.created_at AS createdAt,a.email,
        COALESCE((SELECT SUM(o.amount_kes) FROM merchant_voucher_orders o
          WHERE o.merchant_id=m.id AND o.status='paid'),0) AS salesKes,
        COALESCE((SELECT SUM(p.amount_kes) FROM merchant_payouts p WHERE p.merchant_id=m.id),0) AS paidOutKes
      FROM gift_merchants m JOIN accounts a ON a.id=m.account_id
      ORDER BY CASE m.status WHEN 'pending' THEN 0 ELSE 1 END,m.created_at DESC LIMIT 200
    `).all().map((merchant) => ({
      ...merchant,
      dueKes: merchant.salesKes - merchant.paidOutKes,
      voucherCount: db.prepare('SELECT COUNT(*) AS count FROM merchant_vouchers WHERE merchant_id=?').get(merchant.id).count
    }));
    return res.json({ merchants });
  });

  app.patch('/api/gift-merchants/admin/:id', requireAdmin, (req, res) => {
    const { status, adminNote = '' } = req.body || {};
    if (!['approved','rejected','suspended'].includes(status)) {
      return res.status(400).json({ error: 'Choose approved, rejected, or suspended merchant status.' });
    }
    if (typeof adminNote !== 'string' || adminNote.length > 1000) {
      return res.status(400).json({ error: 'Admin note must be 1,000 characters or fewer.' });
    }
    const merchant = db.prepare('SELECT id FROM gift_merchants WHERE id=?').get(req.params.id);
    if (!merchant) return res.status(404).json({ error: 'Gift merchant not found.' });
    db.prepare(`
      UPDATE gift_merchants SET status=?,admin_note=?,reviewed_at=datetime('now') WHERE id=?
    `).run(status, adminNote.trim(), merchant.id);
    return res.json({ merchantId: merchant.id, status });
  });

  app.get('/api/gift-vouchers/admin', requireAdmin, (req, res) => {
    const vouchers = db.prepare(`
      SELECT v.id,v.title,v.description,v.face_value_kes AS faceValueKes,
        v.sale_price_kes AS salePriceKes,v.active,v.created_at AS createdAt,
        m.id AS merchantId,m.business_name AS merchantName,m.status AS merchantStatus,
        (SELECT COUNT(*) FROM merchant_voucher_codes c WHERE c.voucher_id=v.id AND c.status='available') AS stock,
        (SELECT COUNT(*) FROM merchant_voucher_orders o WHERE o.voucher_id=v.id AND o.status='paid') AS sold
      FROM merchant_vouchers v JOIN gift_merchants m ON m.id=v.merchant_id
      ORDER BY v.created_at DESC LIMIT 500
    `).all();
    return res.json({ vouchers });
  });

  app.patch('/api/gift-vouchers/admin/:id', requireAdmin, (req, res) => {
    if (typeof (req.body && req.body.active) !== 'boolean') {
      return res.status(400).json({ error: 'Choose whether the voucher listing should be active.' });
    }
    const voucher = db.prepare('SELECT id FROM merchant_vouchers WHERE id=?').get(req.params.id);
    if (!voucher) return res.status(404).json({ error: 'Merchant voucher not found.' });
    db.prepare("UPDATE merchant_vouchers SET active=?,updated_at=datetime('now') WHERE id=?")
      .run(req.body.active ? 1 : 0, voucher.id);
    return res.json({ voucherId: voucher.id, active: req.body.active });
  });

  app.get('/api/gift-payouts/admin', requireAdmin, (req, res) => {
    const merchants = db.prepare(`
      SELECT m.id AS merchantId,m.business_name AS businessName,m.status,
        COALESCE((SELECT SUM(o.amount_kes) FROM merchant_voucher_orders o
          WHERE o.merchant_id=m.id AND o.status='paid'),0) AS salesKes,
        COALESCE((SELECT SUM(p.amount_kes) FROM merchant_payouts p WHERE p.merchant_id=m.id),0) AS paidOutKes
      FROM gift_merchants m ORDER BY m.business_name COLLATE NOCASE
    `).all().map((merchant) => ({
      ...merchant,
      dueKes: merchant.salesKes - merchant.paidOutKes,
      payouts: db.prepare(`
        SELECT amount_kes AS amountKes,reference,note,created_at AS createdAt
        FROM merchant_payouts WHERE merchant_id=? ORDER BY created_at DESC LIMIT 20
      `).all(merchant.merchantId)
    }));
    return res.json({ merchants });
  });

  app.post('/api/gift-payouts/admin/:merchantId', requireAdmin, (req, res) => {
    const { amountKes, reference, note = '' } = req.body || {};
    if (!Number.isSafeInteger(amountKes) || amountKes < 1 ||
        typeof reference !== 'string' || !reference.trim() || reference.trim().length > 120 ||
        typeof note !== 'string' || note.length > 500) {
      return res.status(400).json({ error: 'Enter a positive whole-KES payout, payment reference (120 characters maximum), and note (500 characters maximum).' });
    }
    try {
      const merchant = db.prepare('SELECT id FROM gift_merchants WHERE id=? AND status=\'approved\'').get(req.params.merchantId);
      if (!merchant) return res.status(404).json({ error: 'Approved gift merchant not found.' });
      db.transaction(() => {
        const totals = db.prepare(`
          SELECT COALESCE((SELECT SUM(amount_kes) FROM merchant_voucher_orders
            WHERE merchant_id=? AND status='paid'),0) -
            COALESCE((SELECT SUM(amount_kes) FROM merchant_payouts WHERE merchant_id=?),0) AS dueKes
        `).get(merchant.id, merchant.id);
        if (amountKes > totals.dueKes) {
          throw Object.assign(new Error(`Payout cannot exceed the KES ${totals.dueKes.toLocaleString('en-KE')} amount due.`), { statusCode: 409 });
        }
        const payoutId = crypto.randomUUID();
        db.prepare(`
          INSERT INTO merchant_payouts (id,merchant_id,amount_kes,reference,note,admin_id)
          VALUES (?,?,?,?,?,?)
        `).run(payoutId, merchant.id, amountKes, reference.trim(), note.trim(), req.admin.sub);
        let remainingKes = amountKes;
        const orders = db.prepare(`
          SELECT id,amount_kes AS amountKes FROM merchant_voucher_orders
          WHERE merchant_id=? AND status='paid' ORDER BY paid_at,id
        `).all(merchant.id);
        for (const order of orders) {
          if (!remainingKes) break;
          const previouslyPaidKes = db.prepare(`
            SELECT COALESCE(-SUM(amount_kes),0) AS amountKes
            FROM merchant_voucher_ledger WHERE order_id=? AND transaction_type='payout'
          `).get(order.id).amountKes;
          const allocationKes = Math.min(remainingKes, order.amountKes - previouslyPaidKes);
          if (allocationKes <= 0) continue;
          db.prepare(`
            INSERT INTO merchant_voucher_ledger
              (id,merchant_id,order_id,transaction_type,amount_kes,reference_id,description)
            VALUES (?,?,?,'payout',?,?,?)
          `).run(
            `${payoutId}-${order.id}`, merchant.id, order.id, -allocationKes, payoutId,
            `Manual merchant payout recorded (${reference.trim()}).`
          );
          remainingKes -= allocationKes;
        }
      })();
      return res.status(201).json({ message: 'Manual merchant payout recorded.' });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      if (String(error.message).includes('UNIQUE constraint failed')) {
        return res.status(409).json({ error: 'That payout reference has already been recorded for this merchant.' });
      }
      throw error;
    }
  });

  app.get('/api/gift-refunds/admin', requireAdmin, (req, res) => {
    const requests = db.prepare(`
      SELECT r.id,r.instrument_type AS instrumentType,r.instrument_id AS instrumentId,
        r.reason,r.status,r.admin_note AS adminNote,r.refund_reference AS refundReference,
        r.created_at AS createdAt,a.email,
        CASE WHEN r.instrument_type='gift_card' THEN gc.amount_kes ELSE vo.amount_kes END AS amountKes,
        CASE WHEN r.instrument_type='gift_card' THEN gp.payment_method ELSE vo.payment_method END AS paymentMethod,
        CASE WHEN r.instrument_type='gift_card' THEN gp.status ELSE vo.status END AS purchaseStatus,
        CASE WHEN r.instrument_type='gift_card' THEN gc.status ELSE vo.unused_confirmed END AS instrumentStatus,
        CASE WHEN r.instrument_type='gift_card' THEN 'Valor Africa gift card' ELSE vo.voucher_title END AS title,
        CASE WHEN r.instrument_type='gift_card' THEN '' ELSE gm.business_name END AS merchantName
      FROM gift_refund_requests r JOIN accounts a ON a.id=r.account_id
      LEFT JOIN gift_card_purchases gp ON r.instrument_type='gift_card' AND gp.id=r.instrument_id
      LEFT JOIN gift_cards gc ON gc.purchase_id=gp.id
      LEFT JOIN merchant_voucher_orders vo ON r.instrument_type='merchant_voucher' AND vo.id=r.instrument_id
      LEFT JOIN gift_merchants gm ON gm.id=vo.merchant_id
      ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END,r.created_at DESC LIMIT 200
    `).all();
    return res.json({ requests });
  });

  app.patch('/api/gift-refunds/admin/:id', requireAdmin, (req, res) => {
    const { status, adminNote = '', refundReference = '' } = req.body || {};
    if (!['approved','rejected'].includes(status) || typeof adminNote !== 'string' || adminNote.length > 1000 ||
        typeof refundReference !== 'string' || refundReference.length > 120) {
      return res.status(400).json({ error: 'Choose approved or rejected and enter valid review details.' });
    }
    try {
      db.transaction(() => {
        const request = db.prepare(`
          SELECT id,account_id AS accountId,instrument_type AS instrumentType,
            instrument_id AS instrumentId,status
          FROM gift_refund_requests WHERE id=?
        `).get(req.params.id);
        if (!request || request.status !== 'pending') {
          throw Object.assign(new Error('Pending gift refund request not found.'), { statusCode: 404 });
        }
        if (status === 'approved' && request.instrumentType === 'gift_card') {
          const record = db.prepare(`
            SELECT g.id AS cardId,g.amount_kes AS amountKes,g.status AS cardStatus,
              p.id AS purchaseId,p.status AS purchaseStatus,p.payment_method AS paymentMethod,
              p.account_id AS accountId
            FROM gift_card_purchases p JOIN gift_cards g ON g.purchase_id=p.id
            WHERE p.id=? AND p.account_id=?
          `).get(request.instrumentId, request.accountId);
          if (!record || record.cardStatus !== 'issued' || record.purchaseStatus !== 'paid') {
            throw Object.assign(new Error('Gift cards can only be refunded while paid and unredeemed.'), { statusCode: 409 });
          }
          if (record.paymentMethod === 'mpesa' && !refundReference.trim()) {
            throw Object.assign(new Error('Record the manual M-Pesa refund reference before approving this request.'), { statusCode: 400 });
          }
          db.prepare("UPDATE gift_cards SET status='refunded' WHERE id=? AND status='issued'").run(record.cardId);
          db.prepare(`
            UPDATE gift_card_purchases SET status='refunded',refund_reference=?,refunded_at=datetime('now')
            WHERE id=? AND status='paid'
          `).run(refundReference.trim(), record.purchaseId);
          addGiftCardLedgerEntry(record.cardId, 'refunded', -record.amountKes, request.accountId, req.params.id, 'Unused Valor gift card refund approved.');
          if (record.paymentMethod === 'wallet') {
            const wallet = walletForAccount(request.accountId);
            if (!wallet) throw new Error('Purchaser Valor Wallet is no longer linked.');
            recordWalletTransaction(
              wallet.id, record.amountKes, 'gift_card_refund', 'gift_refund', req.params.id,
              `Refund for Valor gift card ${record.purchaseId}`
            );
          }
        } else if (status === 'approved') {
          const order = db.prepare(`
            SELECT id,account_id AS accountId,merchant_id AS merchantId,code_id AS codeId,
              amount_kes AS amountKes,payment_method AS paymentMethod,unused_confirmed AS unusedConfirmed,status
            FROM merchant_voucher_orders WHERE id=? AND account_id=?
          `).get(request.instrumentId, request.accountId);
          if (!order || order.status !== 'paid' || order.unusedConfirmed !== 1) {
            throw Object.assign(new Error('The merchant must confirm the paid voucher code is unused before this refund can be approved.'), { statusCode: 409 });
          }
          if (order.paymentMethod === 'mpesa' && !refundReference.trim()) {
            throw Object.assign(new Error('Record the manual M-Pesa refund reference before approving this request.'), { statusCode: 400 });
          }
          db.prepare(`
            UPDATE merchant_voucher_orders SET status='refunded',refund_reference=?,refunded_at=datetime('now')
            WHERE id=? AND status='paid'
          `).run(refundReference.trim(), order.id);
          db.prepare("UPDATE merchant_voucher_codes SET status='retired' WHERE id=? AND order_id=? AND status='sold'")
            .run(order.codeId, order.id);
          db.prepare(`
            INSERT INTO merchant_voucher_ledger
              (id,merchant_id,order_id,transaction_type,amount_kes,reference_id,description)
            VALUES (?,?,?,'refund',?,?,?)
          `).run(`refund-${order.id}`, order.merchantId, order.id, -order.amountKes, refundReference.trim(), 'Merchant voucher refund recorded.');
          if (order.paymentMethod === 'wallet') {
            const wallet = walletForAccount(request.accountId);
            if (!wallet) throw new Error('Purchaser Valor Wallet is no longer linked.');
            recordWalletTransaction(
              wallet.id, order.amountKes, 'gift_card_refund', 'gift_refund', req.params.id,
              `Refund for merchant voucher ${order.id}`
            );
          }
        }
        db.prepare(`
          UPDATE gift_refund_requests SET status=?,admin_note=?,refund_reference=?,
            reviewed_by=?,reviewed_at=datetime('now') WHERE id=? AND status='pending'
        `).run(status, adminNote.trim(), refundReference.trim(), req.admin.sub, request.id);
      })();
      return res.json({ requestId: req.params.id, status });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      throw error;
    }
  });

  app.get('/api/shop/admin/products', requireAdmin, (req, res) => {
    const products = db.prepare(`
      SELECT id,name,description,price_kes,image_url,stock,active
      FROM merchandise_products ORDER BY created_at DESC,id
    `).all();
    res.json({ products: products.map(publicMerchandiseProduct) });
  });

  app.post('/api/shop/admin/products', requireAdmin, (req, res) => {
    const { name, description = '', priceKes, imageUrl = '', stock = null, active = true } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
      return res.status(400).json({ error: 'Product name is required (120 characters maximum).' });
    }
    if (typeof description !== 'string' || description.length > 2000) {
      return res.status(400).json({ error: 'Product description must be 2,000 characters or fewer.' });
    }
    if (!Number.isSafeInteger(priceKes) || priceKes < 1 || priceKes > 100000000) {
      return res.status(400).json({ error: 'Set a positive whole-number price in KES.' });
    }
    if (typeof imageUrl !== 'string' || imageUrl.length > 2048 ||
        (imageUrl && !imageUrl.startsWith('/images/') && !/^https:\/\//i.test(imageUrl))) {
      return res.status(400).json({ error: 'Use a site image path under /images/ or a secure HTTPS image URL.' });
    }
    if (stock !== null && (!Number.isSafeInteger(stock) || stock < 0)) {
      return res.status(400).json({ error: 'Stock must be a non-negative whole number, or blank for unlimited stock.' });
    }
    if (![0,1,false,true].includes(active)) return res.status(400).json({ error: 'Choose whether the product is active.' });
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO merchandise_products (id,name,description,price_kes,image_url,stock,active)
      VALUES (?,?,?,?,?,?,?)
    `).run(id, name.trim(), description.trim(), priceKes, imageUrl.trim(), stock, active ? 1 : 0);
    return res.status(201).json(publicMerchandiseProduct(db.prepare('SELECT * FROM merchandise_products WHERE id=?').get(id)));
  });

  app.patch('/api/shop/admin/products/:id', requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT * FROM merchandise_products WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Merchandise product not found.' });
    const { name = existing.name, description = existing.description, priceKes = existing.price_kes,
      imageUrl = existing.image_url, stock = existing.stock, active = existing.active } = req.body || {};
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 120) {
      return res.status(400).json({ error: 'Product name is required (120 characters maximum).' });
    }
    if (typeof description !== 'string' || description.length > 2000) {
      return res.status(400).json({ error: 'Product description must be 2,000 characters or fewer.' });
    }
    if (!Number.isSafeInteger(priceKes) || priceKes < 1 || priceKes > 100000000) {
      return res.status(400).json({ error: 'Set a positive whole-number price in KES.' });
    }
    if (typeof imageUrl !== 'string' || imageUrl.length > 2048 ||
        (imageUrl && !imageUrl.startsWith('/images/') && !/^https:\/\//i.test(imageUrl))) {
      return res.status(400).json({ error: 'Use a site image path under /images/ or a secure HTTPS image URL.' });
    }
    if (stock !== null && (!Number.isSafeInteger(stock) || stock < 0)) {
      return res.status(400).json({ error: 'Stock must be a non-negative whole number, or blank for unlimited stock.' });
    }
    if (![0,1,false,true].includes(active)) return res.status(400).json({ error: 'Choose whether the product is active.' });
    db.prepare(`
      UPDATE merchandise_products
      SET name=?,description=?,price_kes=?,image_url=?,stock=?,active=?,updated_at=datetime('now')
      WHERE id=?
    `).run(name.trim(), description.trim(), priceKes, imageUrl.trim(), stock, active ? 1 : 0, req.params.id);
    return res.json(publicMerchandiseProduct(db.prepare('SELECT * FROM merchandise_products WHERE id=?').get(req.params.id)));
  });

  app.patch('/api/events/admin/:id/review', requireAdmin, (req, res) => {
    const { status, reviewNote = '' } = req.body || {};
    if (!['approved','rejected'].includes(status)) return res.status(400).json({ error: 'Choose approve or reject.' });
    if (typeof reviewNote !== 'string' || reviewNote.length > 1000) return res.status(400).json({ error: 'Review notes must be 1,000 characters or fewer.' });
    const existing = db.prepare('SELECT id,status FROM events WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Event submission not found.' });
    if (existing.status !== 'pending' && !(existing.status === 'approved' && status === 'rejected')) {
      return res.status(409).json({ error: 'Only pending events can be approved; live events may be unpublished.' });
    }
    db.prepare(`
      UPDATE events SET status = ?, review_note = ?, reviewed_at = datetime('now') WHERE id = ?
    `).run(status, reviewNote.trim(), req.params.id);
    seoRebuild.request();
    res.json({ id: req.params.id, status });
  });

  const adPlacementRank = { listing: 1, category: 2, homepage: 3, premium: 4 };

  // Ad blockers drop any URL containing /ads/, so the public site uses the /promotions/ names.
  app.get(['/api/ads/packages', '/api/promotions/packages'], (req, res) => {
    const packages = db.prepare(`
      SELECT id,name,description,placement,price_per_day_kes AS pricePerDayKes,min_days AS minDays,max_days AS maxDays
      FROM ad_packages WHERE active = 1 ORDER BY price_per_day_kes ASC
    `).all();
    res.json({ packages });
  });

  app.get(['/api/ads/featured', '/api/promotions/featured'], (req, res) => {
    const minRank = adPlacementRank[req.query.placement] || 1;
    const rows = db.prepare(`
      SELECT e.*, b.id AS adBookingId, b.placement AS adPlacement FROM events e
      INNER JOIN ad_bookings b ON b.id = (
        SELECT b2.id FROM ad_bookings b2
        WHERE b2.event_id=e.id AND b2.status='active'
          AND julianday(b2.starts_at)<=julianday('now')
          AND julianday(b2.ends_at)>julianday('now')
        ORDER BY (b2.placement='premium') DESC,b2.starts_at DESC LIMIT 1
      )
      WHERE e.status = 'approved' AND e.deleted_at IS NULL AND b.status = 'active'
        AND julianday(b.starts_at) <= julianday('now')
        AND julianday(b.ends_at) > julianday('now')
        AND julianday(e.ends_at) > julianday('now')
      ORDER BY (b.placement = 'premium') DESC, b.starts_at DESC LIMIT 20
    `).all().filter((row) => (adPlacementRank[row.adPlacement] || 0) >= minRank).slice(0, 10);
    res.json({
      events: rows.map((row) => ({ ...publicEvent(row), adPlacement: row.adPlacement, adBookingId: row.adBookingId }))
    });
  });

  app.get('/api/promotions/bookings/:id/click', adBookingClickLimiter, (req, res) => {
    const booking = db.prepare(`
      SELECT b.id AS bookingId,e.id AS eventId,e.slug
      FROM ad_bookings b JOIN events e ON e.id=b.event_id
      WHERE b.id=? AND b.status='active'
        AND julianday(b.starts_at)<=julianday('now') AND julianday(b.ends_at)>julianday('now')
        AND e.status='approved' AND e.deleted_at IS NULL AND julianday(e.ends_at)>julianday('now')
    `).get(req.params.id);
    if (!booking) return res.status(404).json({ error: 'This promoted event link is no longer active.' });
    const clickId = crypto.randomUUID();
    db.prepare('INSERT INTO ad_booking_clicks (id,ad_booking_id,event_id) VALUES (?,?,?)')
      .run(clickId, booking.bookingId, booking.eventId);
    const destination = new URL('/event.html', publicSiteUrl);
    destination.searchParams.set('slug', booking.slug);
    destination.searchParams.set('valor_ad_click', clickId);
    destination.searchParams.set('valor_ad_event', booking.eventId);
    res.set('Cache-Control', 'no-store');
    res.redirect(302, destination.href);
  });

  function listActiveHeroSlides(req, res) {
    const slides = db.prepare(`
      SELECT * FROM hero_slides WHERE active=1 ORDER BY position ASC,created_at ASC
    `).all();
    res.json({ slides: slides.map(heroSlideFromRow) });
  }
  // Also served at /api/hero-highlights: some ad blockers block any request whose
  // path contains "/ads/", and this is the homepage's own brand carousel, not a
  // third-party ad, so it should never be silently dropped by that filtering.
  app.get('/api/ads/hero', listActiveHeroSlides);
  app.get('/api/hero-highlights', listActiveHeroSlides);

  // Registered at both /api/ads/admin/... and /api/admin/... (same handlers): many ad
  // blockers (uBlock Origin, Brave Shields, AdGuard) silently drop any request whose path
  // contains "/ads/", matching common ad-network filter rules — the admin dashboard's own
  // fetch calls were getting blocked client-side with a bare "Failed to fetch", no server
  // error at all. The public hero-read endpoint already had this same fix (/api/hero-highlights).
  app.get(['/api/ads/admin/hero-slides', '/api/admin/hero-slides'], requireAdmin, (req, res) => {
    const slides = db.prepare('SELECT * FROM hero_slides ORDER BY position ASC,created_at ASC').all();
    res.json({ slides: slides.map(heroSlideFromRow) });
  });

  app.post(['/api/ads/admin/hero-slides/reorder', '/api/admin/hero-slides/reorder'], requireAdmin, (req, res) => {
    const { ids } = req.body || {};
    const currentIds = db.prepare('SELECT id FROM hero_slides ORDER BY position ASC,created_at ASC')
      .all().map((slide) => slide.id);
    if (!Array.isArray(ids) || ids.length !== currentIds.length
        || ids.some((id) => typeof id !== 'string')
        || new Set(ids).size !== currentIds.length
        || currentIds.some((id) => !ids.includes(id))) {
      return res.status(400).json({ error: 'The hero slide order is invalid. Refresh and try again.' });
    }
    db.transaction(() => {
      const updatePosition = db.prepare('UPDATE hero_slides SET position=?,updated_at=datetime(\'now\') WHERE id=?');
      ids.forEach((id, position) => updatePosition.run(position, id));
    })();
    res.json({ slides: db.prepare('SELECT * FROM hero_slides ORDER BY position ASC').all().map(heroSlideFromRow) });
  });

  function validateHeroSlideFields(body, existing, videoFile, imageFile) {
    const title = body.title ?? existing?.title ?? '';
    const category = body.category ?? existing?.category ?? '';
    const description = body.description ?? existing?.description ?? '';
    const mediaType = body.mediaType ?? existing?.media_type ?? '';
    const posterUrl = body.posterUrl ?? existing?.poster_url ?? '';
    const linkUrl = body.linkUrl ?? existing?.link_url ?? 'events.html';
    const ctaLabel = body.ctaLabel ?? existing?.cta_label ?? 'Learn more';
    let mediaUrl = body.mediaUrl ?? existing?.media_url ?? '';
    let active = existing ? Boolean(existing.active) : true;

    if (videoFile && imageFile) return { error: 'Upload only one file at a time.' };
    if (videoFile && mediaType !== 'video') return { error: 'Video uploads can only be used on video slides.' };
    if (imageFile && mediaType !== 'image') return { error: 'Image uploads can only be used on image slides.' };
    if (typeof title !== 'string' || !title.trim() || title.length > 120) {
      return { error: 'Enter a slide title (120 characters maximum).' };
    }
    if (typeof category !== 'string' || category.length > 80) return { error: 'The slide label must be 80 characters or fewer.' };
    if (typeof description !== 'string' || description.length > 500) return { error: 'The slide description must be 500 characters or fewer.' };
    if (!['video','image'].includes(mediaType)) return { error: 'Choose a video or image slide.' };
    if (typeof posterUrl !== 'string') return { error: 'The poster URL must be text.' };
    if (typeof linkUrl !== 'string' || !linkUrl.trim() || linkUrl.length > 2048) return { error: 'Enter a valid button destination.' };
    if (typeof ctaLabel !== 'string' || !ctaLabel.trim() || ctaLabel.length > 60) return { error: 'Enter a button label (60 characters maximum).' };

    const uploadedFile = videoFile || imageFile;
    const mediaUrlError = validateHeroMediaUrl(
      uploadedFile ? `/uploads/hero-ads/new.${videoFile ? 'mp4' : 'jpg'}` : mediaUrl,
      'Video or image URL',
      { required: !uploadedFile }
    );
    if (mediaUrlError) return { error: mediaUrlError };
    const posterUrlError = validateHeroMediaUrl(posterUrl, 'Poster URL');
    if (posterUrlError) return { error: posterUrlError };
    const linkUrlError = validateHeroMediaUrl(linkUrl, 'Button destination', { required: true });
    if (linkUrlError) return { error: linkUrlError };

    if (body.active !== undefined) {
      if ([true,1,'1','true'].includes(body.active)) active = true;
      else if ([false,0,'0','false'].includes(body.active)) active = false;
      else return { error: 'Choose whether the slide is active.' };
    }
    mediaUrl = uploadedFile ? '/uploads/hero-ads/pending' : mediaUrl.trim();
    return {
      fields: {
        title: title.trim(),
        category: category.trim(),
        description: description.trim(),
        mediaType,
        mediaUrl,
        posterUrl: posterUrl.trim(),
        linkUrl: linkUrl.trim(),
        ctaLabel: ctaLabel.trim(),
        active: active ? 1 : 0
      }
    };
  }

  app.post(['/api/ads/admin/hero-slides', '/api/admin/hero-slides'], requireAdmin, heroMediaUpload, (req, res, next) => {
    const videoFile = req.files?.videoFile?.[0];
    const imageFile = req.files?.imageFile?.[0];
    const validated = validateHeroSlideFields(req.body || {}, null, videoFile, imageFile);
    if (validated.error) return res.status(400).json({ error: validated.error });
    const id = crypto.randomUUID();
    let mediaUrl = validated.fields.mediaUrl;
    if (videoFile || imageFile) {
      const extension = videoFile ? validHeroVideo(videoFile.buffer) : validImage(imageFile.buffer);
      if (!extension) {
        return res.status(400).json({
          error: videoFile ? 'The uploaded file is not a supported MP4 or WebM video.' : 'The uploaded file is not a supported image.'
        });
      }
      mediaUrl = `/uploads/hero-ads/${id}.${extension}`;
      try {
        fs.writeFileSync(path.join(heroAdUploadDirectory, `${id}.${extension}`), (videoFile || imageFile).buffer, { flag: 'wx' });
      } catch (error) {
        return next(error);
      }
      validated.fields.mediaUrl = mediaUrl;
    }
    try {
      const position = db.prepare('SELECT COALESCE(MAX(position),-1)+1 AS position FROM hero_slides').get().position;
      const { title,category,description,mediaType,posterUrl,linkUrl,ctaLabel,active } = validated.fields;
      db.prepare(`
        INSERT INTO hero_slides (id,title,category,description,media_type,media_url,poster_url,link_url,cta_label,position,active)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)
      `).run(id,title,category,description,mediaType,mediaUrl,posterUrl,linkUrl,ctaLabel,position,active);
      return res.status(201).json({
        slide: heroSlideFromRow(db.prepare('SELECT * FROM hero_slides WHERE id=?').get(id))
      });
    } catch (error) {
      if (videoFile || imageFile) {
        try {
          fs.unlinkSync(path.join(heroAdUploadDirectory, path.basename(mediaUrl)));
        } catch (cleanupError) {
          console.error('Could not remove an unlinked hero media file:', cleanupError.message);
        }
      }
      return next(error);
    }
  });

  app.patch(['/api/ads/admin/hero-slides/:id', '/api/admin/hero-slides/:id'], requireAdmin, heroMediaUpload, (req, res, next) => {
    const existing = db.prepare('SELECT * FROM hero_slides WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Hero slide not found.' });
    const videoFile = req.files?.videoFile?.[0];
    const imageFile = req.files?.imageFile?.[0];
    const validated = validateHeroSlideFields(req.body || {}, existing, videoFile, imageFile);
    if (validated.error) return res.status(400).json({ error: validated.error });
    let mediaUrl = validated.fields.mediaUrl;
    if (videoFile || imageFile) {
      const extension = videoFile ? validHeroVideo(videoFile.buffer) : validImage(imageFile.buffer);
      if (!extension) {
        return res.status(400).json({
          error: videoFile ? 'The uploaded file is not a supported MP4 or WebM video.' : 'The uploaded file is not a supported image.'
        });
      }
      mediaUrl = `/uploads/hero-ads/${crypto.randomUUID()}.${extension}`;
      try {
        fs.writeFileSync(path.join(heroAdUploadDirectory, path.basename(mediaUrl)), (videoFile || imageFile).buffer, { flag: 'wx' });
      } catch (error) {
        return next(error);
      }
      validated.fields.mediaUrl = mediaUrl;
    }
    try {
      const { title,category,description,mediaType,posterUrl,linkUrl,ctaLabel,active } = validated.fields;
      db.prepare(`
        UPDATE hero_slides
        SET title=?,category=?,description=?,media_type=?,media_url=?,poster_url=?,link_url=?,cta_label=?,active=?,updated_at=datetime('now')
        WHERE id=?
      `).run(title,category,description,mediaType,mediaUrl,posterUrl,linkUrl,ctaLabel,active,req.params.id);
      if ((videoFile || imageFile) && existing.media_url.startsWith('/uploads/hero-ads/')) {
        try {
          fs.unlinkSync(path.join(heroAdUploadDirectory, path.basename(existing.media_url)));
        } catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT') console.error('Could not remove the replaced hero media file:', cleanupError.message);
        }
      }
      return res.json({ slide: heroSlideFromRow(db.prepare('SELECT * FROM hero_slides WHERE id=?').get(req.params.id)) });
    } catch (error) {
      if (videoFile || imageFile) {
        try {
          fs.unlinkSync(path.join(heroAdUploadDirectory, path.basename(mediaUrl)));
        } catch (cleanupError) {
          console.error('Could not remove an unlinked hero media file:', cleanupError.message);
        }
      }
      return next(error);
    }
  });

  const adPlacements = ['listing', 'category', 'homepage', 'premium'];

  app.get('/api/sponsorships/admin', requireAdmin, (req, res) => {
    const purchases = db.prepare(`
      SELECT id,tier,brand_name AS brandName,website_url AS websiteUrl,logo_url AS logoUrl,
        buyer_name AS buyerName,phone,amount_kes AS amountKes,payment_method AS paymentMethod,
        status,result_description AS resultDescription,starts_at AS startsAt,ends_at AS endsAt,
        created_at AS createdAt,paid_at AS paidAt,
        video_url AS videoUrl,video_poster_url AS videoPosterUrl,tagline,is_trial AS isTrial
      FROM sponsorship_purchases
      ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 WHEN 'review' THEN 2 ELSE 3 END,created_at DESC
      LIMIT 500
    `).all();
    res.json({ purchases });
  });

  app.patch('/api/sponsorships/admin/:id', requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT id,status FROM sponsorship_purchases WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Sponsorship purchase not found.' });
    const { status } = req.body || {};
    if (status !== 'cancelled') return res.status(400).json({ error: 'Only cancelling a sponsorship is supported.' });
    if (!['active','review','pending'].includes(existing.status)) {
      return res.status(409).json({ error: 'Only an active, pending, or review sponsorship can be cancelled.' });
    }
    db.prepare("UPDATE sponsorship_purchases SET status='cancelled' WHERE id=?").run(req.params.id);
    res.json({ id: req.params.id, status: 'cancelled' });
  });

  app.get('/api/sponsorship-deliveries/admin', requireAdmin, (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'pending';
    if (!['pending','verified','rejected','all'].includes(status)) {
      return res.status(400).json({ error: 'Choose a valid delivery report status.' });
    }
    const deliveries = db.prepare(`
      SELECT d.id,d.sponsorship_purchase_id AS campaignId,p.brand_name AS brandName,p.tier,
        d.event_id AS eventId,e.title AS eventTitle,e.starts_at AS eventStartsAt,
        a.email AS organizerEmail,d.attendance_count AS attendanceCount,
        d.check_in_count AS checkInCount,d.samples_redeemed AS samplesRedeemed,
        d.other_deliverables AS otherDeliverables,d.status,d.submitted_at AS submittedAt,
        d.verified_at AS verifiedAt,d.verification_note AS verificationNote,
        admin.username AS verifiedBy
      FROM sponsorship_event_deliveries d
      JOIN sponsorship_purchases p ON p.id=d.sponsorship_purchase_id
      JOIN events e ON e.id=d.event_id
      JOIN accounts a ON a.id=d.submitted_by_account_id
      LEFT JOIN admins admin ON admin.id=d.verified_by_admin_id
      WHERE (?='all' OR d.status=?)
      ORDER BY CASE d.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END,
        d.submitted_at DESC
      LIMIT 500
    `).all(status, status);
    res.json({ deliveries });
  });

  app.patch('/api/sponsorship-deliveries/admin/:id', requireAdmin, (req, res) => {
    const { status, verificationNote = '' } = req.body || {};
    if (!['verified','rejected'].includes(status)) {
      return res.status(400).json({ error: 'Choose verified or rejected as the review result.' });
    }
    if (typeof verificationNote !== 'string' || verificationNote.length > 1000) {
      return res.status(400).json({ error: 'Verification notes must be 1,000 characters or fewer.' });
    }
    const note = verificationNote.trim();
    if (status === 'rejected' && !note) {
      return res.status(400).json({ error: 'Add a note explaining why the report was rejected.' });
    }
    const result = db.prepare(`
      UPDATE sponsorship_event_deliveries
      SET status=?,verified_by_admin_id=?,verified_at=datetime('now'),verification_note=?
      WHERE id=? AND status='pending'
    `).run(status, req.admin.sub, note, req.params.id);
    if (!result.changes) {
      const exists = db.prepare('SELECT status FROM sponsorship_event_deliveries WHERE id=?').get(req.params.id);
      return exists
        ? res.status(409).json({ error: 'Only pending delivery reports can be reviewed.' })
        : res.status(404).json({ error: 'Sponsorship delivery report not found.' });
    }
    res.json({ id: req.params.id, status });
  });

  app.get(['/api/ads/admin/packages', '/api/admin/packages'], requireAdmin, (req, res) => {
    res.json({
      packages: db.prepare(`
        SELECT id,name,description,placement,price_per_day_kes AS pricePerDayKes,
          min_days AS minDays,max_days AS maxDays,active,created_at AS createdAt
        FROM ad_packages ORDER BY price_per_day_kes ASC
      `).all()
    });
  });

  function validateAdTierFields(body) {
    const { name, description = '', placement, pricePerDayKes, minDays, maxDays } = body || {};
    if (typeof name !== 'string' || !name.trim() || name.length > 80) return 'Tier name is required (80 characters maximum).';
    if (typeof description !== 'string' || description.length > 500) return 'Tier description must be 500 characters or fewer.';
    if (!adPlacements.includes(placement)) return 'Choose a valid placement: listing, category, homepage, or premium.';
    if (!Number.isSafeInteger(pricePerDayKes) || pricePerDayKes < 1) return 'Set a positive whole-number KES price per day.';
    if (!Number.isSafeInteger(minDays) || minDays < 1) return 'Minimum days must be a whole number of at least 1.';
    if (!Number.isSafeInteger(maxDays) || maxDays < minDays || maxDays > 365) return 'Maximum days must be at least the minimum and no more than 365.';
    return null;
  }

  app.post(['/api/ads/admin/packages', '/api/admin/packages'], requireAdmin, (req, res) => {
    const error = validateAdTierFields(req.body);
    if (error) return res.status(400).json({ error });
    const { name, description = '', placement, pricePerDayKes, minDays, maxDays } = req.body;
    const id = crypto.randomUUID();
    db.prepare(`
      INSERT INTO ad_packages (id,name,description,placement,price_per_day_kes,min_days,max_days)
      VALUES (?,?,?,?,?,?,?)
    `).run(id, name.trim(), description.trim(), placement, pricePerDayKes, minDays, maxDays);
    res.status(201).json({
      id, name: name.trim(), description: description.trim(), placement,
      pricePerDayKes, minDays, maxDays, active: 1
    });
  });

  app.patch(['/api/ads/admin/packages/:id', '/api/admin/packages/:id'], requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT * FROM ad_packages WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Ad package not found.' });
    const merged = {
      name: existing.name, description: existing.description, placement: existing.placement,
      pricePerDayKes: existing.price_per_day_kes, minDays: existing.min_days, maxDays: existing.max_days,
      ...req.body
    };
    const error = validateAdTierFields(merged);
    if (error) return res.status(400).json({ error });
    const active = req.body && 'active' in req.body ? req.body.active : existing.active;
    if (![0, 1, false, true].includes(active)) return res.status(400).json({ error: 'Choose a valid availability setting.' });
    db.prepare(`
      UPDATE ad_packages SET name=?,description=?,placement=?,price_per_day_kes=?,min_days=?,max_days=?,active=?
      WHERE id=?
    `).run(
      merged.name.trim(), merged.description.trim(), merged.placement,
      merged.pricePerDayKes, merged.minDays, merged.maxDays, active ? 1 : 0, req.params.id
    );
    res.json({
      id: req.params.id, name: merged.name.trim(), description: merged.description.trim(),
      placement: merged.placement, pricePerDayKes: merged.pricePerDayKes,
      minDays: merged.minDays, maxDays: merged.maxDays, active: active ? 1 : 0
    });
  });

  function paymentsUnavailable(res) {
    if (paymentGateway.isConfigured()) return false;
    res.status(503).json({ error: 'M-Pesa checkout is not enabled yet. Valor Africa must configure its PayHero account and public callback URL.' });
    return true;
  }

  function createPendingOrder({
    orderType, eventId = null, adBookingId = null, accountId = null, buyerName, phone,
    ticketType = '', quantity = 1, admits = 1, amountKes, paymentMethod = 'mpesa',
    affiliatePartnerId = null, affiliateCommissionPercent = null, affiliateReferralTokenHash = null,
    sponsorshipPurchaseId = null, sponsorshipClickId = null,
    valorAdClickId = null,
    giftRecipientName = '', giftRecipientContact = '', giftMessage = ''
  }) {
    const id = crypto.randomUUID();
    const accessToken = crypto.randomBytes(32).toString('base64url');
    db.prepare(`
      INSERT INTO orders (
        id,access_token_hash,order_type,event_id,ad_booking_id,account_id,buyer_name,phone,
        ticket_type,quantity,admits,amount_kes,payment_method,ticket_email_status,
        affiliate_partner_id,affiliate_commission_percent,affiliate_referral_token_hash,
        sponsorship_purchase_id,sponsorship_click_id,valor_ad_click_id,
        gift_recipient_name,gift_recipient_contact,gift_message
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      id, sha256(accessToken), orderType, eventId, adBookingId, accountId, buyerName.trim(),
      phone, ticketType, quantity, admits, amountKes, paymentMethod,
      orderType === 'ticket' ? 'not_sent' : 'not_applicable',
      affiliatePartnerId, affiliateCommissionPercent, affiliateReferralTokenHash,
      sponsorshipPurchaseId, sponsorshipClickId, valorAdClickId,
      giftRecipientName, giftRecipientContact, giftMessage
    );
    return { id, accessToken };
  }

  async function startCheckout(res, order, amountKes, phone) {
    try {
      const request = await paymentGateway.initiateStkPush({
        id: order.id,
        amountKes,
        phone,
        orderType: order.orderType
      });
      db.prepare(`
        UPDATE orders SET checkout_request_id = ?, merchant_request_id = ? WHERE id = ?
      `).run(request.checkoutRequestId, request.merchantRequestId, order.id);
      res.status(201).json({
        orderId: order.id,
        accessToken: order.accessToken,
        status: 'pending',
        message: request.customerMessage
      });
    } catch (error) {
      db.prepare('UPDATE orders SET status = ?, result_description = ? WHERE id = ? AND status = ?')
        .run('failed', 'Could not start M-Pesa checkout.', order.id, 'pending');
      console.error('M-Pesa checkout could not be started:', error.message);
      res.status(502).json({
        error: `M-Pesa could not start the prompt: ${error.message}`
      });
    }
  }

  async function startStripeCheckout(res, order, amountKes, unitAmountKes, event, customerEmail) {
    try {
      const session = await stripeGateway.createCheckoutSession({
        id: order.id,
        amountKes,
        unitAmountKes,
        quantity: order.quantity,
        ticketType: order.ticketType,
        eventTitle: event.title,
        eventSlug: event.slug,
        customerEmail,
        publicSiteUrl
      });
      if (!session || typeof session.id !== 'string' || typeof session.url !== 'string' ||
          !Number.isSafeInteger(session.expiresAt)) {
        throw new Error('Stripe did not return a valid checkout session.');
      }

      db.prepare(`
        UPDATE orders SET stripe_session_id=?,stripe_session_expires_at=? WHERE id=? AND status='pending'
      `).run(session.id, new Date(session.expiresAt * 1000).toISOString(), order.id);
      return res.status(201).json({
        orderId: order.id,
        accessToken: order.accessToken,
        status: 'pending',
        checkoutUrl: session.url,
        paymentMethod: 'stripe',
        message: 'Continue to Stripe Checkout to complete your ticket payment.'
      });
    } catch (error) {
      db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
        .run('Could not start Stripe Checkout.', order.id);
      console.error('Stripe Checkout could not be started:', error.message);
      return res.status(502).json({ error: 'Stripe could not start checkout. Please try again shortly.' });
    }
  }

  async function startNowPaymentsCheckout(res, order, amountKes, event) {
    try {
      const baseUrl = publicSiteUrl.replace(/\/+$/, '');
      const invoice = await nowpaymentsGateway.createInvoice({
        id: order.id,
        amountKes,
        description: `${event.title} - ${order.ticketType} x ${order.quantity}`,
        successUrl: `${baseUrl}/order.html?orderId=${encodeURIComponent(order.id)}&payment=nowpayments`,
        cancelUrl: `${baseUrl}/event.html?slug=${encodeURIComponent(event.slug)}&checkout=cancelled`
      });
      if (!invoice || typeof invoice.id !== 'string' || typeof invoice.url !== 'string' ||
          !Number.isFinite(invoice.priceAmountUsd) || invoice.priceAmountUsd <= 0) {
        throw new Error('NOWPayments did not return a valid invoice.');
      }
      db.prepare(`
        UPDATE orders SET nowpayments_invoice_id=?,nowpayments_price_amount_usd=?
        WHERE id=? AND status='pending'
      `).run(invoice.id, invoice.priceAmountUsd, order.id);
      return res.status(201).json({
        orderId: order.id,
        accessToken: order.accessToken,
        status: 'pending',
        paymentMethod: 'nowpayments',
        checkoutUrl: invoice.url,
        cryptoPriceAmountUsd: invoice.priceAmountUsd,
        message: 'Continue to NOWPayments to complete your crypto payment.'
      });
    } catch (error) {
      db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
        .run('Could not start NOWPayments checkout.', order.id);
      console.error('NOWPayments invoice could not be created:', error.message);
      return res.status(502).json({ error: 'NOWPayments could not start checkout. Please try again shortly.' });
    }
  }

  async function startPayPalTicketCheckout(res, order, amountKes, event) {
    try {
      const baseUrl = publicSiteUrl.replace(/\/+$/, '');
      const paypalOrder = await paypalGateway.createOrder({
        id: order.id,
        amountKes,
        description: `${event.title} - ${order.ticketType} x ${order.quantity}`.slice(0, 127),
        returnUrl: `${baseUrl}/order.html?orderId=${encodeURIComponent(order.id)}&payment=paypal`,
        cancelUrl: `${baseUrl}/event.html?slug=${encodeURIComponent(event.slug)}&checkout=cancelled`
      });
      if (!paypalOrder || typeof paypalOrder.orderId !== 'string' ||
          typeof paypalOrder.approveUrl !== 'string' ||
          !Number.isFinite(paypalOrder.amountUsd) || paypalOrder.amountUsd <= 0) {
        throw new Error('PayPal did not return a valid order.');
      }
      db.prepare(`
        UPDATE orders SET paypal_order_id=?,paypal_amount_usd=? WHERE id=? AND status='pending'
      `).run(paypalOrder.orderId, paypalOrder.amountUsd, order.id);
      return res.status(201).json({
        orderId: order.id,
        accessToken: order.accessToken,
        status: 'pending',
        paymentMethod: 'paypal',
        checkoutUrl: paypalOrder.approveUrl,
        paypalAmountUsd: paypalOrder.amountUsd,
        message: 'Continue to PayPal to complete your ticket payment.'
      });
    } catch (error) {
      db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
        .run('Could not start PayPal Checkout.', order.id);
      console.error('PayPal ticket checkout could not be started:', error.message);
      return res.status(502).json({ error: 'PayPal could not start checkout. Please try again shortly.' });
    }
  }

  function startBraintreeTicketCheckout(res, order, amountUsd, paymentMethod) {
    const isApplePay = paymentMethod === 'applepay';
    const providerName = isApplePay ? 'Apple Pay' : 'Google Pay';
    try {
      db.prepare(`
        UPDATE orders SET braintree_amount_usd=? WHERE id=? AND status='pending'
      `).run(amountUsd, order.id);
      return res.status(201).json({
        orderId: order.id,
        accessToken: order.accessToken,
        status: 'pending',
        paymentMethod,
        ...(isApplePay ? { applePayAmountUsd: amountUsd } : { googlePayAmountUsd: amountUsd }),
        message: `Continue with ${providerName} to complete your ticket payment.`
      });
    } catch (error) {
      db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
        .run(`Could not prepare ${providerName} checkout.`, order.id);
      console.error(`${providerName} ticket checkout could not be prepared:`, error.message);
      return res.status(503).json({ error: `${providerName} could not start checkout. Please try another payment method.` });
    }
  }

  function completePaidTicketOrder(orderId, resultDescription, braintreeTransactionId = null) {
    const status = db.transaction(() => {
      const current = db.prepare(`
        SELECT * FROM orders WHERE id=? AND order_type='ticket' AND status='pending'
      `).get(orderId);
      if (!current) {
        const existing = db.prepare('SELECT status FROM orders WHERE id=?').get(orderId);
        return existing ? existing.status : null;
      }
      const eventRow = db.prepare('SELECT capacity FROM events WHERE id=?').get(current.event_id);
      if (eventRow && eventRow.capacity !== null) {
        const sold = db.prepare(`
          SELECT COALESCE(SUM(quantity*admits),0) AS total FROM orders
          WHERE event_id=? AND order_type='ticket' AND status IN ('paid','confirmed')
        `).get(current.event_id).total;
        if (sold + current.quantity * current.admits > eventRow.capacity) {
          db.prepare(`
            UPDATE orders SET status='review',result_description=?,braintree_transaction_id=?
            WHERE id=? AND status='pending'
          `).run('Payment received but ticket capacity was reached; contact support for a refund.', braintreeTransactionId, current.id);
          return 'review';
        }
      }
      db.prepare(`
        UPDATE orders SET status='paid',result_description=?,braintree_transaction_id=?,paid_at=datetime('now')
        WHERE id=?
      `).run(resultDescription, braintreeTransactionId, current.id);
      const insertTicket = db.prepare('INSERT INTO tickets (code,order_id,event_id,ticket_type) VALUES (?,?,?,?)');
      for (let ticket = 0; ticket < current.quantity * current.admits; ticket += 1) {
        insertTicket.run(crypto.randomUUID(), current.id, current.event_id, current.ticket_type);
      }
      return 'paid';
    })();
    if (status === 'paid') {
      deliverTicketEmail(orderId).catch((error) => {
        console.error(`Could not process ticket confirmation email for order ${orderId}:`, error);
      });
    }
    return status;
  }

  function processStripeWebhook(event) {
    const session = event && event.data && event.data.object;
    if (!session || typeof session.id !== 'string') return;
    const order = db.prepare('SELECT * FROM orders WHERE stripe_session_id=?').get(session.id);
    if (!order) return;
    if (order.order_type !== 'ticket' || order.payment_method !== 'stripe' ||
        !session.metadata || session.metadata.orderId !== order.id) {
      console.error('Stripe Checkout session metadata did not match its ticket order.');
      db.prepare("UPDATE orders SET status='review',result_description=? WHERE id=? AND status='pending'")
        .run('Stripe payment details did not match this order; support review is required.', order.id);
      return;
    }

    if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
      db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
        .run('Stripe payment was not completed.', order.id);
      return;
    }
    if (!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type) ||
        session.payment_status !== 'paid') return;

    if (session.amount_total !== order.amount_kes * 100 || session.currency !== 'kes') {
      db.prepare("UPDATE orders SET status='review',result_description=? WHERE id=? AND status='pending'")
        .run('Stripe payment amount did not match this order; support review is required.', order.id);
      return;
    }

    db.transaction(() => {
      const current = db.prepare("SELECT * FROM orders WHERE id=? AND status='pending'").get(order.id);
      if (!current) return;
      if (current.event_id) {
        const eventRow = db.prepare('SELECT capacity FROM events WHERE id=?').get(current.event_id);
        if (eventRow && eventRow.capacity !== null) {
          const sold = db.prepare(`
            SELECT COALESCE(SUM(quantity*admits),0) AS total FROM orders
            WHERE event_id=? AND order_type='ticket' AND status IN ('paid','confirmed')
          `).get(current.event_id).total;
          if (sold + current.quantity * current.admits > eventRow.capacity) {
            db.prepare("UPDATE orders SET status='review',result_description=? WHERE id=?")
              .run('Payment received but ticket capacity was reached; contact support for a refund.', current.id);
            return;
          }
        }
      }
      db.prepare("UPDATE orders SET status='paid',result_description=?,paid_at=datetime('now') WHERE id=?")
        .run('Payment confirmed by Stripe.', current.id);
      const insertTicket = db.prepare('INSERT INTO tickets (code,order_id,event_id,ticket_type) VALUES (?,?,?,?)');
      for (let ticket = 0; ticket < current.quantity * current.admits; ticket += 1) {
        insertTicket.run(crypto.randomUUID(), current.id, current.event_id, current.ticket_type);
      }
    })();
  }

  app.get('/api/events/:id/seats', (req, res) => {
    const event = db.prepare("SELECT * FROM events WHERE id=? AND status='approved' AND deleted_at IS NULL").get(req.params.id);
    if (!event) return res.status(404).json({ error: 'Event not found.' });
    const showtimeAt = typeof req.query.showtimeAt === 'string' ? req.query.showtimeAt : '';
    const soldSeats = showtimeAt ? db.prepare(`
      SELECT t.seat_label AS seatLabel
      FROM tickets t JOIN orders o ON o.id=t.order_id
      WHERE t.event_id=? AND t.showtime_at=? AND o.status IN ('paid','confirmed','pending')
    `).all(event.id, showtimeAt).map((row) => row.seatLabel).filter(Boolean) : [];
    res.json({ soldSeats });
  });

  app.post('/api/orders/tickets', requireAccount, async (req, res, next) => {
    try {
      const { eventId, ticketType, buyerName, phone: inputPhone, quantity = 1,
        giftRecipientName = '', giftRecipientContact = '', giftMessage = '',
        showtimeAt = '', seatLabels = [] } = req.body || {};
      const paymentMethod = req.body && req.body.paymentMethod || 'mpesa';
      if (!['mpesa','wallet','stripe','nowpayments','paypal','googlepay','applepay'].includes(paymentMethod)) return res.status(400).json({ error: 'Choose M-Pesa, Valor Wallet, Stripe Checkout, NOWPayments, PayPal, Google Pay, or Apple Pay as the payment method.' });
      req.wallet = paymentMethod === 'wallet' ? walletForAccount(req.account.id) : null;
      if (paymentMethod === 'wallet' && !req.wallet) return res.status(409).json({ error: 'Verify and link your phone number before paying from your wallet.' });
      const phone = paymentMethod === 'wallet'
        ? req.wallet.phone
        : paymentMethod === 'nowpayments' || paymentMethod === 'paypal' || paymentMethod === 'googlepay' || paymentMethod === 'applepay' ? '' : normalizePhone(inputPhone);
      if (typeof eventId !== 'string' || !eventId || typeof ticketType !== 'string' || !ticketType) return res.status(400).json({ error: 'Choose a published event and ticket type.' });
      if (typeof buyerName !== 'string' || !buyerName.trim() || buyerName.length > 120) return res.status(400).json({ error: 'Enter the ticket buyer’s name.' });
      if (!phone && !['nowpayments','paypal','googlepay','applepay'].includes(paymentMethod)) {
        return res.status(400).json({ error: 'Enter a Kenyan Safaricom M-Pesa number: 0712345678, 0112345678, or +254712345678.' });
      }
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10) return res.status(400).json({ error: 'Ticket quantity must be 1–10.' });
      const event = db.prepare("SELECT * FROM events WHERE id = ? AND status = 'approved' AND deleted_at IS NULL").get(eventId);
      if (!event) return res.status(404).json({ error: 'This event is not available for ticket sales.' });
      let movieSeats = [];
      const isMovie = /movie|cinema|film/i.test(`${event.category || ''} ${event.tags_json || ''}`);
      if (!isMovie && Date.parse(event.starts_at) <= Date.now()) return res.status(409).json({ error: 'Ticket sales for this event have closed.' });
      if (giftRecipientName || giftRecipientContact || giftMessage) {
        if (typeof giftRecipientName !== 'string' || !giftRecipientName.trim() || giftRecipientName.length > 120) return res.status(400).json({ error: 'Enter the gift recipient’s name.' });
        if (typeof giftRecipientContact !== 'string' || !giftRecipientContact.trim() || giftRecipientContact.length > 160) return res.status(400).json({ error: 'Enter the gift recipient’s email address or phone number.' });
        if (typeof giftMessage !== 'string' || giftMessage.length > 500) return res.status(400).json({ error: 'The gift message must be 500 characters or fewer.' });
      }
      if (isMovie) {
        if (typeof showtimeAt !== 'string' || !showtimeAt || !Number.isFinite(Date.parse(showtimeAt))) return res.status(400).json({ error: 'Choose a movie showtime.' });
        const showtimeTimestamp = Date.parse(showtimeAt);
        if (showtimeTimestamp <= Date.now()) return res.status(409).json({ error: 'Ticket sales for this movie showtime have closed.' });
        let listedShowtimes = [];
        try {
          listedShowtimes = JSON.parse(event.tags_json || '[]')
            .map((tag) => typeof tag === 'string' ? tag.match(/^Showtime:\s*(.+)$/i)?.[1] : '')
            .filter((value) => value && Number.isFinite(Date.parse(value)));
        } catch (error) {
          listedShowtimes = [];
        }
        if (!listedShowtimes.length) listedShowtimes = [event.starts_at];
        if (!listedShowtimes.some((value) => Date.parse(value) === showtimeTimestamp)) {
          return res.status(400).json({ error: 'Choose one of the listed movie showtimes.' });
        }
        if (!Array.isArray(seatLabels) || seatLabels.length !== quantity || new Set(seatLabels).size !== quantity) return res.status(400).json({ error: 'Choose one seat for every movie ticket.' });
        movieSeats = seatLabels.map((seat) => String(seat).trim().toUpperCase());
        if (movieSeats.some((seat) => !/^[A-Z][1-8]$/.test(seat))) return res.status(400).json({ error: 'Choose valid movie seats.' });
        for (const seat of movieSeats) {
          const sold = db.prepare(`
            SELECT 1 FROM tickets t JOIN orders o ON o.id=t.order_id
            WHERE t.event_id=? AND t.showtime_at=? AND t.seat_label=? AND o.status IN ('pending','paid','confirmed') LIMIT 1
          `).get(eventId, showtimeAt, seat);
          if (sold) return res.status(409).json({ error: `Seat ${seat} is already booked for this showtime.` });
        }
      }
      let price;
      if (ticketType === 'Regular') price = event.regular_price;
      else if (ticketType === 'Early bird' && event.early_bird_price !== null && Date.parse(event.early_bird_ends) > Date.now()) price = event.early_bird_price;
      else if (ticketType === 'VIP' && event.vip_price !== null) price = event.vip_price;
      let admits = 1;
      if (price === undefined) {
        const custom = parseStoredTicketTypes(event.ticket_types_json).find((type) => type.name === ticketType);
        if (!custom) return res.status(400).json({ error: 'That ticket type is unavailable.' });
        price = custom.price;
        admits = custom.admits;
        if (isMovie && admits > 1) return res.status(400).json({ error: 'Group tickets are not available for seated movie screenings. Choose individual tickets instead.' });
      }
      if (!Number.isSafeInteger(price * quantity)) return res.status(400).json({ error: 'The ticket order total is too large.' });
      if (price > 0 && paymentMethod === 'mpesa' && paymentsUnavailable(res)) return;
      if (price > 0 && paymentMethod === 'stripe' && !stripeGateway.isConfigured()) {
        return res.status(503).json({ error: 'Stripe Checkout is not enabled yet. Valor Africa must configure its Stripe keys and webhook secret.' });
      }
      if (price > 0 && paymentMethod === 'nowpayments' && !nowpaymentsGateway.isConfigured()) {
        return res.status(503).json({ error: 'NOWPayments checkout is not enabled yet. Valor Africa must configure its API key, IPN secret, callback URL, and KES-to-USD rate.' });
      }
      if (price > 0 && paymentMethod === 'paypal' && !paypalGateway.isConfigured()) {
        return res.status(503).json({ error: 'PayPal checkout is not enabled yet. Valor Africa must configure its PayPal credentials, webhook, and KES-to-USD rate.' });
      }
      let googlePayAmountUsd = null;
      let applePayAmountUsd = null;
      if (price > 0 && paymentMethod === 'googlepay') {
        if (!braintreeGateway.isConfigured()) {
          return res.status(503).json({ error: 'Google Pay is not enabled yet. Valor Africa must configure Braintree credentials and Google Pay for its merchant account.' });
        }
        try {
          googlePayAmountUsd = braintreeGateway.convertKesToUsd(price * quantity);
        } catch (error) {
          return res.status(400).json({ error: error.message });
        }
        const quotedAmountUsd = req.body && req.body.googlePayQuotedAmountUsd;
        if (!Number.isFinite(quotedAmountUsd) ||
            Math.round(quotedAmountUsd * 100) !== Math.round(googlePayAmountUsd * 100)) {
          return res.status(409).json({ error: 'The Google Pay total changed. Refresh checkout and try again.' });
        }
      }
      if (price > 0 && paymentMethod === 'applepay') {
        if (!braintreeGateway.isApplePayConfigured()) {
          return res.status(503).json({ error: 'Apple Pay is not enabled yet. Valor Africa must configure Braintree and complete Apple Pay merchant setup.' });
        }
        try {
          applePayAmountUsd = braintreeGateway.convertKesToUsd(price * quantity);
        } catch (error) {
          return res.status(400).json({ error: error.message });
        }
        const quotedAmountUsd = req.body && req.body.applePayQuotedAmountUsd;
        if (!Number.isFinite(quotedAmountUsd) ||
            Math.round(quotedAmountUsd * 100) !== Math.round(applePayAmountUsd * 100)) {
          return res.status(409).json({ error: 'The Apple Pay total changed. Refresh checkout and try again.' });
        }
      }
      const referralToken = typeof req.body?.affiliateReferralToken === 'string' &&
        req.body.affiliateReferralToken.length <= 100
        ? req.body.affiliateReferralToken
        : '';
      const sponsorshipClickId = typeof req.body?.sponsorshipClickId === 'string'
        ? req.body.sponsorshipClickId.trim()
        : '';
      const marketingConsent = req.body?.marketingConsent === true;
      const valorAdClickId = marketingConsent && typeof req.body?.valorAdClickId === 'string'
        ? req.body.valorAdClickId.trim()
        : '';
      let valorAdAttribution = null;
      if (valorAdClickId) {
        if (!uuidPattern.test(valorAdClickId)) {
          return res.status(400).json({ error: 'The promoted event referral link is invalid.' });
        }
        valorAdAttribution = db.prepare(`
          SELECT id AS clickId FROM ad_booking_clicks
          WHERE id=? AND event_id=? AND datetime(created_at)>=datetime('now','-30 days')
        `).get(valorAdClickId, eventId);
        if (!valorAdAttribution) {
          return res.status(409).json({ error: 'This promoted event referral link has expired or does not match this event. Reopen the event using the promoted link.' });
        }
      }
      let sponsorshipAttribution = null;
      if (sponsorshipClickId) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sponsorshipClickId)) {
          return res.status(400).json({ error: 'The sponsorship referral link is invalid.' });
        }
        sponsorshipAttribution = db.prepare(`
          SELECT sponsorship_purchase_id AS purchaseId,id AS clickId
          FROM sponsorship_clicks
          WHERE id=? AND event_id=? AND placement='event-referral'
            AND datetime(created_at) >= datetime('now','-30 days')
        `).get(sponsorshipClickId, eventId);
        if (!sponsorshipAttribution) {
          return res.status(409).json({ error: 'This sponsorship referral link has expired or does not match this event. Reopen the event using the sponsor link.' });
        }
      }

      let order;
      try {
        order = db.transaction(() => {
          if (event.capacity !== null) {
            const reserved = db.prepare(`
              SELECT COALESCE(SUM(quantity*admits),0) AS total FROM orders
              WHERE event_id = ? AND order_type = 'ticket' AND (
                    status IN ('paid','confirmed') OR (
                      status = 'pending' AND (
                        created_at >= datetime('now','-5 minutes') OR
                        (payment_method='stripe' AND julianday(stripe_session_expires_at) > julianday('now')) OR
                        (payment_method='paypal' AND created_at >= datetime('now','-3 hours'))
                      )
                    )
                  )
                `).get(eventId).total;
            if (reserved + quantity * admits > event.capacity) throw Object.assign(new Error('There are not enough tickets remaining.'), { statusCode: 409 });
          }
          let affiliate = null;
          if (referralToken) {
            const visit = db.prepare(`
            SELECT v.token_hash,p.id,p.account_id,p.commission_percent
            FROM affiliate_referral_visits v JOIN affiliate_partners p ON p.id=v.partner_id
            WHERE v.token_hash=? AND julianday(v.expires_at)>julianday('now')
              AND p.status='approved' AND p.commission_percent IS NOT NULL
            `).get(sha256(referralToken));
            if (visit && visit.account_id !== req.account.id) affiliate = visit;
          }
          const created = createPendingOrder({
            orderType: 'ticket', eventId, accountId: req.account.id, buyerName, phone, ticketType, quantity, admits,
            amountKes: price * quantity, paymentMethod: price === 0 ? 'free' : paymentMethod,
            affiliatePartnerId: affiliate?.id || null,
            affiliateCommissionPercent: affiliate?.commission_percent ?? null,
            affiliateReferralTokenHash: affiliate?.token_hash || null,
            sponsorshipPurchaseId: sponsorshipAttribution?.purchaseId || null,
            sponsorshipClickId: sponsorshipAttribution?.clickId || null,
            valorAdClickId: valorAdAttribution?.clickId || null,
            giftRecipientName, giftRecipientContact, giftMessage
          });
          if (price === 0) {
            db.prepare("UPDATE orders SET status='confirmed',result_description=?,paid_at=datetime('now') WHERE id=?")
              .run('Free ticket registration confirmed.', created.id);
            const insertTicket = db.prepare('INSERT INTO tickets (code,order_id,event_id,ticket_type) VALUES (?,?,?,?)');
            for (let ticket = 0; ticket < quantity * admits; ticket += 1) {
              insertTicket.run(crypto.randomUUID(), created.id, eventId, ticketType);
            }
          } else if (paymentMethod === 'wallet') {
            const total = price * quantity;
            const balance = walletAvailableBalance(req.wallet.id);
            if (balance < total) {
              throw Object.assign(new Error('Your wallet balance is too low. Add funds and try again.'), { statusCode: 402 });
            }
            db.prepare("UPDATE orders SET status='paid',result_description=?,paid_at=datetime('now') WHERE id=?")
              .run('Ticket order paid from Valor Wallet.', created.id);
            db.prepare(`
              INSERT INTO wallet_transactions (id,wallet_id,order_id,transaction_type,amount_kes,status,description,completed_at)
              VALUES (?,?,?,'ticket_purchase',?,'completed',?,datetime('now'))
            `).run(crypto.randomUUID(), req.wallet.id, created.id, -total, `${quantity} ${ticketType} ticket(s)`);
            const insertTicket = db.prepare('INSERT INTO tickets (code,order_id,event_id,ticket_type) VALUES (?,?,?,?)');
            for (let ticket = 0; ticket < quantity * admits; ticket += 1) {
              insertTicket.run(crypto.randomUUID(), created.id, eventId, ticketType);
            }
          }
          return created;
        })();
      } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
        throw error;
      }
      if (price === 0) {
        scheduleTicketEmail(order.id);
        return res.status(201).json({
          orderId: order.id,
          accessToken: order.accessToken,
          status: 'confirmed',
          message: 'Your free event registration is confirmed.'
        });
      }
      if (paymentMethod === 'wallet') {
        scheduleTicketEmail(order.id);
        return res.status(201).json({
          orderId: order.id,
          accessToken: order.accessToken,
          status: 'paid',
          message: 'Your ticket order was paid using Valor Wallet.'
        });
      }
      if (paymentMethod === 'stripe') {
        return startStripeCheckout(res, order, price * quantity, price, event, req.account.email);
      }
      if (paymentMethod === 'nowpayments') {
        return startNowPaymentsCheckout(res, order, price * quantity, event);
      }
      if (paymentMethod === 'paypal') {
        return startPayPalTicketCheckout(res, order, price * quantity, event);
      }
      if (paymentMethod === 'googlepay') {
        return startBraintreeTicketCheckout(res, order, googlePayAmountUsd, paymentMethod);
      }
      if (paymentMethod === 'applepay') {
        return startBraintreeTicketCheckout(res, order, applePayAmountUsd, paymentMethod);
      }
      return startCheckout(res, order, price * quantity, phone);
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/orders/ads', (req, res, next) => {
    if (req.body && req.body.paymentMethod === 'wallet') return requireAccount(req, res, next);
    return optionalAccount(req, res, next);
  }, async (req, res, next) => {
    try {
      const paymentMethod = req.body && req.body.paymentMethod || 'mpesa';
      if (!['mpesa','wallet','nowpayments','paypal'].includes(paymentMethod)) {
        return res.status(400).json({ error: 'Choose M-Pesa, Valor Wallet, Crypto, or PayPal as the payment method.' });
      }
      if (paymentMethod === 'mpesa' && paymentsUnavailable(res)) return;
      if (paymentMethod === 'nowpayments' && !nowpaymentsGateway.isConfigured()) {
        return res.status(503).json({ error: 'Crypto checkout is not enabled yet. Choose M-Pesa or Valor Wallet.' });
      }
      if (paymentMethod === 'paypal' && !paypalGateway.isConfigured()) {
        return res.status(503).json({ error: 'PayPal checkout is not enabled yet. Choose M-Pesa or Valor Wallet.' });
      }
      const { eventId, packageId, buyerName, phone: inputPhone } = req.body || {};
      const days = Number(req.body && req.body.days);
      req.wallet = paymentMethod === 'wallet' ? walletForAccount(req.account.id) : null;
      if (paymentMethod === 'wallet' && !req.wallet) return res.status(409).json({ error: 'Verify and link your phone number before paying from your wallet.' });
      const phone = paymentMethod === 'wallet'
        ? req.wallet.phone
        : paymentMethod === 'nowpayments' || paymentMethod === 'paypal' ? '' : normalizePhone(inputPhone);
      if (typeof eventId !== 'string' || !eventId || typeof packageId !== 'string' || !packageId) return res.status(400).json({ error: 'Choose an approved event and advertising tier.' });
      if (typeof buyerName !== 'string' || !buyerName.trim() || buyerName.length > 120) return res.status(400).json({ error: 'Enter the advertiser’s name.' });
      if (!phone && paymentMethod === 'mpesa') return res.status(400).json({ error: 'Enter a Kenyan Safaricom M-Pesa number: 0712345678, 0112345678, or +254712345678.' });
      const event = db.prepare("SELECT id,title,slug FROM events WHERE id = ? AND status = 'approved' AND deleted_at IS NULL AND julianday(starts_at) > julianday('now')").get(eventId);
      if (!event) return res.status(404).json({ error: 'Only approved events can be advertised.' });
      const packageRow = db.prepare('SELECT * FROM ad_packages WHERE id = ? AND active = 1').get(packageId);
      if (!packageRow) return res.status(404).json({ error: 'This advertising tier is not available.' });
      if (!Number.isSafeInteger(days) || days < packageRow.min_days || days > packageRow.max_days) {
        return res.status(400).json({ error: `Choose a whole number of days between ${packageRow.min_days} and ${packageRow.max_days}.` });
      }
      const totalPriceKes = days * packageRow.price_per_day_kes;
      const bookingId = crypto.randomUUID();
      let order;
      try {
        order = db.transaction(() => {
          db.prepare(`
            INSERT INTO ad_bookings (id,event_id,package_id,days,placement,total_price_kes)
            VALUES (?,?,?,?,?,?)
          `).run(bookingId, eventId, packageId, days, packageRow.placement, totalPriceKes);
          const created = createPendingOrder({
            orderType: 'ad', eventId, adBookingId: bookingId, accountId: req.account?.id || null, buyerName, phone,
            amountKes: totalPriceKes, paymentMethod
          });
          if (paymentMethod === 'wallet') {
            const balance = walletAvailableBalance(req.wallet.id);
            if (balance < totalPriceKes) {
              throw Object.assign(new Error('Your wallet balance is too low. Add funds and try again.'), { statusCode: 402 });
            }
            const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
            const endsAt = new Date(beginsAt.getTime() + days * 86400000);
            db.prepare("UPDATE orders SET status='paid',result_description=?,paid_at=datetime('now') WHERE id=?")
              .run('Advertising order paid from Valor Wallet.', created.id);
            db.prepare("UPDATE ad_bookings SET status='active',starts_at=?,ends_at=? WHERE id=?")
              .run(beginsAt.toISOString(), endsAt.toISOString(), bookingId);
            db.prepare(`
              INSERT INTO wallet_transactions (id,wallet_id,order_id,transaction_type,amount_kes,status,description,completed_at)
              VALUES (?,?,?,'ad_purchase',?,'completed',?,datetime('now'))
            `).run(crypto.randomUUID(), req.wallet.id, created.id, -totalPriceKes, `${packageRow.name} event promotion (${days} day${days === 1 ? '' : 's'})`);
          }
          return created;
        })();
      } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
        throw error;
      }
      if (paymentMethod === 'wallet') {
        return res.status(201).json({
          orderId: order.id,
          accessToken: order.accessToken,
          status: 'paid',
          message: 'Your event promotion was paid using Valor Wallet.'
        });
      }
      const baseUrl = publicSiteUrl.replace(/\/+$/, '');
      if (paymentMethod === 'nowpayments') {
        try {
          const invoice = await nowpaymentsGateway.createInvoice({
            id: order.id,
            amountKes: totalPriceKes,
            description: `${packageRow.name} promotion for ${event.title}`.slice(0, 127),
            successUrl: `${baseUrl}/order.html?orderId=${encodeURIComponent(order.id)}&payment=nowpayments`,
            cancelUrl: `${baseUrl}/advertise.html?checkout=cancelled`
          });
          if (!invoice || typeof invoice.id !== 'string' || typeof invoice.url !== 'string' ||
              !Number.isFinite(invoice.priceAmountUsd) || invoice.priceAmountUsd <= 0) {
            throw new Error('NOWPayments did not return a valid invoice.');
          }
          db.prepare(`
            UPDATE orders SET nowpayments_invoice_id=?,nowpayments_price_amount_usd=?
            WHERE id=? AND status='pending'
          `).run(invoice.id, invoice.priceAmountUsd, order.id);
          return res.status(201).json({
            orderId: order.id,
            accessToken: order.accessToken,
            status: 'pending',
            paymentMethod: 'nowpayments',
            checkoutUrl: invoice.url,
            cryptoPriceAmountUsd: invoice.priceAmountUsd,
            message: 'Continue to NOWPayments to complete your crypto payment.'
          });
        } catch (error) {
          db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
            .run('Could not start NOWPayments checkout.', order.id);
          console.error('NOWPayments ad invoice could not be created:', error.message);
          return res.status(502).json({ error: 'NOWPayments could not start checkout. Please try again shortly.' });
        }
      }
      if (paymentMethod === 'paypal') {
        try {
          const paypalOrder = await paypalGateway.createOrder({
            id: order.id,
            amountKes: totalPriceKes,
            description: `${packageRow.name} promotion for ${event.title}`.slice(0, 127),
            returnUrl: `${baseUrl}/order.html?orderId=${encodeURIComponent(order.id)}&payment=paypal`,
            cancelUrl: `${baseUrl}/advertise.html?checkout=cancelled`
          });
          db.prepare(`
            UPDATE orders SET paypal_order_id=?,paypal_amount_usd=? WHERE id=? AND status='pending'
          `).run(paypalOrder.orderId, paypalOrder.amountUsd, order.id);
          return res.status(201).json({
            orderId: order.id,
            accessToken: order.accessToken,
            status: 'pending',
            paymentMethod: 'paypal',
            checkoutUrl: paypalOrder.approveUrl,
            cryptoPriceAmountUsd: paypalOrder.amountUsd,
            message: 'Continue to PayPal to complete your payment.'
          });
        } catch (error) {
          db.prepare("UPDATE orders SET status='failed',result_description=? WHERE id=? AND status='pending'")
            .run('PayPal could not start the order.', order.id);
          console.error('PayPal ad order could not be started:', error.message);
          return res.status(502).json({ error: 'PayPal could not start checkout. Please try again shortly.' });
        }
      }
      return startCheckout(res, order, totalPriceKes, phone);
    } catch (error) {
      return next(error);
    }
  });

  function safeSponsorshipAccess(purchase, suppliedToken) {
    if (!suppliedToken || !purchase) return false;
    const actual = Buffer.from(purchase.access_token_hash, 'hex');
    const expected = Buffer.from(sha256(suppliedToken), 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  }

  app.post('/api/sponsorships', requireAccount, requirePartnerTermsAcknowledgement, sponsorshipMediaUpload, async (req, res, next) => {
    try {
      const paymentMethod = req.body && req.body.paymentMethod || 'mpesa';
      if (!['mpesa','wallet','nowpayments','paypal'].includes(paymentMethod)) {
        return res.status(400).json({ error: 'Choose M-Pesa, Valor Wallet, Crypto, or PayPal as the payment method.' });
      }
      if (paymentMethod === 'mpesa' && paymentsUnavailable(res)) return;
      if (paymentMethod === 'nowpayments' && !nowpaymentsGateway.isConfigured()) {
        return res.status(503).json({ error: 'Crypto checkout is not enabled yet. Choose M-Pesa or Valor Wallet.' });
      }
      if (paymentMethod === 'paypal' && !paypalGateway.isConfigured()) {
        return res.status(503).json({ error: 'PayPal checkout is not enabled yet. Choose M-Pesa or Valor Wallet.' });
      }
      const { tier, phone: inputPhone } = req.body || {};
      const tierInfo = sponsorshipTiers[tier];
      if (!tierInfo) return res.status(400).json({ error: 'Choose a sponsorship package.' });
      const validated = validateSponsorshipFields(req.body, req.files, tierInfo);
      if (validated.error) return res.status(400).json({ error: validated.error });
      const media = validated.fields;
      req.wallet = paymentMethod === 'wallet' ? walletForAccount(req.account.id) : null;
      if (paymentMethod === 'wallet' && !req.wallet) return res.status(409).json({ error: 'Verify and link your phone number before paying from your wallet.' });
      const phone = paymentMethod === 'wallet'
        ? req.wallet.phone
        : paymentMethod === 'nowpayments' || paymentMethod === 'paypal' ? '' : normalizePhone(inputPhone);
      if (!phone && paymentMethod === 'mpesa') {
        return res.status(400).json({ error: 'Enter a Kenyan Safaricom M-Pesa number: 0712345678, 0112345678, or +254712345678.' });
      }

      const id = crypto.randomUUID();
      const accessToken = crypto.randomBytes(32).toString('base64url');
      try {
        storeSponsorshipMedia(id, media);
      } catch (error) {
        removeSponsorshipMedia(media);
        return next(error);
      }
      const {
        brandName: brandNameTrimmed, buyerName: buyerNameTrimmed, websiteUrl, logoUrl, tagline, videoUrl, videoPosterUrl
      } = media;

      function activateNow() {
        const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
        const endsAt = new Date(beginsAt.getTime() + tierInfo.days * 86400000);
        db.prepare(`
          UPDATE sponsorship_purchases SET status='active',starts_at=?,ends_at=?,paid_at=datetime('now') WHERE id=? AND status='pending'
        `).run(beginsAt.toISOString(), endsAt.toISOString(), id);
      }

      try {
        db.transaction(() => {
          db.prepare(`
            INSERT INTO sponsorship_purchases
              (id,access_token_hash,account_id,tier,brand_name,website_url,logo_url,buyer_name,phone,amount_kes,payment_method,
               video_url,video_poster_url,tagline)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          `).run(
            id, sha256(accessToken), req.account ? req.account.id : null, tier, brandNameTrimmed,
            websiteUrl, logoUrl, buyerNameTrimmed, phone, tierInfo.priceKes, paymentMethod,
            videoUrl, videoPosterUrl, tagline
          );
          if (paymentMethod === 'wallet') {
            const balance = walletAvailableBalance(req.wallet.id);
            if (balance < tierInfo.priceKes) {
              throw Object.assign(new Error('Your wallet balance is too low. Add funds and try again.'), { statusCode: 402 });
            }
            activateNow();
            db.prepare(`
              INSERT INTO wallet_transactions (id,wallet_id,transaction_type,amount_kes,status,description,completed_at)
              VALUES (?,?,'sponsorship_purchase',?,'completed',?,datetime('now'))
            `).run(crypto.randomUUID(), req.wallet.id, -tierInfo.priceKes, `${tierInfo.label} sponsorship (${tierInfo.days} days) for ${brandNameTrimmed}`);
          }
        })();
      } catch (error) {
        removeSponsorshipMedia(media);
        if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
        throw error;
      }

      if (paymentMethod === 'wallet') {
        return res.status(201).json({
          purchaseId: id,
          accessToken,
          status: 'active',
          message: 'Your sponsorship was activated using Valor Wallet.'
        });
      }

      const baseUrl = publicSiteUrl.replace(/\/+$/, '');
      if (paymentMethod === 'nowpayments') {
        try {
          const invoice = await nowpaymentsGateway.createInvoice({
            id,
            amountKes: tierInfo.priceKes,
            description: `${tierInfo.label} sponsorship for ${brandNameTrimmed}`.slice(0, 127),
            successUrl: `${baseUrl}/sponsorship-status.html?purchaseId=${encodeURIComponent(id)}&payment=nowpayments`,
            cancelUrl: `${baseUrl}/partner-dashboard.html#sponsorship`
          });
          if (!invoice || typeof invoice.id !== 'string' || typeof invoice.url !== 'string' ||
              !Number.isFinite(invoice.priceAmountUsd) || invoice.priceAmountUsd <= 0) {
            throw new Error('NOWPayments did not return a valid invoice.');
          }
          db.prepare(`
            UPDATE sponsorship_purchases SET nowpayments_invoice_id=?,nowpayments_price_amount_usd=?
            WHERE id=? AND status='pending'
          `).run(invoice.id, invoice.priceAmountUsd, id);
          return res.status(201).json({
            purchaseId: id,
            accessToken,
            status: 'pending',
            paymentMethod: 'nowpayments',
            checkoutUrl: invoice.url,
            cryptoPriceAmountUsd: invoice.priceAmountUsd,
            message: 'Continue to NOWPayments to complete your crypto payment.'
          });
        } catch (error) {
          db.prepare("UPDATE sponsorship_purchases SET status='failed',result_description=? WHERE id=? AND status='pending'")
            .run('Could not start NOWPayments checkout.', id);
          console.error('NOWPayments sponsorship invoice could not be created:', error.message);
          return res.status(502).json({ error: 'NOWPayments could not start checkout. Please try again shortly.' });
        }
      }
      if (paymentMethod === 'paypal') {
        try {
          const paypalOrder = await paypalGateway.createOrder({
            id,
            amountKes: tierInfo.priceKes,
            description: `${tierInfo.label} sponsorship for ${brandNameTrimmed}`.slice(0, 127),
            returnUrl: `${baseUrl}/sponsorship-status.html?purchaseId=${encodeURIComponent(id)}&payment=paypal`,
            cancelUrl: `${baseUrl}/partner-dashboard.html#sponsorship`
          });
          db.prepare(`
            UPDATE sponsorship_purchases SET paypal_order_id=?,paypal_amount_usd=? WHERE id=? AND status='pending'
          `).run(paypalOrder.orderId, paypalOrder.amountUsd, id);
          return res.status(201).json({
            purchaseId: id,
            accessToken,
            status: 'pending',
            paymentMethod: 'paypal',
            checkoutUrl: paypalOrder.approveUrl,
            cryptoPriceAmountUsd: paypalOrder.amountUsd,
            message: 'Continue to PayPal to complete your payment.'
          });
        } catch (error) {
          db.prepare("UPDATE sponsorship_purchases SET status='failed',result_description=? WHERE id=? AND status='pending'")
            .run('PayPal could not start the order.', id);
          console.error('PayPal sponsorship order could not be started:', error.message);
          return res.status(502).json({ error: 'PayPal could not start checkout. Please try again shortly.' });
        }
      }
      try {
        const request = await paymentGateway.initiateStkPush({ id, amountKes: tierInfo.priceKes, phone, orderType: 'sponsorship' });
        db.prepare('UPDATE sponsorship_purchases SET checkout_request_id=?,merchant_request_id=? WHERE id=?')
          .run(request.checkoutRequestId, request.merchantRequestId, id);
        return res.status(201).json({
          purchaseId: id,
          accessToken,
          status: 'pending',
          paymentMethod: 'mpesa',
          message: request.customerMessage
        });
      } catch (error) {
        db.prepare("UPDATE sponsorship_purchases SET status='failed',result_description=? WHERE id=? AND status='pending'")
          .run('Could not start M-Pesa checkout.', id);
        console.error('M-Pesa sponsorship checkout could not be started:', error.message);
        return res.status(502).json({ error: `M-Pesa could not start the prompt: ${error.message}` });
      }
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/sponsorships/trial', requireAccount, requirePartnerTermsAcknowledgement, sponsorshipMediaUpload, (req, res, next) => {
    const alreadyUsed = 'This account has already used its free 7-day Premium trial. Choose a package to keep your campaign running.';
    if (db.prepare('SELECT 1 FROM sponsorship_purchases WHERE account_id=? AND is_trial=1').get(req.account.id)) {
      return res.status(409).json({ error: alreadyUsed });
    }
    const validated = validateSponsorshipFields(req.body, req.files, sponsorshipTiers.premium);
    if (validated.error) return res.status(400).json({ error: validated.error });
    const media = validated.fields;
    const id = crypto.randomUUID();
    const accessToken = crypto.randomBytes(32).toString('base64url');
    try {
      storeSponsorshipMedia(id, media);
    } catch (error) {
      removeSponsorshipMedia(media);
      return next(error);
    }
    const startsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    const endsAt = new Date(startsAt.getTime() + SPONSORSHIP_TRIAL_DAYS * 86400000);
    try {
      db.prepare(`
        INSERT INTO sponsorship_purchases
          (id,access_token_hash,account_id,tier,brand_name,website_url,logo_url,buyer_name,amount_kes,payment_method,
           status,starts_at,ends_at,video_url,video_poster_url,tagline,is_trial)
        VALUES (?,?,?,'premium',?,?,?,?,0,'trial','active',?,?,?,?,?,1)
      `).run(
        id, sha256(accessToken), req.account.id, media.brandName, media.websiteUrl, media.logoUrl, media.buyerName,
        startsAt.toISOString(), endsAt.toISOString(), media.videoUrl, media.videoPosterUrl, media.tagline
      );
    } catch (error) {
      removeSponsorshipMedia(media);
      if (error.errcode === 2067 || /UNIQUE constraint failed/.test(error.message)) {
        return res.status(409).json({ error: alreadyUsed });
      }
      return next(error);
    }
    res.status(201).json({
      purchaseId: id,
      accessToken,
      status: 'active',
      isTrial: true,
      endsAt: endsAt.toISOString(),
      message: `Your free ${SPONSORSHIP_TRIAL_DAYS}-day Premium trial is live. Track it in your campaign report below.`
    });
  });

  app.get('/api/sponsorships/:id', (req, res) => {
    const purchase = db.prepare('SELECT * FROM sponsorship_purchases WHERE id=?').get(req.params.id);
    if (!purchase || !safeSponsorshipAccess(purchase, req.get('X-Order-Access'))) {
      return res.status(404).json({ error: 'Sponsorship purchase not found.' });
    }
    res.json({
      purchaseId: purchase.id,
      tier: purchase.tier,
      brandName: purchase.brand_name,
      status: purchase.status,
      paymentMethod: purchase.payment_method,
      amountKes: purchase.amount_kes,
      cryptoPriceAmountUsd: purchase.nowpayments_price_amount_usd || purchase.paypal_amount_usd || null,
      startsAt: purchase.starts_at,
      endsAt: purchase.ends_at,
      resultDescription: purchase.result_description
    });
  });

  app.post('/api/sponsorships/:id/paypal-capture', async (req, res, next) => {
    try {
      const purchase = db.prepare("SELECT * FROM sponsorship_purchases WHERE id=? AND paypal_order_id IS NOT NULL").get(req.params.id);
      if (!purchase || !safeSponsorshipAccess(purchase, req.get('X-Order-Access'))) {
        return res.status(404).json({ error: 'Sponsorship purchase not found.' });
      }
      if (purchase.status !== 'pending') return res.json({ status: purchase.status });
      const capture = await paypalGateway.captureOrder(purchase.paypal_order_id);
      if (capture.customId !== purchase.id) {
        db.prepare("UPDATE sponsorship_purchases SET status='review',result_description=? WHERE id=? AND status='pending'")
          .run('PayPal capture did not match this sponsorship; support review is required.', purchase.id);
        return res.status(409).json({ error: 'This PayPal payment could not be matched to your sponsorship.' });
      }
      if (capture.status !== 'COMPLETED' && capture.captureStatus !== 'COMPLETED') {
        return res.status(202).json({ status: 'pending', message: 'PayPal has not completed this payment yet.' });
      }
      if (!Number.isFinite(capture.amountValue) ||
          Math.round(capture.amountValue * 100) !== Math.round(purchase.paypal_amount_usd * 100) ||
          String(capture.amountCurrency).toUpperCase() !== 'USD') {
        db.prepare("UPDATE sponsorship_purchases SET status='review',result_description=? WHERE id=? AND status='pending'")
          .run('PayPal payment amount did not match this sponsorship; support review is required.', purchase.id);
        return res.status(409).json({ error: 'The PayPal payment amount did not match this sponsorship.' });
      }
      const tierInfo = sponsorshipTiers[purchase.tier];
      const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      const endsAt = new Date(beginsAt.getTime() + tierInfo.days * 86400000);
      db.prepare(`
        UPDATE sponsorship_purchases SET status='active',starts_at=?,ends_at=?,result_description=?,paid_at=datetime('now')
        WHERE id=? AND status='pending'
      `).run(beginsAt.toISOString(), endsAt.toISOString(), 'PayPal payment confirmed.', purchase.id);
      return res.json({ status: 'active' });
    } catch (error) {
      console.error('PayPal sponsorship capture failed:', error.message);
      return res.status(502).json({ error: 'Could not confirm your PayPal payment. Please try again shortly.' });
    }
  });

  app.get('/api/account/tickets', requireAccount, async (req, res, next) => {
    try {
      const tickets = db.prepare(`
        SELECT t.code,t.ticket_type AS ticketType,t.created_at AS issuedAt,
          o.id AS orderId,o.status AS orderStatus,o.ticket_email_status AS ticketEmailStatus,o.quantity,
          e.id AS eventId,e.title AS eventTitle,e.slug AS eventSlug,e.starts_at AS startsAt,e.ends_at AS endsAt,
          e.venue_name AS venueName,e.city,e.timezone,
          COALESCE(f.loved,0) AS loved,f.rating,f.review
        FROM tickets t
        JOIN orders o ON o.id=t.order_id
        JOIN events e ON e.id=t.event_id
        LEFT JOIN event_feedback f ON f.event_id=e.id AND f.account_id=?
        WHERE (
          o.account_id=? OR (
            o.account_id IS NULL AND EXISTS (
              SELECT 1 FROM wallets w WHERE w.account_id=?
                AND substr(replace(replace(replace(replace(replace(o.phone,'+',''),' ',''),'-',''),'(',''),')',''),-9)
                  = substr(w.phone,-9)
            )
          )
        ) AND o.order_type='ticket' AND o.status IN ('paid','confirmed')
        ORDER BY e.starts_at ASC,t.created_at ASC
      `).all(req.account.id, req.account.id, req.account.id);
      res.json({
        tickets: await Promise.all(tickets.map(async (ticket) => ({
          ...ticket,
          qr: await brandedQrDataUrl(`${publicSiteUrl}/ticket.html?code=${encodeURIComponent(ticket.code)}`)
        })))
      });
    } catch (error) {
      next(error);
    }
  });

  const accountHasTicketForEvent = (eventId, accountId) => Boolean(db.prepare(`
    SELECT 1 FROM tickets t
    JOIN orders o ON o.id=t.order_id
    WHERE t.event_id=? AND o.order_type='ticket' AND o.status IN ('paid','confirmed')
      AND (
        o.account_id=? OR (
          o.account_id IS NULL AND EXISTS (
            SELECT 1 FROM wallets w WHERE w.account_id=?
              AND substr(replace(replace(replace(replace(replace(o.phone,'+',''),' ',''),'-',''),'(',''),')',''),-9)
                = substr(w.phone,-9)
          )
        )
      )
    LIMIT 1
  `).get(eventId, accountId, accountId));

  app.get('/api/account/events/:eventId/feedback', requireAccount, (req, res, next) => {
    const event = db.prepare(`SELECT ends_at FROM events WHERE id=? LIMIT 1`).get(req.params.eventId);
    if (!event) return res.status(404).json({ error: 'This event is not available.' });
    try {
      const feedback = db.prepare(`
        SELECT loved,rating,review
        FROM event_feedback
        WHERE account_id=? AND event_id=?
      `).get(req.account.id, req.params.eventId);
      res.json({
        loved: Boolean(feedback && feedback.loved),
        rating: feedback ? feedback.rating : null,
        review: feedback ? feedback.review || '' : '',
        hasTicket: accountHasTicketForEvent(req.params.eventId, req.account.id),
        endsAt: event.ends_at
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/account/events/:eventId/feedback', requireAccount, (req, res, next) => {
    const { loved, rating, review } = req.body || {};
    const normalizedRating = rating === undefined || rating === null || rating === '' ? null : rating;
    if (typeof loved !== 'boolean') {
      return res.status(400).json({ error: 'Choose whether you loved this event.' });
    }
    if (normalizedRating !== null && (!Number.isInteger(normalizedRating) || normalizedRating < 1 || normalizedRating > 5)) {
      return res.status(400).json({ error: 'Rating must be a whole number from 1 to 5, or left blank.' });
    }
    if (typeof review !== 'string' || review.length > 1200) {
      return res.status(400).json({ error: 'Review must be text of 1,200 characters or fewer.' });
    }
    const eventRow = db.prepare(`SELECT ends_at FROM events WHERE id=? LIMIT 1`).get(req.params.eventId);
    if (!eventRow) return res.status(404).json({ error: 'This event is not available.' });

    const trimmedReview = review.trim();
    if (normalizedRating !== null || trimmedReview !== '') {
      const attended = accountHasTicketForEvent(req.params.eventId, req.account.id);
      if (!attended) {
        return res.status(403).json({ error: 'You can only rate and review events you attended.' });
      }
      if (new Date(eventRow.ends_at).getTime() > Date.now()) {
        return res.status(403).json({ error: 'You can rate and review this event once it has ended.' });
      }
    }

    try {
      db.prepare(`
        INSERT INTO event_feedback (account_id,event_id,loved,rating,review,updated_at)
        VALUES (?,?,?,?,?,datetime('now'))
        ON CONFLICT(account_id,event_id) DO UPDATE SET
          loved=excluded.loved,rating=excluded.rating,review=excluded.review,updated_at=datetime('now')
      `).run(req.account.id, req.params.eventId, loved ? 1 : 0, normalizedRating, trimmedReview);
      res.json({ loved, rating: normalizedRating, review: trimmedReview });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/orders/:id', (req, res, next) => {
    const order = db.prepare('SELECT * FROM orders WHERE id=?').get(req.params.id);
    if (!order) return res.status(404).json({ error: 'Order not found.' });
    if (order.order_type !== 'ticket' || !order.account_id) {
      req.order = order;
      return next();
    }
    return requireAccount(req, res, () => {
      if (req.account.id !== order.account_id) return res.status(404).json({ error: 'Order not found.' });
      req.order = order;
      next();
    });
  }, async (req, res, next) => {
    try {
      const order = req.order;
      if (!safeOrderAccess(order, req.get('X-Order-Access'))) return res.status(404).json({ error: 'Order not found.' });
      const result = {
        orderId: order.id,
        status: order.status,
        orderType: order.order_type,
        eventId: order.event_id || '',
        amountKes: order.amount_kes,
        quantity: order.quantity,
        ticketType: order.ticket_type,
        paymentMethod: order.payment_method,
        cryptoPriceAmountUsd: order.nowpayments_price_amount_usd,
        paypalAmountUsd: order.paypal_amount_usd,
        googlePayAmountUsd: order.payment_method === 'googlepay' ? order.braintree_amount_usd : null,
        applePayAmountUsd: order.payment_method === 'applepay' ? order.braintree_amount_usd : null,
        receipt: order.status === 'paid' ? order.mpesa_receipt : '',
        ticketEmailStatus: order.order_type === 'ticket' ? order.ticket_email_status : null,
        resultDescription: order.result_description,
        createdAt: order.created_at
      };
      if (order.order_type === 'ticket' && ['paid','confirmed'].includes(order.status)) {
        const tickets = db.prepare(`
          SELECT t.code,t.ticket_type AS ticketType,e.title,e.title AS eventTitle,e.slug,e.starts_at AS startsAt,e.venue_name AS venueName,e.city
          FROM tickets t JOIN events e ON e.id=t.event_id WHERE t.order_id=? ORDER BY t.created_at,t.code
        `).all(order.id);
        result.tickets = await Promise.all(tickets.map(async (ticket) => ({
          ...ticket,
          qr: await brandedQrDataUrl(`${publicSiteUrl}/ticket.html?code=${encodeURIComponent(ticket.code)}`)
        })));
      }
      if (order.order_type === 'ad' && order.ad_booking_id) {
        const booking = db.prepare(`
          SELECT b.id AS bookingId,b.event_id AS eventId,b.status AS campaignStatus,
            b.starts_at AS startsAt,b.ends_at AS endsAt,b.days,b.placement,
            e.title AS eventTitle,p.name AS packageName
          FROM ad_bookings b JOIN events e ON e.id=b.event_id JOIN ad_packages p ON p.id=b.package_id
          WHERE b.id=?
        `).get(order.ad_booking_id);
        result.campaign = booking;
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/orders/:id/paypal-capture', async (req, res, next) => {
    try {
      const order = db.prepare("SELECT * FROM orders WHERE id=? AND paypal_order_id IS NOT NULL").get(req.params.id);
      if (!order || !safeOrderAccess(order, req.get('X-Order-Access'))) {
        return res.status(404).json({ error: 'Order not found.' });
      }
      if (order.status !== 'pending') return res.json({ status: order.status });
      const capture = await paypalGateway.captureOrder(order.paypal_order_id);
      if (capture.customId !== order.id) {
        db.prepare("UPDATE orders SET status='review',result_description=? WHERE id=? AND status='pending'")
          .run('PayPal capture did not match this order; support review is required.', order.id);
        return res.status(409).json({ error: 'This PayPal payment could not be matched to your order.' });
      }
      if (capture.status !== 'COMPLETED' && capture.captureStatus !== 'COMPLETED') {
        return res.status(202).json({ status: 'pending', message: 'PayPal has not completed this payment yet.' });
      }
      if (!Number.isFinite(capture.amountValue) ||
          Math.round(capture.amountValue * 100) !== Math.round(order.paypal_amount_usd * 100) ||
          String(capture.amountCurrency).toUpperCase() !== 'USD') {
        db.prepare("UPDATE orders SET status='review',result_description=? WHERE id=? AND status='pending'")
          .run('PayPal payment amount did not match this order; support review is required.', order.id);
        return res.status(409).json({ error: 'The PayPal payment amount did not match this order.' });
      }
      if (order.order_type === 'ticket') {
        const status = completePaidTicketOrder(order.id, 'PayPal ticket payment confirmed.');
        return res.json({
          status: status === 'paid' ? 'completed' : status,
          message: status === 'review'
            ? 'PayPal received your payment, but ticket availability needs support review.'
            : undefined
        });
      }
      db.transaction(() => {
        const current = db.prepare("SELECT * FROM orders WHERE id=? AND status='pending'").get(order.id);
        if (!current) return;
        if (current.order_type === 'ad' && current.ad_booking_id) {
          const booking = db.prepare('SELECT id,days FROM ad_bookings WHERE id=?').get(current.ad_booking_id);
          const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
          const endsAt = new Date(beginsAt.getTime() + booking.days * 86400000);
          db.prepare("UPDATE orders SET status='paid',result_description=?,paid_at=datetime('now') WHERE id=?")
            .run('PayPal payment confirmed.', current.id);
          db.prepare("UPDATE ad_bookings SET status='active',starts_at=?,ends_at=? WHERE id=?")
            .run(beginsAt.toISOString(), endsAt.toISOString(), booking.id);
        }
      })();
      return res.json({ status: 'completed' });
    } catch (error) {
      console.error('PayPal order capture failed:', error.message);
      return res.status(502).json({ error: 'Could not confirm your PayPal payment. Please try again shortly.' });
    }
  });

  async function captureBraintreeTicketPayment(req, res, next, paymentMethod) {
    try {
      const order = db.prepare(`
        SELECT * FROM orders
        WHERE id=? AND order_type='ticket' AND payment_method=?
      `).get(req.params.id, paymentMethod);
      if (!order || order.account_id !== req.account.id ||
          !safeOrderAccess(order, req.get('X-Order-Access'))) {
        return res.status(404).json({ error: 'Order not found.' });
      }
      const isApplePay = paymentMethod === 'applepay';
      const providerName = isApplePay ? 'Apple Pay' : 'Google Pay';
      const providerConfigured = isApplePay
        ? braintreeGateway.isApplePayConfigured()
        : braintreeGateway.isConfigured();
      if (order.status !== 'pending') return res.json({ status: order.status });
      if (!providerConfigured) {
        return res.status(503).json({ error: `${providerName} is not available right now. Please contact support before retrying.` });
      }
      const { nonce, deviceData = '', postalCode = '' } = req.body || {};
      if (typeof nonce !== 'string' || !nonce || nonce.length > 4096 ||
          typeof deviceData !== 'string' || deviceData.length > 20000 ||
          typeof postalCode !== 'string' || postalCode.length > 32) {
        return res.status(400).json({ error: `${providerName} returned invalid payment details. Please try again.` });
      }
      const claim = db.prepare(`
        UPDATE orders SET braintree_capture_started_at=datetime('now')
        WHERE id=? AND status='pending' AND braintree_capture_started_at IS NULL
      `).run(order.id);
      if (claim.changes === 0) {
        const current = db.prepare('SELECT status FROM orders WHERE id=?').get(order.id);
        if (!current) return res.status(404).json({ error: 'Order not found.' });
        if (current.status !== 'pending') return res.json({ status: current.status });
        return res.status(202).json({ status: 'pending', message: `Your ${providerName} payment is already being confirmed.` });
      }

      let transaction;
      try {
        transaction = await braintreeGateway.createTransaction({
          nonce,
          amountUsd: order.braintree_amount_usd,
          orderId: order.id,
          deviceData,
          postalCode
        });
      } catch (error) {
        db.prepare(`
          UPDATE orders SET status='review',result_description=?
          WHERE id=? AND status='pending'
        `).run(`${providerName} transaction could not be confirmed; support review is required.`, order.id);
        console.error('Braintree ticket transaction could not be confirmed:', error.message);
        return res.status(502).json({ error: `We could not confirm this ${providerName} payment. Please contact support before retrying.` });
      }

      const transactionId = transaction && typeof transaction.transactionId === 'string'
        ? transaction.transactionId
        : null;
      if (!transaction || transaction.success !== true) {
        db.prepare(`
          UPDATE orders SET status='failed',result_description=?,braintree_transaction_id=?
          WHERE id=? AND status='pending'
        `).run(`${providerName} payment was not approved.`, transactionId, order.id);
        return res.status(402).json({ error: `${providerName} did not approve this payment. Please try another payment method.` });
      }
      if (!transactionId || !Number.isFinite(transaction.amountUsd) ||
          Math.round(transaction.amountUsd * 100) !== Math.round(order.braintree_amount_usd * 100)) {
        db.prepare(`
          UPDATE orders SET status='review',result_description=?,braintree_transaction_id=?
          WHERE id=? AND status='pending'
        `).run(`${providerName} payment details did not match this order; support review is required.`, transactionId, order.id);
        return res.status(409).json({ error: `The ${providerName} payment could not be matched to this order. Please contact support.` });
      }
      let status;
      try {
        status = completePaidTicketOrder(
          order.id,
          `${providerName} payment confirmed by Braintree.`,
          transactionId
        );
      } catch (error) {
        db.prepare(`
          UPDATE orders SET status='review',result_description=?
          WHERE id=? AND status='pending'
        `).run('Braintree confirmed payment but ticket issuance failed; support review is required.', order.id);
        console.error('Braintree payment was confirmed but ticket issuance failed:', error.message);
        return res.status(502).json({ error: 'Your payment was received but ticket issuance needs support review.' });
      }
      return res.json({
        status: status === 'paid' ? 'completed' : status,
        message: status === 'review'
          ? `Your ${providerName} payment was received, but ticket availability needs support review.`
          : undefined
      });
    } catch (error) {
      return next(error);
    }
  }

  app.post('/api/orders/:id/googlepay-capture', requireAccount,
    (req, res, next) => captureBraintreeTicketPayment(req, res, next, 'googlepay'));
  app.post('/api/orders/:id/applepay-capture', requireAccount,
    (req, res, next) => captureBraintreeTicketPayment(req, res, next, 'applepay'));

  async function completeGiftCardMpesaPayment(callback, purchase) {
    if (purchase.status !== 'pending') return;
    if (Number(callback.ResultCode) !== 0) {
      db.transaction(() => {
        db.prepare("UPDATE gift_card_purchases SET status='failed' WHERE id=? AND status='pending'").run(purchase.id);
        db.prepare("UPDATE gift_cards SET status='revoked' WHERE purchase_id=? AND status='pending'").run(purchase.id);
      })();
      return;
    }
    const query = await paymentGateway.queryStkPush(purchase.checkout_request_id, purchase.merchant_request_id);
    if (String(query.CheckoutRequestID) !== purchase.checkout_request_id || String(query.ResultCode) !== '0') return;
    const metadata = callback.CallbackMetadata && callback.CallbackMetadata.Item;
    const values = Array.isArray(metadata) ? Object.fromEntries(metadata.map((item) => [item.Name, item.Value])) : {};
    if (Number(values.Amount) !== purchase.amount_kes || typeof values.MpesaReceiptNumber !== 'string' || !values.MpesaReceiptNumber) {
      db.prepare("UPDATE gift_card_purchases SET status='review' WHERE id=? AND status='pending'").run(purchase.id);
      return;
    }
    db.transaction(() => {
      const current = db.prepare("SELECT id,status FROM gift_card_purchases WHERE id=? AND status='pending'").get(purchase.id);
      if (!current) return;
      db.prepare(`
        UPDATE gift_card_purchases SET status='paid',mpesa_receipt=?,paid_at=datetime('now')
        WHERE id=? AND status='pending'
      `).run(values.MpesaReceiptNumber, purchase.id);
      const card = db.prepare("SELECT id,amount_kes FROM gift_cards WHERE purchase_id=? AND status='pending'").get(purchase.id);
      if (!card) throw new Error('Pending gift card is missing for a confirmed M-Pesa purchase.');
      db.prepare("UPDATE gift_cards SET status='issued',issued_at=datetime('now') WHERE id=? AND status='pending'").run(card.id);
      addGiftCardLedgerEntry(card.id, 'issued', card.amount_kes, purchase.account_id, purchase.id, 'Gift card purchase confirmed by M-Pesa.');
    })();
  }

  async function completeMerchantVoucherMpesaPayment(callback, order) {
    if (order.status !== 'pending') return;
    if (Number(callback.ResultCode) !== 0) {
      db.transaction(() => {
        db.prepare("UPDATE merchant_voucher_orders SET status='failed' WHERE id=? AND status='pending'").run(order.id);
        db.prepare("UPDATE merchant_voucher_codes SET status='available',order_id=NULL WHERE order_id=? AND status='reserved'").run(order.id);
      })();
      return;
    }
    const query = await paymentGateway.queryStkPush(order.checkout_request_id, order.merchant_request_id);
    if (String(query.CheckoutRequestID) !== order.checkout_request_id || String(query.ResultCode) !== '0') return;
    const metadata = callback.CallbackMetadata && callback.CallbackMetadata.Item;
    const values = Array.isArray(metadata) ? Object.fromEntries(metadata.map((item) => [item.Name, item.Value])) : {};
    if (Number(values.Amount) !== order.amount_kes || typeof values.MpesaReceiptNumber !== 'string' || !values.MpesaReceiptNumber) {
      db.prepare("UPDATE merchant_voucher_orders SET status='review' WHERE id=? AND status='pending'").run(order.id);
      return;
    }
    db.transaction(() => {
      const current = db.prepare("SELECT id,code_id FROM merchant_voucher_orders WHERE id=? AND status='pending'").get(order.id);
      if (!current) return;
      const sold = db.prepare("UPDATE merchant_voucher_codes SET status='sold' WHERE id=? AND order_id=? AND status='reserved'")
        .run(current.code_id, order.id);
      if (sold.changes !== 1) throw new Error('Reserved merchant voucher code is missing for a confirmed M-Pesa purchase.');
      db.prepare(`
        UPDATE merchant_voucher_orders SET status='paid',mpesa_receipt=?,paid_at=datetime('now')
        WHERE id=? AND status='pending'
      `).run(values.MpesaReceiptNumber, order.id);
      db.prepare(`
        INSERT INTO merchant_voucher_ledger
          (id,merchant_id,order_id,transaction_type,amount_kes,reference_id,description)
        SELECT 'sale-' || id,merchant_id,id,'sale',amount_kes,id,'Confirmed merchant voucher sale.'
        FROM merchant_voucher_orders WHERE id=? AND status='paid'
      `).run(order.id);
    })();
  }

  app.post('/api/payhero/callback', async (req, res) => {
    const response = req.body && req.body.response;
    if (!response || typeof response.CheckoutRequestID !== 'string' || !response.CheckoutRequestID) {
      console.error('Received an invalid PayHero callback payload.');
      return res.status(400).json({ ResultCode: 1, ResultDesc: 'Invalid callback payload.' });
    }
    // Normalized into the same shape the payment-completion logic below already expects.
    // checkout_request_id alone identifies the order (it is unique); PayHero's own reference,
    // needed to independently re-verify status, was captured separately at checkout time and is
    // never repeated in this callback, so matching here never depends on it.
    const callback = {
      CheckoutRequestID: response.CheckoutRequestID,
      MerchantRequestID: typeof response.MerchantRequestID === 'string' ? response.MerchantRequestID : '',
      ResultCode: Number(response.ResultCode) === 0 ? 0 : 1,
      ResultDesc: typeof response.ResultDesc === 'string' ? response.ResultDesc : '',
      CallbackMetadata: {
        Item: [
          { Name: 'Amount', Value: response.Amount },
          { Name: 'MpesaReceiptNumber', Value: response.MpesaReceiptNumber }
        ]
      }
    };
    const giftCardPurchase = db.prepare(`
      SELECT * FROM gift_card_purchases WHERE checkout_request_id=?
    `).get(callback.CheckoutRequestID);
    if (giftCardPurchase) {
      try {
        await completeGiftCardMpesaPayment(callback, giftCardPurchase);
      } catch (error) {
        console.error('M-Pesa gift-card payment verification failed; gift code remains unavailable:', error.message);
      }
      return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    }
    const shopOrder = db.prepare('SELECT * FROM shop_orders WHERE checkout_request_id=?').get(callback.CheckoutRequestID);
    if (shopOrder) {
      try {
        await completeShopOrderMpesaPayment(callback, shopOrder);
      } catch (error) {
        console.error('M-Pesa shop order verification failed; the order stays unpaid:', error.message);
      }
      return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    }
    const merchantVoucherOrder = db.prepare(`
      SELECT * FROM merchant_voucher_orders WHERE checkout_request_id=?
    `).get(callback.CheckoutRequestID);
    if (merchantVoucherOrder) {
      try {
        await completeMerchantVoucherMpesaPayment(callback, merchantVoucherOrder);
      } catch (error) {
        console.error('M-Pesa merchant voucher payment verification failed; voucher code remains unavailable:', error.message);
      }
      return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    }
    const artistBooking = db.prepare(`
      SELECT * FROM artist_bookings WHERE checkout_request_id=?
    `).get(callback.CheckoutRequestID);
    if (artistBooking) {
      try {
        await artistMarketplace.completeMpesaCallback(callback, artistBooking);
      } catch (error) {
        console.error('M-Pesa artist booking verification failed; booking remains unconfirmed:', error.message);
      }
      return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    }
    const walletDeposit = db.prepare(`
      SELECT * FROM wallet_transactions WHERE checkout_request_id=?
    `).get(callback.CheckoutRequestID);
    if (walletDeposit) {
      if (walletDeposit.status !== 'pending') return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
      if (Number(callback.ResultCode) !== 0) {
        db.prepare("UPDATE wallet_transactions SET status='failed',description=? WHERE id=? AND status='pending'")
          .run(String(callback.ResultDesc || 'M-Pesa deposit was not completed.').slice(0, 250), walletDeposit.id);
        return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
      }
      try {
        const query = await paymentGateway.queryStkPush(walletDeposit.checkout_request_id, walletDeposit.merchant_request_id);
        if (String(query.CheckoutRequestID) !== walletDeposit.checkout_request_id || String(query.ResultCode) !== '0') {
          return res.json({ ResultCode: 0, ResultDesc: 'Payment verification is pending.' });
        }
        const metadata = callback.CallbackMetadata && callback.CallbackMetadata.Item;
        const values = Array.isArray(metadata) ? Object.fromEntries(metadata.map((item) => [item.Name, item.Value])) : {};
        if (Number(values.Amount) !== walletDeposit.amount_kes || typeof values.MpesaReceiptNumber !== 'string' || !values.MpesaReceiptNumber) {
          db.prepare("UPDATE wallet_transactions SET status='review',description=? WHERE id=? AND status='pending'")
            .run('Deposit details did not match M-Pesa; support review is required.', walletDeposit.id);
          return res.json({ ResultCode: 0, ResultDesc: 'Payment requires review.' });
        }
        db.prepare(`
          UPDATE wallet_transactions SET status='completed',receipt=?,description=?,completed_at=datetime('now')
          WHERE id=? AND status='pending'
        `).run(values.MpesaReceiptNumber, 'M-Pesa deposit confirmed.', walletDeposit.id);
      } catch (error) {
        console.error('M-Pesa wallet deposit verification failed; balance remains unchanged:', error.message);
      }
      return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    }
    const sponsorshipPurchase = db.prepare(`
      SELECT * FROM sponsorship_purchases WHERE checkout_request_id=?
    `).get(callback.CheckoutRequestID);
    if (sponsorshipPurchase) {
      if (sponsorshipPurchase.status !== 'pending') return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
      if (Number(callback.ResultCode) !== 0) {
        db.prepare("UPDATE sponsorship_purchases SET status='failed',result_description=? WHERE id=? AND status='pending'")
          .run(String(callback.ResultDesc || 'M-Pesa payment was not completed.').slice(0, 250), sponsorshipPurchase.id);
        return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
      }
      try {
        const query = await paymentGateway.queryStkPush(sponsorshipPurchase.checkout_request_id, sponsorshipPurchase.merchant_request_id);
        if (String(query.CheckoutRequestID) !== sponsorshipPurchase.checkout_request_id || String(query.ResultCode) !== '0') {
          return res.json({ ResultCode: 0, ResultDesc: 'Payment verification is pending.' });
        }
        const metadata = callback.CallbackMetadata && callback.CallbackMetadata.Item;
        const values = Array.isArray(metadata) ? Object.fromEntries(metadata.map((item) => [item.Name, item.Value])) : {};
        if (Number(values.Amount) !== sponsorshipPurchase.amount_kes) {
          db.prepare("UPDATE sponsorship_purchases SET status='review',result_description=? WHERE id=? AND status='pending'")
            .run('Payment details did not match this sponsorship; support review is required.', sponsorshipPurchase.id);
          return res.json({ ResultCode: 0, ResultDesc: 'Payment requires review.' });
        }
        const tierInfo = sponsorshipTiers[sponsorshipPurchase.tier];
        const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
        const endsAt = new Date(beginsAt.getTime() + tierInfo.days * 86400000);
        db.prepare(`
          UPDATE sponsorship_purchases SET status='active',starts_at=?,ends_at=?,result_description=?,paid_at=datetime('now')
          WHERE id=? AND status='pending'
        `).run(beginsAt.toISOString(), endsAt.toISOString(), 'Payment confirmed by M-Pesa.', sponsorshipPurchase.id);
      } catch (error) {
        console.error('M-Pesa sponsorship payment verification failed; sponsorship remains unconfirmed:', error.message);
      }
      return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    }
    const order = db.prepare(`
      SELECT * FROM orders WHERE checkout_request_id = ?
    `).get(callback.CheckoutRequestID);
    if (!order || order.status !== 'pending') return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    if (Number(callback.ResultCode) !== 0) {
      db.prepare('UPDATE orders SET status = ?, result_description = ? WHERE id = ? AND status = ?')
        .run('failed', String(callback.ResultDesc || 'M-Pesa payment was not completed.').slice(0, 250), order.id, 'pending');
      return res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
    }
    try {
      const query = await paymentGateway.queryStkPush(order.checkout_request_id, order.merchant_request_id);
      if (String(query.CheckoutRequestID) !== order.checkout_request_id || String(query.ResultCode) !== '0') {
        return res.json({ ResultCode: 0, ResultDesc: 'Payment verification is pending.' });
      }
      const metadata = callback.CallbackMetadata && callback.CallbackMetadata.Item;
      const values = Array.isArray(metadata) ? Object.fromEntries(metadata.map((item) => [item.Name, item.Value])) : {};
      if (Number(values.Amount) !== order.amount_kes || typeof values.MpesaReceiptNumber !== 'string' || !values.MpesaReceiptNumber) {
        db.prepare('UPDATE orders SET status = ?, result_description = ? WHERE id = ? AND status = ?')
          .run('review', 'Payment details did not match the order; support review is required.', order.id, 'pending');
        return res.json({ ResultCode: 0, ResultDesc: 'Payment requires review.' });
      }
      db.transaction(() => {
        const current = db.prepare("SELECT * FROM orders WHERE id = ? AND status = 'pending'").get(order.id);
        if (!current) return;
        if (current.order_type === 'ticket' && current.event_id) {
          const event = db.prepare('SELECT capacity FROM events WHERE id=?').get(current.event_id);
          if (event.capacity !== null) {
            const sold = db.prepare("SELECT COALESCE(SUM(quantity*admits),0) AS total FROM orders WHERE event_id=? AND order_type='ticket' AND status IN ('paid','confirmed')").get(current.event_id).total;
            if (sold + current.quantity * current.admits > event.capacity) {
              db.prepare('UPDATE orders SET status=?,mpesa_receipt=?,result_description=? WHERE id=?')
                .run('review', values.MpesaReceiptNumber, 'Payment received but capacity was reached; contact support for a refund.', current.id);
              return;
            }
          }
          db.prepare("UPDATE orders SET status='paid',mpesa_receipt=?,result_description=?,paid_at=datetime('now') WHERE id=?")
            .run(values.MpesaReceiptNumber, 'Payment confirmed by M-Pesa.', current.id);
          const insertTicket = db.prepare('INSERT INTO tickets (code,order_id,event_id,ticket_type) VALUES (?,?,?,?)');
          for (let ticket = 0; ticket < current.quantity * current.admits; ticket += 1) {
            insertTicket.run(crypto.randomUUID(), current.id, current.event_id, current.ticket_type);
          }
        } else if (current.order_type === 'ad' && current.ad_booking_id) {
          const booking = db.prepare('SELECT id,days FROM ad_bookings WHERE id=?').get(current.ad_booking_id);
          const beginsAt = new Date(Math.floor(Date.now() / 1000) * 1000);
          const endsAt = new Date(beginsAt.getTime() + booking.days * 86400000);
          db.prepare("UPDATE orders SET status='paid',mpesa_receipt=?,result_description=?,paid_at=datetime('now') WHERE id=?")
            .run(values.MpesaReceiptNumber, 'Payment confirmed by M-Pesa.', current.id);
          db.prepare("UPDATE ad_bookings SET status='active',starts_at=?,ends_at=? WHERE id=?")
            .run(beginsAt.toISOString(), endsAt.toISOString(), booking.id);
        }
      })();
    } catch (error) {
      console.error('M-Pesa payment verification failed; order remains unconfirmed:', error.message);
    }
    if (order.order_type === 'ticket') scheduleTicketEmail(order.id);
    res.json({ ResultCode: 0, ResultDesc: 'Callback accepted.' });
  });

  app.get('/api/tickets/:code/verify', (req, res) => {
    const ticket = db.prepare(`
      SELECT t.code,t.ticket_type AS ticketType,t.checked_in_at AS checkedInAt,
        e.title AS eventTitle,e.starts_at AS startsAt,e.ends_at AS endsAt,e.venue_name AS venueName,e.city,
        o.status AS paymentStatus
      FROM tickets t JOIN events e ON e.id=t.event_id JOIN orders o ON o.id=t.order_id
      WHERE t.code=?
    `).get(req.params.code);
    if (!ticket || !['paid','confirmed'].includes(ticket.paymentStatus)) return res.status(404).json({ error: 'Ticket is invalid.' });
    const { paymentStatus, ...publicTicket } = ticket;
    res.json({ valid: true, ...publicTicket });
  });

  app.post('/api/tickets/admin/:code/check-in', requireAdmin, (req, res) => {
    const ticket = db.prepare('SELECT checked_in_at FROM tickets WHERE code=?').get(req.params.code);
    if (!ticket) return res.status(404).json({ error: 'Ticket not found.' });
    if (ticket.checked_in_at) return res.status(409).json({ error: 'This ticket was already checked in.' });
    db.prepare("UPDATE tickets SET checked_in_at=datetime('now') WHERE code=? AND checked_in_at IS NULL").run(req.params.code);
    res.json({ checkedIn: true });
  });

  app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin.html')));
  app.use('/admin-assets', express.static(path.join(__dirname, '..', 'public'), { index: false }));
  app.get('/admin-assets/:file', (req, res, next) => {
    if (!['admin.js','admin.css'].includes(req.params.file)) return next();
    res.sendFile(path.join(__dirname, '..', 'public', req.params.file));
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE'
          && (req.path.startsWith('/api/ads/admin/hero-slides') || req.path.startsWith('/api/admin/hero-slides'))) {
        return res.status(400).json({ error: 'Hero videos must be 100 MB or smaller.' });
      }
      if (error.code === 'LIMIT_FILE_SIZE' && req.path.startsWith('/api/sponsorships')) {
        return res.status(400).json({ error: 'Billboard videos must be 100 MB or smaller.' });
      }
      return res.status(400).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Event poster must be 10 MB or smaller.' : 'Invalid image upload.' });
    }
    if (error.status === 400) return res.status(400).json({ error: error.message || 'Invalid request.' });
    if (error.status === 413) return res.status(413).json({ error: 'Request body is too large.' });
    if (error && error.status === 404 && error.code === 'ENOENT') return res.status(404).json({ error: 'Uploaded event poster not found.' });
    if (error.message === 'Origin is not allowed.') return res.status(403).json({ error: error.message });
    console.error('Event API error:', error);
    return res.status(500).json({ error: 'The event service could not complete the request.' });
  });
  return app;
}

module.exports = { createApp, initializeAdmin };
