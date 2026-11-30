const PAGES = {
  '/voting': {
    title: 'Vote Now | BLINKS UNITED',
    description: "Help decide BLACKPINK's next streaming target — cast your vote now!",
  },
  '/leaderboard': {
    title: 'Leaderboard | BLINKS UNITED',
    description: 'See how Blinks rank on the BLACKPINK streaming leaderboard — climb the ranks!',
  },
  '/badges': {
    title: 'Badges | BLINKS UNITED',
    description: 'Earn badges for your BLACKPINK streaming milestones.',
  },
  '/feedback': {
    title: 'Feedback | BLINKS UNITED',
    description: 'Share your feedback and help us improve the BLACKPINK streaming hub.',
  },
  '/account': {
    title: 'My Account | BLINKS UNITED',
    description: 'Sign in and link multiple Last.fm or ListenBrainz accounts to combine your BLACKPINK streams into one profile.',
  },
};

// Per-countdown link previews. Keyed by the /countdowns/<slug> deep link so a
// shared link shows that specific countdown's card (title + date + art) instead
// of the generic site preview.
const COUNTDOWNS = {
  // No date in the title or description, deliberately: every other entry here
  // names one because every other release has one. Writing "coming soon" or a
  // guessed month into a link preview is how a date nobody announced ends up
  // quoted back at us from a screenshot. Still true — the distributor's own
  // pre-save page carries releaseDateInfo.date = null.
  // JENNIE's song on Grand Theft Auto VI: The Album. Says where it is and when, and stops.
  // Rockstar never announced her inclusion directly — it came from a leaked
  // tracklist that Billboard and Rolling Stone are reported to have confirmed
  // through sources — so the preview claims the album and the date, which the
  // album's own Spotify listing carries, and nothing about billing or placing.
  // No hour: it lands at midnight in each country, so there is no one time to
  // put in a line that is read by people who never open the page.
  powertrip: {
    title: 'JENNIE — Power Trip, Nov 20, 2026 | Countdown · BLINKS UNITED',
    description: "JENNIE's \u201cPower Trip\u201d is on Grand Theft Auto VI: The Album, out at midnight where you are on Nov 20, 2026. Pre-save the album.",
    // Without this the slug is wired everywhere else and a shared link still
    // comes up bare — a title and a line of text, no picture. Her own photo
    // cropped to 1200x630, not the album sleeve: the sleeve is the game's.
    image: '/og-countdown-powertrip.jpg',
  },
  christmascameearly: {
    title: 'LISA — Christmas Came Early This Year, Dec 3, 2026 | Countdown · BLINKS UNITED',
    // NO HOUR IN THIS LINE, unlike its neighbours, because none was announced:
    // LLOUD said "Out Dec 3rd" and nothing more, lalisaofficial.com carries no
    // countdown, and the lnk.to presave reports only a "source":"fallback"
    // timestamp from before the announcement. The card counts to the reader's
    // own midnight for the same reason. Add the hour here when one exists.
    description: "LISA's 'Christmas Came Early This Year' — out Dec 3, 2026, midnight your time. Pre-save at lisa.lnk.to/christmascameearly.",
    // No `image` yet: the key art is LLOUD's and is not in this repo, so a
    // path here would point at a 404 and the preview would come up bare —
    // worse than falling back to the site card. Add /og-countdown-ccety.jpg
    // with the others once the art is in.
  },
  sunshowers: {
    title: 'JISOO — Sun Showers, Nov 20, 2026 | Countdown · BLINKS UNITED',
    description: "JISOO performs and co-wrote \u201cSun Showers\u201d, an original song for The Angry Birds Movie 3, out Nov 20, 2026 (2PM KST / 12AM EST).",
    image: '/og-countdown-sunshowers.jpg',
  },
  addicted: {
    title: 'JISOO — ADDICTED, Oct 30, 2026 | Countdown · BLINKS UNITED',
    description: "Counting down to JISOO's ADDICTED — Oct 30, 2026 (8AM KST / Oct 29, 7PM EDT). Pre-save at jisoo.lnk.to/addicted.",
    // Without this the slug was wired everywhere else and the shared link
    // still came up bare: a title and a line of text, no picture. Built from
    // jisoo.io's own three plates at the 1200x630 the others use.
    image: '/og-countdown-addicted.jpg',
  },
  // Had a card and a /countdowns/newtrick link in the hub, but no entry here
  // and no matcher line — so sharing it fell back to the generic site preview,
  // silently. Found while adding ADDICTED; a slug needs all three.
  newtrick: {
    title: 'ROSÉ — new trick, Sep 17, 2026 | Countdown · BLINKS UNITED',
    description: "ROSÉ's 'new trick' — world premiere Sep 17, 2026 (7PM EDT / Sep 18, 8AM KST).",
  },
  'jisoo.io': {
    title: 'JISOO — Sep 4, 2026 | Countdown · BLINKS UNITED',
    description: "Counting down to JISOO — Sep 4, 2026 (1PM KST / 12AM EDT). CLICK jisoo.io.",
    image: '/og-countdown-jisoo.jpg',
  },
  'jenn.ie': {
    title: 'JENNIE — Fallen Angel, Aug 28, 2026 | Countdown · BLINKS UNITED',
    description: "Counting down to JENNIE's Fallen Angel EP — Aug 28, 2026 (1PM KST / 12AM EDT).",
    image: '/og-countdown-jennie.jpg',
  },
  'hellosawadika.com': {
    title: 'LISA — New Single, Sep 3, 2026 | Countdown · BLINKS UNITED',
    description: "Counting down to LISA's new single — Sep 3, 2026 (1PM KST / 12AM EDT). Pre-save at lalisaofficial.com.",
    image: '/og-countdown-lisa.jpg',
  },
  'lalisaofficial.com': {
    title: 'LISA — PRESS PLAY EP, Oct 23, 2026 | Countdown · BLINKS UNITED',
    description: "Counting down to LISA's PRESS PLAY EP — Oct 23, 2026 (1PM KST / 12AM EDT). lalisaofficial.com.",
    image: '/og-countdown-pressplay.jpg',
  },
  // No image: there is no official "Someone to Hold" artwork yet, and the
  // film's key art is Netflix's. Without an `image` the page keeps the site's
  // default og:image rather than shipping someone else's. Add one here when a
  // cover exists.
  'steps': {
    title: 'JENNIE — Someone to Hold, Nov 20, 2026 | Countdown · BLINKS UNITED',
    description: "Counting down to JENNIE's “Someone to Hold” — her original song for Netflix's animated film Steps, out Nov 20, 2026 with the film.",
  },
  // The hour is HERE now because it was announced, not inferred: the official
  // premiere card lists 28 countries and all 28 are the same instant. Until
  // then this said none, deliberately — a preview is the half of a shared link
  // people read without clicking, so a guessed time travels further than one
  // on the page.
  // The image is composed rather than screenshotted: the share card's middle
  // is a live countdown, and a frozen "6D 18H" baked into a static preview is
  // wrong by the next day. Rebuilt by hand if the art or the date changes.
  'leavewithme': {
    title: 'LISA — Leave With Me, Nov 18, 2026 | Countdown · BLINKS UNITED',
    description: "LISA's “Leave With Me” is out — it dropped at 00:00 KST on Nov 19, 2026. Her song for the documentary ALWAYS LALISA, which premieres on YouTube Premium three hours later, at one moment worldwide.",
    image: '/og-countdown-leavewithme.jpg',
  },
  // PAST TENSE, and it stays that way. This entry announced "voting closes
  // Sep 25" — title, description and the picture all three — until the middle
  // of November, because a preview is the one part of a page that nothing on
  // screen ever shows you. The card itself in index.html had been switched to
  // "Fan Voting Closed" the day the ballot shut; this had not, and nobody
  // could see the difference without sharing the link to somebody.
  //
  // So every claim here is now a settled one: an award that was held, a
  // ballot that shut, a list of who was nominated, a result. Write nothing in
  // this file that has to be revisited on a date.
  'vmas': {
    title: '2026 VMAs — BLACKPINK, LISA and JISOO × ZAYN | Countdown · BLINKS UNITED',
    description: 'BLACKPINK, LISA and JISOO × ZAYN were nominated at the 2026 VMAs. Fan voting closed Sep 25 — LISA won Best Pop for “Dream”.',
    image: '/og-countdown-vmas.jpg',
  },
};
const COUNTDOWNS_HUB = {
  title: 'Countdowns | BLINKS UNITED',
  description: 'Every BLACKPINK & members release and reveal countdown in one place.',
  image: '/og-countdown-jisoo.jpg',
};

