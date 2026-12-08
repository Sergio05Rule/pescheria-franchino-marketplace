# Pescheria da Franchino — fish pre-ordering

A village fishmonger with two shops takes orders by phone all morning, writes
them on paper and loses some. This replaces the paper, not the phone: the
customer picks the fish on their phone, the owner gets a Telegram message and a
shopping list, and the fish is paid for at the counter as always.

**No account, no online payment, no app to install.** The customer scans a QR
code at the counter or opens a link, chooses from today's board, picks a pickup
day, and gets a 5-character code to quote. That is the whole flow.

**Live (demo mode):**
<https://sergio05rule.github.io/pescheria-franchino-marketplace/>

The catalogue on that page is real — it comes from the shop's Google Sheet — but
**orders go nowhere**, and the site says so on screen. The backend is written and
tested but not deployed yet, and without its anti-bot secret it refuses every
order by design. The owner panel is not published at all: see
[What is left before launch](#what-is-left-before-launch).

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

## Why these pieces

| Piece | Choice | Reason |
|---|---|---|
| Frontend | Static files, no build, no framework | Opens in a browser as-is. Nothing to rebuild, nothing to keep up to date, no supply chain. |
| Catalogue | Public Google Sheet, read in the browser | The owner edits prices from his phone every morning, in a tool he already knows, with no deploy. |
| Orders | Cloudflare Worker | Real CORS, the caller's IP, no cold start, ~100k requests/day free. |
| Storage | Private Google Sheet | Same reason as the catalogue: the owner can fix anything by hand, including fields the panel has no screen for. |
| Notifications | Telegram | A normal Gmail account caps at 100 recipients/day and then starts failing; a bot does not. |
| Anti-bot | Cloudflare Turnstile | The order endpoint is anonymous by construction and cannot carry a password. |

Every environment value — API URL, sheet id, keys, shops, opening hours — lives
in `web/assets/js/config.js` and nowhere else. That is what makes the backend
replaceable in an hour instead of a rewrite.

## Layout

```
web/                     ← the only directory that gets published
├── index.html               customer app
├── admin.html               owner panel (not published while in demo)
├── sw.js                    service worker: offline shell, fresh catalogue
├── catalog.json             fallback catalogue, used when no sheet is configured
├── manifest.webmanifest     installable on a phone
└── assets/
    ├── js/config.js         ← the ONLY place with URLs, keys, shops, hours
    ├── js/app.js            customer app
    ├── js/admin.js          owner panel
    ├── css/                 app.css, admin.css
    └── img/products/        34 SVG illustrations, 64 KB in total
backend/worker/          ← Cloudflare Worker: orders, panel API, Telegram
├── src/index.js             router and business logic
├── src/lib.js               input validation, shared with the panel by mirroring
├── src/sheets.js            Google Sheets access via a service account
├── src/auth.js              PIN → signed session token
├── test/lib.test.mjs        139 checks: npm test
└── wrangler.toml            configuration, NO secrets
backend/DEPLOY.md        ← how to put it online, step by step
tools/                   local server, illustrations, QR code, browser and Worker checks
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

> Prices are **placeholders**. While `priceDemo` is `true` the site shows a red
> bar at the top, so it cannot be published with silently fake prices.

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

## What is left before launch

The frontend is live. These are the steps that make orders actually work —
nothing here is code, it is accounts and keys, and each one is a numbered step
in [backend/DEPLOY.md](backend/DEPLOY.md).

- [ ] **Google service account** and share both sheets with its e-mail, so the
      Worker can write (step 2)
- [ ] **Cloudflare account** and the two Turnstile keys (steps 3 and 6). Without
      `TURNSTILE_SECRET` the Worker refuses every order: that is deliberate, an
      anonymous write endpoint with no gate is an invitation
- [ ] **Choose the admin PIN** and set it as a Worker secret (step 4)
- [ ] **Deploy** the Worker (step 5), then put its URL in `apiUrl` in
      `web/assets/js/config.js` — that single line switches the site out of demo
      mode
- [ ] **Publish the owner panel**: set the `PUBBLICA_ADMIN` variable to `si` in
      the repository settings, only after the PIN is live
- [ ] **Print the QR code** (`web/assets/img/qr.svg`) and scan it from a real
      phone. It is verified by two decoders, but paper and a camera are the test
      that counts
- [ ] **Custom domain** (last, ~€10/year, step 9). Not needed to work: inside a
      QR code nobody reads the address, and in a chat the preview card covers
      it. Needed the day the address has to be said on the phone or printed on a
      van. Hosting stays free — GitHub Pages serves a custom domain with an
      automatic HTTPS certificate — so the domain is the whole cost

The Telegram bot is already working. Product photos and the owner's remaining
pricing decisions are tracked at the bottom of `docs/DECISIONI.md`; neither
blocks launch, because the site ships placeholder prices behind a visible
warning.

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
```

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
