require('dotenv').config();
const { createApp, initializeAdmin } = require('./app');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('JWT_SECRET must contain at least 32 characters.');
  process.exit(1);
}

try {
  initializeAdmin();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const port = Number(process.env.PORT || 4001);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('PORT must be a valid TCP port.');
  process.exit(1);
}

const app = createApp();
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Valor Africa event service listening on port ${port}.`);
  console.log(`Instant event page rebuilds: ${app.locals.seoRebuild && app.locals.seoRebuild.isConfigured() ? 'enabled' : 'disabled until GITHUB_DISPATCH_TOKEN is set (schedule only)'}.`);
  console.log(`M-Pesa checkout: ${require('./payhero').isConfigured() ? 'enabled' : 'disabled until PayHero credentials and HTTPS callback are configured'}.`);
  console.log(`Artist booking deposits: ${app.locals.artistBookingsPaymentsEnabled ? 'enabled' : 'disabled (PayHero unconfigured or ARTIST_BOOKINGS_PAYMENTS_ENABLED=false)'}.`);
  console.log(`Ticket confirmation email: ${require('./ticket-email').isConfigured() ? 'enabled' : 'disabled until Resend credentials and a verified sender are configured'}.`);
  console.log(`Reminder emails: ${require('./reminder-email').isConfigured() ? 'enabled' : 'disabled until Resend credentials and a verified sender are configured'}.`);
  console.log(`Artist booking emails: ${require('./artist-booking-email').isConfigured() ? 'enabled' : 'disabled until Resend credentials and a verified sender are configured'}.`);
});
const ticketEmailRetryTimer = setInterval(() => {
  app.locals.retryPendingTicketEmails().catch((error) => {
    console.error('Could not retry pending ticket confirmation emails:', error);
  });
}, 60 * 1000);
ticketEmailRetryTimer.unref();
app.locals.retryPendingTicketEmails().catch((error) => {
  console.error('Could not retry pending ticket confirmation emails:', error);
});
const reminderEmailTimer = setInterval(() => {
  app.locals.sendDueReminderEmails().catch((error) => {
    console.error('Could not send due reminder emails:', error);
  });
}, 60 * 60 * 1000);
reminderEmailTimer.unref();
app.locals.sendDueReminderEmails().catch((error) => {
  console.error('Could not send due reminder emails:', error);
});
const artistBookingEmailRetryTimer = setInterval(() => {
  app.locals.retryPendingArtistBookingEmails().catch((error) => {
    console.error('Could not retry pending artist booking emails:', error);
  });
}, 60 * 1000);
artistBookingEmailRetryTimer.unref();
app.locals.retryPendingArtistBookingEmails().catch((error) => {
  console.error('Could not retry pending artist booking emails:', error);
});
function purgeOldActivity() {
  try {
    app.locals.purgeOldActivity();
  } catch (error) {
    console.error('Could not purge expired activity analytics:', error);
  }
}
const activityPurgeTimer = setInterval(purgeOldActivity, 24 * 60 * 60 * 1000);
activityPurgeTimer.unref();
purgeOldActivity();

function shutdown(signal) {
  console.log(`${signal} received; closing event service.`);
  clearInterval(ticketEmailRetryTimer);
  clearInterval(reminderEmailTimer);
  clearInterval(artistBookingEmailRetryTimer);
  clearInterval(activityPurgeTimer);
  // Send a waiting event-page rebuild now rather than losing it in the restart.
  const pendingRebuild = app.locals.seoRebuild ? app.locals.seoRebuild.flush().catch(() => {}) : Promise.resolve();
  server.close(() => {
    pendingRebuild.finally(() => {
      require('./db').close();
      process.exit(0);
    });
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