export const config = {
  // Explicit paths — the dotted deep-link slugs (jisoo.io, jenn.ie, …) don't
  // reliably match a `:slug*` wildcard, so list each one so middleware runs.
  matcher: [
    '/voting', '/leaderboard', '/badges', '/feedback', '/account',
    '/countdowns',
    '/countdowns/jisoo.io', '/countdowns/jenn.ie', '/countdowns/hellosawadika.com',
    '/countdowns/lalisaofficial.com', '/countdowns/steps', '/countdowns/vmas',
    '/countdowns/addicted', '/countdowns/newtrick', '/countdowns/sunshowers',
    '/countdowns/leavewithme', '/countdowns/powertrip',
    '/countdowns/christmascameearly',
    // The member-name aliases. The page resolves each to that member's live
    // release and rewrites the address bar to the card's own slug, so these
    // are an entry point rather than a second address for a release — which
    // is why they get the HUB preview (metaFor falls back to it for any slug
    // it does not know) and not a release's own.
    //
    // Giving them the right release's preview would mean teaching middleware
    // which release is current, i.e. a second copy of every release date at
    // the edge. This repo has a standing rule against exactly that, and the
    // rule is why the countdown and its worldwide-times list read one date.
    // A generic preview on the way in is the cheaper mistake: the link still
    // lands on the right card, and the URL the reader then copies is the
    // canonical one with the real preview behind it.
    '/countdowns/jennie', '/countdowns/jisoo', '/countdowns/rose', '/countdowns/lisa',
  ],
};

