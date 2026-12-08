# Pescheria da Franchino — fish pre-ordering

A village fishmonger with two shops takes orders by phone all morning, writes
them on paper and loses some. This replaces the paper, not the phone: the
customer picks the fish on their phone, the owner gets a Telegram message and a
shopping list, and the fish is paid for at the counter as always.

**No account, no online payment, no app to install.** The customer scans a QR
code at the counter or opens a link, chooses from today's board, picks a pickup
day, and gets a 5-character code to quote. That is the whole flow.

**Live:** <https://sergio05rule.github.io/pescheria-franchino-marketplace/>

Working end to end since 8 December 2026: an order placed from a phone reaches
the private sheet, the owner gets the Telegram message, and he archives it from
the panel. The catalogue, the prices and the photographs on that page are the
real ones.

One thing is still deliberately unfinished: the **prices are placeholders** and
the site says so in a red bar at the top, because the owner has not confirmed
them yet. See [What is left](#what-is-left).

## How it works

**For the customer.** One page, five screens: home, the board, the basket,
checkout, confirmation. The catalogue is read straight from a public Google
Sheet over `gviz` (~400 ms, no quota, no backend involved), so prices and
availability are whatever the owner typed into the sheet that morning. The
pickup day decides which of the two shops serves it — Grassano on Monday,
Wednesday and Friday, Grottole on Tuesday and Thursday — so the customer is
never asked to choose a shop, and an impossible pair cannot be booked. Orders
are POSTed to a Cloudflare Worker, which validates them, appends a row to a
private sheet and sends a Telegram message to the shop.

**For the owner.** A separate page behind a PIN: today's orders, a shopping list
that adds up quantities per fish for the next three days, the catalogue, a form
to register a counter order, and a switch that closes bookings. Everything he
changes lands in the same sheet he already edits by hand.

Prices are editable **straight from the catalogue list** — one field per row,
one tap to save — because that is the job he does every morning before opening,
on a phone, and four taps per fish through a product sheet is not a routine
anyone keeps up. Each save writes that one cell and nothing else, so it cannot
put back the nine other columns as they were when the page was opened.

**Offline.** A service worker keeps the shell and the pictures on the phone, so
the site opens where the signal does not. The catalogue is always fetched from
the network first; when only a cached copy is available the page says so, because
prices are retyped every morning and a stale price shown as current would be the
one lie that matters.

`config.js` is fetched from the network first too, and that one was learned the
hard way. It is the file that says whether a backend exists, which is to say
*where an order goes*: served from cache after the backend was switched on, the
app ran in demo and answered a real customer with an order code that looked
exactly like a real one while nothing had been sent. A `?v=` cache buster cannot
save you there, because the service worker matches with `ignoreSearch` — see the
comment at that branch in `sw.js`.

## Why these pieces

| Piece | Choice | Reason |
|---|---|---|
| Frontend | Static files, no build, no framework | Opens in a browser as-is. Nothing to rebuild, nothing to keep up to date, no supply chain. |
| Catalogue | Public Google Sheet, read in the browser | The owner edits prices from his phone every morning, in a tool he already knows, with no deploy. |
| Orders | Cloudflare Worker | Real CORS, the caller's IP, no cold start, ~100k requests/day free. |
| Storage | Private Google Sheet | Same reason as the catalogue: the owner can fix anything by hand, including fields the panel has no screen for. |
| Notifications | Telegram | A normal Gmail account caps at 100 recipients/day and then starts failing; a bot does not. |
| Anti-bot | Cloudflare Turnstile | The order endpoint is anonymous by construction and cannot carry a password. |
| Rate limiting | Workers Rate Limiting bindings | Atomic. The first version counted PIN attempts in KV, which cannot do it: read-modify-write is not atomic, reads come from a 60-second cache that cannot be lowered, and writes to one key are capped at about one per second — so hammering the endpoint stopped the attempts from being counted at all. |

Every environment value — API URL, sheet id, keys, shops, opening hours — lives
in `web/assets/js/config.js` and nowhere else. That is what makes the backend
replaceable in an hour instead of a rewrite.

## Layout

```
web/                     ← the only directory that gets published
├── index.html               customer app
├── admin.html               owner panel, PIN-gated, noindex
├── sw.js                    service worker: offline shell, fresh catalogue
├── catalog.json             fallback catalogue, used when no sheet is configured
├── manifest.webmanifest     installable on a phone
└── assets/
    ├── js/config.js         ← the ONLY place with URLs, keys, shops, hours
    ├── js/app.js            customer app
    ├── js/admin.js          owner panel
    ├── css/                 app.css, admin.css
    └── img/products/        34 photos (webp + jpg, 600px) + 34 SVG fallbacks
backend/worker/          ← Cloudflare Worker: orders, panel API, Telegram
├── src/index.js             router and business logic
├── src/lib.js               input validation, shared with the panel by mirroring
├── src/sheets.js            Google Sheets access via a service account
├── src/auth.js              PIN → signed session token
├── test/lib.test.mjs        139 checks: npm test
└── wrangler.toml            configuration, NO secrets
backend/DEPLOY.md        ← how to put it online, step by step
tools/                   local server, photo pipeline, QR code, and every check below
docs/DECISIONI.md        ← read before touching the architecture
```

UI copy is Italian because the customers are; code and comments are English.

## Catalogue

34 products derived from the owner's sales list, with duplicates and typos
normalised (`Pescatrice 109/250` → `100/250`, `Polipo`/`Polpo`,
`Triglia`/`Triglie`, `Datterino`/`Cozze datterina`).

| Category | Products |
|---|---|
| 🐟 Fish | 16 |
| 🦑 Squid and cuttlefish | 5 |
| 🦐 Shellfish | 3 |
| 🐚 Seafood | 6 |
| 🍣 Fillets and preserved | 4 |

Units: 24 by the kilo (step 0.5), 4 by the piece, 6 by the box.

> Prices are **placeholders**. While `prezziProvvisori` is `true` the site shows
> a red bar at the top, so it cannot be published with silently fake prices.

One photograph per product, 600px, WebP with a JPEG fallback in a `<picture>`.
600 is not a round number: the layout is 480px wide with no media queries and
the grid is two fixed columns, so a photo renders at about 170px and 600 covers
that on a triple-density screen. Crushed ice is all high-frequency detail and
compresses badly — 800px came out at 279KB per file, 9.3MB for the set — so the
size was measured rather than assumed: 63KB on average in WebP against 124KB in
JPEG, 2.1MB for the whole catalogue, about 380KB for the six cards of the first
screen. `tools/prepara-foto.py` regenerates all of it from the originals, which
stay out of the repo.

Behind every photo are two more fallbacks: the SVG illustration of the same
name, and the category emoji last. Inside a `<picture>` the browser does not try
the next source on a 404 — it chooses by supported type, not by existence — so
the WebP `<source>` is removed before falling back. The illustrations are what
the site shows the day the owner adds a fish from the panel without having
photographed it.

## Order handling, and what bounds it

Orders are the only write path, so that is where the limits live. The caps are
generous for a village fishmonger — the point of the table is that the decision
to move off this architecture comes from a number, not from a feeling.

| Resource | Free cap | Use at 150 orders/day | Headroom |
|---|---|---|---|
| Worker requests | 100,000/day | ~1,500 | **66×** |
| CPU per request | 10 ms | ~2 ms (network wait does not count) | 5× |
| Sheets writes | ~300 requests/min | ~1/min | **300×** |
| Catalogue reads (`gviz`) | not metered | — | ∞ |
| GitHub Pages bandwidth | 100 GB/month | ~2 GB | 50× |

What the Worker does to keep orders sane, all of it tested:

- **Idempotency key per order.** The write can land while the response is lost;
  a retry then returns the first code instead of booking twice.
- **Caps per day and per phone number** (300 and 5 by default): bounds the damage
  of anything that gets past the anti-bot gate.
- **A per-IP rate limit on the order endpoint**, 6 a minute. Every order reads
  the whole orders sheet *before* the anti-bot gate — idempotency has to come
  first, or the check is unreachable in exactly the case it exists for — so
  without this a stranger with `curl` could burn the shop's Google quota. This
  limiter fails open on purpose, unlike the one on the PIN: losing quota is
  recoverable, refusing every order of the morning is not.
- **Every field validated server-side**: quantities positive and bounded, dates
  real calendar days, the shop re-derived from the day, the cart rejected rather
  than truncated if it is too big.
- **30-day retention sweep** every night: names and phone numbers do not pile up.

Thresholds that would mean changing the storage, not just the plan:

| Signal | Threshold | What to do |
|---|---|---|
| Orders/day | > 500 | move orders to a database: the panel reads every row on each open |
| Rows in the orders sheet | > 5,000 | same; the 30-day retention normally prevents it |
| Simultaneous orders | > 20/s | a database, for transactional idempotency (below) |
| Products in the catalogue | > 300 | cache the catalogue CSV on the Worker |
| Requests/day | > 80,000 | Workers Paid, $5/month |

**The one defect this architecture cannot close:** the duplicate check reads the
sheet and then writes, so two *simultaneous* retries of the same order can both
pass it. The window is a few hundred milliseconds and Sheets' append keeps them
on separate rows, but the real guarantee is a `UNIQUE` constraint in a database.
At 50–150 orders a day this is a theoretical concern; it is written down so that
it is a known cost rather than a surprise.

## Guarding the owner panel

`admin.html` is published, so its login page is reachable by anyone. There is no
data in it — an empty form with `noindex`, and every byte it shows comes from
the Worker behind the PIN. Behind the PIN are the names and phone numbers of the
last thirty days of orders, so what guards it is worth stating in numbers.

The PIN is eight digits: 10⁸ combinations. Two atomic limiters stand in front of
it, 5 attempts a minute per address and 20 a minute in total, plus the old
lockout at 8 wrong attempts per quarter of an hour in KV, which converges now
that bursts are capped. The global cap is the one that matters, because it is
the only one a botnet does not bypass — and neither does a single machine with
an IPv6 /64, where 2⁶⁴ source addresses make a per-IP limit decorative. At 20 a
minute the whole space takes roughly 9,500 years. The owner gets a Telegram
message when the global cap trips, at most hourly.

Without those bindings the login **refuses** rather than serving an unlimited
one. That is checked by a dedicated instance in `check-worker.sh`.

## What is left

Everything technical is done and verified in production. What remains is human
input, and the one piece of it that blocks launch is the prices.

- [ ] **Prices, from the owner.** Until he confirms them the red bar stays up,
      and it should. Look at `orata 4.50 €/pz` and `spigola 5.00 €/pz` first:
      those are placeholders and they are low for a 30 cm fish
- [ ] **Preparations per product** (whole, gutted, filleted), from the owner
- [ ] **The promo bar.** It is empty on purpose: it used to read "10% off if you
      order here", which was invisible while the backend was off and would have
      become a promise to real customers the moment it was switched on. The
      owner has agreed to no discount
- [ ] **Print the QR code** (`web/assets/img/qr.svg`) and scan it from a real
      phone. It is verified by two decoders, but paper and a camera are the test
      that counts
- [ ] **Custom domain** (last, ~€10/year, step 9 of DEPLOY.md). Not needed to
      work: inside a QR code nobody reads the address, and in a chat the preview
      card covers it. Needed the day the address has to be said on the phone or
      printed on a van. Hosting stays free — GitHub Pages serves a custom domain
      with an automatic HTTPS certificate — so the domain is the whole cost

One thing that is now possible and was not before: a **load test**. With the
Worker live, the point where this breaks can be measured — how many orders a
minute the sheet takes before Google starts refusing — instead of estimated
from the table above.

## Running it locally

```bash
./tools/serve.sh            # http://127.0.0.1:8777, this computer only
./tools/serve.sh --lan      # also on the local network, prints the phone URL
```

`--lan` only on a network you trust: anyone on the same Wi-Fi can reach it.

## Verifying it

```bash
cd backend/worker && npm test   # 139 checks: validation, demo/production parity
./tools/check-browser.sh        # 104 checks driving real Chrome
./tools/check-worker.sh         # 46 checks against the Worker running in workerd
./tools/check-qr.sh             # decodes the QR with Chrome's own reader

# Needs the real service account key, so it runs once, before the first deploy:
python3 -I tools/check-sheets.py <key.json>   # 8 checks against Google Sheets

./tools/check-segreti.sh        # before every commit: no secret in the repo
./tools/check-admin-prod.sh     # 22 checks against the DEPLOYED Worker, after each deploy
```

`check-admin-prod.sh` exercises every write the owner makes — price,
availability, add/modify/delete a product, a counter order with a double submit,
archive, the bookings switch — against the live Worker and the real sheets, and
restores the starting state. It ends by comparing the row it touched against
the snapshot it took first, so a failed restore is a failed test. It exists
because the other suites prove the logic but never see the whole round trip:
panel, Worker, service account, right cell of the right sheet. The catalogue
sheet shared read-only instead of Editor is the easiest mistake to make here,
and the site keeps working perfectly while the owner cannot change a price.

`check-segreti.sh` is not ceremony. Writing a note about how the owner's PIN
must stay a string, with the real PIN on screen, put the real PIN into a comment
in `admin.html` — the one file that gets published. `.gitignore` cannot catch
that: the file is tracked, and should be. The script searches every value from
the out-of-repo secrets file in both the working tree and the whole git history,
because deleting the line only fixes the first.

The browser suite is not decoration: it covers a lost connection in the middle
of every write, a hung request, an expired token, a double tap on the register
button, and a sheet filled in by hand. Those failures live in the browser and
cannot be reached from a unit test.

`check-worker.sh` runs the Worker in workerd — Cloudflare's own runtime — bound
to loopback, with KV and the rate limiting bindings emulated, so the login, the
brute-force limiter, a forged session token, the CORS refusal and the bookings
kill switch are all checked before anything is deployed. It needs no account and
publishes nothing. It starts three instances, because one process cannot answer
all three questions: one with the limits raised out of the way to exercise the
logic, one with the production limits to measure the defence (30 logins **in
parallel**, which is the shape a sequential loop cannot see), and one with the
rate limiting bindings removed, to prove the login fails closed without them.

## Cost

Zero. GitHub Pages, Google Sheets, Cloudflare Workers, Turnstile and the
Telegram bot all stay inside their free tiers. The only optional expense is a
custom domain (~€10/year), unnecessary here: the address is inside a QR code,
where nobody reads it.
