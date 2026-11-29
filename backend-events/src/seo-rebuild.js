// Asks GitHub Actions to rebuild the pre-rendered event pages (tools/build-seo-pages.js via
// .github/workflows/update-events-sitemap.yml) soon after an event is published, edited or
// removed. GitHub's own hourly schedule is best-effort and often runs only every 8–15 hours,
// so without this a new event could take half a day to reach /nairobi-events/ and the sitemap.
//
// Needs GITHUB_DISPATCH_TOKEN: a fine-grained token limited to this repository with
// "Actions: Read and write" only. Without it, requests are skipped and the schedule remains.
// Changes are batched: one rebuild runs DEBOUNCE_MS after the last change.

const DEFAULT_REPO = 'valorafricabrand-svg/brand';
const WORKFLOW_FILE = 'update-events-sitemap.yml';
const DEBOUNCE_MS = 2 * 60 * 1000;

function createSeoRebuild({ token = process.env.GITHUB_DISPATCH_TOKEN || '', repo = process.env.GITHUB_DISPATCH_REPO || DEFAULT_REPO, delayMs = DEBOUNCE_MS, fetchImpl = (...args) => fetch(...args) } = {}) {
  let timer = null;

  async function dispatch() {
    timer = null;
    try {
      const response = await fetchImpl(`https://api.github.com/repos/${repo}/actions/workflows/${WORKFLOW_FILE}/dispatches`, {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'valor-events-api'
        },
        body: JSON.stringify({ ref: 'main' }),
        signal: AbortSignal.timeout(15000)
      });
      if (response.status !== 204) {
        const text = await response.text().catch(() => '');
        console.error(`Event page rebuild request was refused by GitHub (HTTP ${response.status}): ${text.slice(0, 200)}`);
      }
    } catch (error) {
      console.error('Could not request an event page rebuild:', error.message);
    }
  }

  return {
    isConfigured: () => Boolean(token),
    // Call after any change that affects public event listings.
    request() {
      if (!token) return false;
      if (timer) clearTimeout(timer);
      timer = setTimeout(dispatch, delayMs);
      if (typeof timer.unref === 'function') timer.unref();
      return true;
    },
    // For shutdown and tests: send a pending request now (or drop it).
    async flush() {
      if (!timer) return;
      clearTimeout(timer);
      await dispatch();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
    }
  };
}

module.exports = { createSeoRebuild };
