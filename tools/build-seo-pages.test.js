const assert = require('node:assert/strict');
const { test } = require('node:test');
const { landingAnswer } = require('./build-seo-pages');

test('landing answer gives a concise fact-based summary for listed events', () => {
  const answer = landingAnswer({
    events: [{
      slug: 'nairobi-live',
      title: 'Nairobi <Live>',
      startsAt: '2027-01-15T16:00:00.000Z',
      venueName: 'KICC',
      city: 'Nairobi',
      tickets: [{ name: 'Regular', price: 500, currency: 'KES' }]
    }]
  });

  assert.match(answer, /Upcoming events at a glance/);
  assert.match(answer, /event\/nairobi-live\//);
  assert.match(answer, /Nairobi &lt;Live&gt;/);
  assert.match(answer, /KICC, Nairobi/);
  assert.match(answer, /Tickets start at KES 500/);
});

test('landing answer is omitted when a page has no matching events', () => {
  assert.equal(landingAnswer({ events: [] }), '');
});