// Lets the request fall through to the normal Vercel routing (the
// vercel.json rewrite to /index.html), used when there's nothing to
// customize or the origin fetch below fails.
function next() {
  return new Response(null, { headers: { 'x-middleware-next': '1' } });
}

// HTML-escape values injected into meta attributes.
function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Resolve which metadata to use for a request: a plain PAGES entry, the
// /countdowns hub, or a specific /countdowns/<slug> deep link.
function metaFor(pathname) {
  if (pathname === '/countdowns') return COUNTDOWNS_HUB;
  if (pathname.startsWith('/countdowns/')) {
    const slug = decodeURIComponent(pathname.slice('/countdowns/'.length).replace(/\/+$/, '')).toLowerCase();
    return COUNTDOWNS[slug] || COUNTDOWNS_HUB;
  }
  return PAGES[pathname] || null;
}

export default async function middleware(req) {
  const url = new URL(req.url);
  const page = metaFor(url.pathname);
  if (!page) return next();

  try {
    const origin = await fetch(new URL('/index.html', url));
    if (!origin.ok) return next();
    let html = await origin.text();

    const title = esc(page.title);
    const desc = esc(page.description);
    html = html
      .replace(/<title>.*?<\/title>/, `<title>${title}</title>`)
      .replace(/(<meta name="description" content=")[^"]*(")/, `$1${desc}$2`)
      .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${title}$2`)
      .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${desc}$2`)
      .replace(/(<meta property="og:url" content=")[^"]*(")/, `$1${url.origin}${url.pathname}$2`)
      .replace(/(<meta name="twitter:title" content=")[^"]*(")/, `$1${title}$2`)
      .replace(/(<meta name="twitter:description" content=")[^"]*(")/, `$1${desc}$2`);
    if (page.image) {
      const img = `${url.origin}${page.image}`;
      const type = /\.png$/i.test(page.image) ? 'image/png'
                 : /\.webp$/i.test(page.image) ? 'image/webp' : 'image/jpeg';
      // secure_url and type alongside og:image, not instead of it. The page
      // carries only og:image, and several scrapers — WhatsApp among them —
      // look for og:image:secure_url first and treat a bare og:image as a
      // weaker signal. Cheap to state, and it removes one reason a share can
      // come up as plain text while the tag itself is perfectly correct.
      html = html
        .replace(/(<meta property="og:image" content=")[^"]*(")/,
          `$1${img}$2>\n<meta property="og:image:secure_url" content="${img}">\n<meta property="og:image:type" content="${type}"`)
        .replace(/(<meta name="twitter:image" content=")[^"]*(")/, `$1${img}$2`);
    }

    return new Response(html, {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        // Was s-maxage=3600, stale-while-revalidate=86400, and that day-long
        // stale window is a real way for a fixed preview to stay broken: the
        // first request after the hour expires is SERVED the stale copy while
        // the new one is fetched behind it, and a scraper fetches once. So a
        // crawler asking the day after a fix could still be handed the markup
        // from before it. These pages are a title, a line of text and an image
        // URL — there is nothing here worth a day of staleness.
        'cache-control': 's-maxage=300, stale-while-revalidate=60',
      },
    });
  } catch {
    return next();
  }
}
