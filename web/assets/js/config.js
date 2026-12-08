/* Pescheria da Franchino — single place for every environment value.
 * Keep the Apps Script URL in THIS constant only: if Google ever breaks CORS on
 * web apps (undocumented behaviour, see docs/DECISIONI.md) the migration to a
 * Cloudflare Worker is a one-line change here. */
window.FRANCHINO_CONFIG = {

  /* --- Backend (empty = demo mode: catalogue from catalog.json, orders not sent) --- */

  // Cloudflare Worker endpoint. Writes only (orders + admin); the catalogue is
  // read straight from the public sheet over gviz, without touching this.
  // Not a secret: the customer's browser calls it on every order. What protects
  // it is Turnstile on the order action, the PIN on the admin ones, and
  // ALLOWED_ORIGIN, which refuses any page that is not the shop's.
  apiUrl: 'https://franchino-api.banco-del-pesce.workers.dev',

  // ID of the PUBLIC catalogue spreadsheet, read over gviz (~200ms, no quota).
  // This value is NOT a secret and cannot be one: the customer's browser calls
  // gviz with it, so it is in the page source of every visit. It only ever
  // points at the catalogue — fish names, prices, availability.
  // NEVER put the orders spreadsheet id here: with an id, gviz serves EVERY tab
  // of that file, which would publish customer names and phone numbers.
  catalogSheetId: '13GAgFB15oyp2n0jxjZ5E6W_Cm7RdYbvWZrvYG3quIWU',
  catalogSheetName: 'Catalogo',

  // Cloudflare Turnstile site key (public half). Mandatory in production: the
  // order endpoint is anonymous and cannot carry a password.
  turnstileSiteKey: '0x4AAAAAAGmPYCP_TP30-QAR',

  /* --- Shop --- */

  shop: {
    name: 'da Franchino',
    claim: 'Pesce fresco ogni giorno',
    since: '1963',
    // Used only for the optional "manda riepilogo su WhatsApp" button.
    whatsapp: ''
  },

  /* --- Shops and opening days ---
   * The two shops ALTERNATE by weekday, so the pickup day decides the shop:
   * the customer is never asked to choose one, and an impossible pair like
   * "Grottole on a Monday" cannot be booked. 0=Sunday … 6=Saturday.
   * A weekday missing from every `giorni` list is a closing day. */
  sedi: [
    { id: 'grassano', nome: 'Grassano', giorni: [1, 3, 5], orari: '8:00 - 12:30' },
    { id: 'grottole', nome: 'Grottole', giorni: [2, 4], orari: '8:00 - 12:30' }
  ],

  // Extra one-off closures on top of the weekly rhythm: 'YYYY-MM-DD'.
  chiusureStraordinarie: [],

  // Shown on the home screen.
  ritiroTitolo: '🐟 Ritiro al prossimo giorno di apertura',
  ritiroTesto: 'Ci trovi al banco tutte le mattine dalle 8:00 alle 12:30: ' +
               'ci alterniamo tra i due paesi per esserci sempre 🌊 ' +
               '(sabato e domenica invece ci riposiamo!)',

  // How many opening days ahead a pickup can be booked.
  ritiroGiorniMax: 4,
  // Orders placed after this hour (0-23) can no longer pick TODAY.
  ritiroCutoffOra: 10,

  /* --- Categories: source of truth, they are not expected to change --- */

  categorie: [
    { id: 'pesce',       nome: 'Pesce',             icon: '🐟' },
    { id: 'cefalopodi',  nome: 'Seppie e calamari', icon: '🦑' },
    { id: 'crostacei',   nome: 'Crostacei',         icon: '🦐' },
    { id: 'frutti',      nome: 'Frutti di mare',    icon: '🐚' },
    { id: 'filetti',     nome: 'Filetti e conservati', icon: '🍣' }
  ],

  /* --- Switches --- */

  // Promo bar at the top of the customer site. Shown ONLY when apiUrl is set,
  // so a discount is never advertised while orders go nowhere. Empty = no bar.
  // It is a promise to real customers: keep it true, and clear it when the
  // offer ends.
  // Emptied on 08/12/2026, when apiUrl was switched on. Until then the bar was
  // invisible (it only shows with a live backend), so the discount was never
  // promised to anyone. Now it would be: and the owner has not agreed to a 10%
  // discount — nor confirmed the prices it would apply to. Put the sentence
  // back the day he says yes.
  promo: '',

  // Forces the red "prezzi di esempio" bar regardless of where the catalogue
  // came from. catalog.json carries its own priceDemo flag, but the Google
  // sheet has no such column, so switching to the live sheet would otherwise
  // silently drop the one safeguard against publishing placeholder prices.
  // Set to false only once the owner has confirmed every price.
  prezziProvvisori: true,

  // Hard local kill switch; the server-side one lives in the admin panel.
  ordiniAperti: true,

  // Minimum seconds between two orders from the same browser (light anti-spam).
  rateLimitSeconds: 60
};
