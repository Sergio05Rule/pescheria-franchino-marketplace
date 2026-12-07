/* Validation tests. Every case here is a concrete failure scenario a
 * reviewer produced against the previous Apps Script backend: a non-array
 * `articoli` that broke the shopping list for 30 days, a negative quantity
 * that inverted it, JSON truncated mid-token that stored an empty order
 * with a success code, and codes like "234E5" that Sheets turned into
 * 23400000. Run with:  npm test
 */
import { readFileSync } from 'node:fs';
import { cleanItems, itemsJson, isValidDay, makeCode, shopForDay, cleanCustomer, parseItems,
  cleanProduct, cleanPrice, normalizeId, isTrue, findCatalogRow, sameRow, CATALOG_HEAD,
  MAX_ARTICOLI, MAX_QTA, MAX_PREZZO, UNITA, PASSO_DEFAULT }
  from '../src/lib.js';

let pass=0, fail=0;
const t=(nome,cond)=>{ if(cond){pass++;console.log('  ✓',nome);} else {fail++;console.log('  ✗ FALLITO:',nome);} };

console.log('--- articoli non-array (bug #2 del revisore) ---');
t('stringa "x" rifiutata',      cleanItems('x').error);
t('{length:1} rifiutato',       cleanItems({length:1}).error);
t('null rifiutato',             cleanItems(null).error);
t('array vuoto rifiutato',      cleanItems([]).error);
t('[[]] rifiutato',             cleanItems([[]]).error);
t('articolo senza nome rifiutato', cleanItems([{qta:1}]).error);

console.log('--- quantita (bug #3) ---');
t('qta negativa -200 rifiutata', cleanItems([{nome:'Orate',qta:-200}]).error);
t('qta zero rifiutata',          cleanItems([{nome:'Orate',qta:0}]).error);
t('qta 1e9 rifiutata',           cleanItems([{nome:'Orate',qta:1e9}]).error);
t('qta NaN rifiutata',           cleanItems([{nome:'Orate',qta:'abc'}]).error);
t('qta valida accettata',        cleanItems([{nome:'Orate',qta:2.5,unita:'kg'}]).lista?.length===1);

console.log('--- JSON troncato (bug #6) ---');
const grande = Array.from({length:60},(_,i)=>({nome:'Pesce lungo nome '+i,qta:1,unita:'kg',prep:'eviscerato'}));
const r = cleanItems(grande);
t('60 articoli: entro il cap entries', !r.error);
t('cap JSON scatta su lista sovradimensionata', !!itemsJson(Array.from({length:200},(_,i)=>({nome:'x'.repeat(70)+i,qta:1,unita:'kg',prep:'y'.repeat(50)}))).error);
t('60 articoli con nomi lunghi: JSON entro il cap', !itemsJson(cleanItems(Array.from({length:60},(_,i)=>({nome:'Nome pesce molto lungo numero '+i,qta:1,unita:'kg'}))).lista).error);
t('carrello normale accettato', !!itemsJson(cleanItems([{nome:'Alici',qta:1}]).lista).json);

console.log('--- date (bug #5) ---');
t('2026-02-31 rifiutata',  !isValidDay('2026-02-31'));
t('2026-13-01 rifiutata',  !isValidDay('2026-13-01'));
t('0001-01-01 valida come data', isValidDay('0001-01-01'));
t('2026-11-30 valida',     isValidDay('2026-11-30'));
t('stringa vuota rifiutata', !isValidDay(''));

console.log('--- codice ordine (nota revisore: "234E5") ---');
let hasE=false, codici=new Set();
for(let i=0;i<4000;i++){const c=makeCode(); if(c.includes('E'))hasE=true; codici.add(c);}
t('nessun codice contiene E (notazione scientifica)', !hasE);
t('lunghezza sempre 5', [...codici].every(c=>c.length===5));
t('alta entropia', codici.size>3900);

console.log('--- sede derivata dal giorno ---');
const SEDI=[{id:'grassano',nome:'Grassano',giorni:[1,3,5]},{id:'grottole',nome:'Grottole',giorni:[2,4]}];
t('lun 2026-11-30 -> Grassano', shopForDay('2026-11-30',SEDI)?.id==='grassano');
t('mar 2026-12-01 -> Grottole', shopForDay('2026-12-01',SEDI)?.id==='grottole');
t('sab 2026-11-28 -> chiuso',   shopForDay('2026-11-28',SEDI)===null);
t('dom 2026-11-29 -> chiuso',   shopForDay('2026-11-29',SEDI)===null);

console.log('--- parseItems (bug #2, lato lettura) ---');
t('JSON stringa -> array vuoto', Array.isArray(parseItems('"x"')) && parseItems('"x"').length===0);
t('JSON rotto -> array vuoto',   Array.isArray(parseItems('[{"a":')));
t('array valido -> array',       parseItems('[{"nome":"Alici"}]').length===1);

console.log('--- cliente ---');
t('nome corto rifiutato', cleanCustomer({nome:'A',telefono:'3331112223'}).error);
t('telefono corto rifiutato', cleanCustomer({nome:'Mario',telefono:'123'}).error);
t('telefono 20 cifre rifiutato', cleanCustomer({nome:'Mario',telefono:'1'.repeat(20)}).error);
t('valido accettato', cleanCustomer({nome:'Mario Rossi',telefono:'333 1112223'}).nome==='Mario Rossi');

console.log('--- prodotti del catalogo (difetto #10: nessuno rifiutava i negativi) ---');
const prod = (x) => cleanProduct({ id:'orata', nome:'Orata', categoria:'pesce', unita:'kg', ...x });
t('prezzo negativo rifiutato',      !!prod({prezzo:'-5'}).error);
t('prezzo assurdo rifiutato',       !!prod({prezzo:String(MAX_PREZZO+1)}).error);
t('passo zero rifiutato',           !!prod({passo:'0'}).error);
t('passo negativo rifiutato',       !!prod({passo:'-0,5'}).error);
t('minimo negativo rifiutato',      !!prod({minimo:'-1'}).error);
t('id mancante rifiutato',          !!cleanProduct({nome:'Orata'}).error);
t('nome mancante rifiutato',        !!cleanProduct({id:'orata'}).error);
t('prezzo vuoto accettato (del giorno)', prod({prezzo:''}).product.prezzo==='');
t('prezzo testuale conservato',     prod({prezzo:'12,50 €'}).product.prezzo==='12,50 €');
t('prezzo con virgola normalizzato', prod({prezzo:'12,50'}).product.prezzo==='12.5');
t('id normalizzato su "Orata "',    cleanProduct({id:'Orata ',nome:'Orata'}).product.id==='orata');
t('unita "Kg" riconosciuta',        prod({unita:'Kg'}).product.unita==='kg');
t('unita ignota -> kg',             prod({unita:'scatola'}).product.unita==='kg');
t('passo mancante su kg -> 0.5',    prod({passo:'',minimo:''}).product.passo==='0.5');
t('passo mancante su conf -> 1',    prod({unita:'conf',passo:'',minimo:''}).product.passo==='1');
// Difetto #7: mezza confezione di ostriche era ordinabile dal cliente.
t('passo 0,5 su conf arrotondato a 1', prod({unita:'conf',passo:'0,5'}).product.passo==='1');
t('passo 1,2 su pz arrotondato a 2', prod({unita:'pz',passo:'1,2'}).product.passo==='2');
t('passo 0,25 su kg conservato',    prod({passo:'0,25'}).product.passo==='0.25');
t('disponibile "x" -> SI',          prod({disponibile:'x'}).product.disponibile==='SI');
t('disponibile vuoto -> NO',        prod({disponibile:''}).product.disponibile==='NO');
t('preparazioni ripulite',          prod({preparazioni:' intero , , sfilettato '}).product.preparazioni==='intero,sfilettato');
t('normalizeId("Vongole Veraci") -> vongole-veraci', normalizeId('Vongole Veraci')==='vongole-veraci');
t('isTrue("sì")', isTrue('sì') && isTrue('SI') && !isTrue('no'));

/* --- ambiguous rows in the sheet (a reviewer's finding on the fixes) ---
 * Two hand-typed rows that normalise to the same id: taking the first one
 * deleted the complete row and left the empty duplicate behind. */
console.log('--- id duplicati nel foglio ---');
const FOGLIO = [
  ['spigola', 'Spigola'],
  ['orata', 'Orata', 'pesce', 'kg', '0,5', '0,5', '12,50'],
  ['Orata ', 'Orata', 'pesce', 'kg', '', '', ''],
];
t('id unico -> riga giusta', findCatalogRow(FOGLIO, 'spigola').riga === 2);
t('id assente -> riga 0',    findCatalogRow(FOGLIO, 'cozze').riga === 0);
t('id ambiguo rifiutato invece di indovinare', !!findCatalogRow(FOGLIO, 'orata').error);
t('il rifiuto dice quali righe',
  /righe 3, 4/.test(findCatalogRow(FOGLIO, 'orata').error || ''),
  findCatalogRow(FOGLIO, 'orata').error);
t('una sola riga che normalizza -> accettata',
  findCatalogRow([['Vongole Veraci ']], 'vongole-veraci').riga === 2);

/* --- prezzo dalla lista del catalogo ---
 * E' la modifica che il titolare fa ogni mattina, quindi passa per una regola
 * sua: piu' severa di cleanProduct, che gira anche su righe gia' nel foglio. */
console.log('--- prezzo scritto a mano nella lista ---');
t('12,50 -> 12.5',              cleanPrice('12,50').valore === '12.5');
t('12.50 -> 12.5',              cleanPrice('12.50').valore === '12.5');
t('vuoto resta vuoto (prezzo del giorno)', cleanPrice('').valore === '');
t('spazi -> vuoto',             cleanPrice('   ').valore === '');
t('"12,50 €" rifiutato',        !!cleanPrice('12,50 €').error);
t('"ciao" rifiutato',           !!cleanPrice('ciao').error);
t('negativo rifiutato',         !!cleanPrice('-3').error);
t('assurdo rifiutato',          !!cleanPrice(String(MAX_PREZZO + 1)).error);
t('zero accettato (pesce in regalo)', cleanPrice('0').valore === '0');
t('il messaggio dice cosa fare',
  /12,50|del giorno/.test(cleanPrice('ciao').error || ''), cleanPrice('ciao').error);

/* --- lost writes on the product form ---
 * The save rewrites all ten columns and the panel does not poll, so without a
 * comparison a price raised in the sheet at 9:00 was put back to its old
 * value. */
console.log('--- il foglio e\' cambiato sotto la scheda ---');
const RIGA = ['orata', 'Orata', 'pesce', 'kg', '0,5', '0,5', '12,50', 'SI', 'intero', 'orata.svg'];
const comeLetta = {};
CATALOG_HEAD.forEach((h, i) => { comeLetta[h] = RIGA[i]; });
t('riga identica -> si scrive', sameRow(comeLetta, RIGA));
t('spazi attorno non contano', sameRow(comeLetta, RIGA.map((v) => ' ' + v + ' ')));
t('prezzo cambiato nel foglio -> si rifiuta',
  !sameRow(comeLetta, RIGA.map((v, i) => (i === 6 ? '15,00' : v))));
t('preparazioni cambiate -> si rifiuta',
  !sameRow(comeLetta, RIGA.map((v, i) => (i === 8 ? 'intero,sfilettato' : v))));
t('immagine aggiunta a mano -> si rifiuta',
  !sameRow(comeLetta, RIGA.map((v, i) => (i === 9 ? 'orata.webp' : v))));
t('riga sparita -> si rifiuta', !sameRow(comeLetta, undefined));
t('campo in piu\' nel foglio ignorato (solo le 10 colonne contano)',
  sameRow(comeLetta, RIGA.concat(['nota del titolare'])));

/* --- demo/production parity (defect #6) ---
 * The panel cannot import lib.js (no build step, it is a classic script), so it
 * REPEATS its rules. Here both implementations run over the same cases: change a
 * limit on one side only and these checks fail. It is the only guarantee that
 * demo mode refuses what the Worker refuses. */
console.log('--- parita con web/assets/js/admin.js (difetto #6) ---');
const srcAdmin = readFileSync(new URL('../../../web/assets/js/admin.js', import.meta.url), 'utf8');

function estraiFunzione(src, nome) {
  const i = src.indexOf('function ' + nome + '(');
  if (i < 0) throw new Error(`funzione ${nome}() non trovata in admin.js`);
  let d = 0;
  for (let k = src.indexOf('{', i); k < src.length; k++) {
    if (src[k] === '{') d++;
    else if (src[k] === '}' && --d === 0) return src.slice(i, k + 1);
  }
  throw new Error(`fine di ${nome}() non trovata in admin.js`);
}

const bloccoCostanti = /var MAX_ARTICOLI[\s\S]*?PASSO_DEFAULT = \{[^}]*\};/.exec(srcAdmin);
t('blocco costanti trovato in admin.js', !!bloccoCostanti);

const specchio = new Function(`
  'use strict';
  ${bloccoCostanti ? bloccoCostanti[0] : ''}
  ${['numero', 'numeroStretto', 'vero', 'normId', 'validaArticoli', 'validaProdotto',
     'validaPrezzo', 'trovaDemo', 'stessaRiga']
    .map((n) => estraiFunzione(srcAdmin, n)).join('\n')}
  return { validaArticoli: validaArticoli, validaProdotto: validaProdotto,
           validaPrezzo: validaPrezzo, trovaDemo: trovaDemo, stessaRiga: stessaRiga,
           limiti: { MAX_ARTICOLI: MAX_ARTICOLI, MAX_QTA: MAX_QTA, MAX_PREZZO: MAX_PREZZO,
                     UNITA: UNITA, PASSO_DEFAULT: PASSO_DEFAULT, CAMPI: CAMPI } };
`)();

t('MAX_ARTICOLI uguale',  specchio.limiti.MAX_ARTICOLI === MAX_ARTICOLI);
t('MAX_QTA uguale',       specchio.limiti.MAX_QTA === MAX_QTA);
t('MAX_PREZZO uguale',    specchio.limiti.MAX_PREZZO === MAX_PREZZO);
t('UNITA uguali',         specchio.limiti.UNITA.join(',') === UNITA.join(','));
t('CAMPI uguale a CATALOG_HEAD (ordine compreso)',
  specchio.limiti.CAMPI.join(',') === CATALOG_HEAD.join(','),
  specchio.limiti.CAMPI.join(','));
t('PASSO_DEFAULT uguali', JSON.stringify(specchio.limiti.PASSO_DEFAULT) === JSON.stringify(PASSO_DEFAULT));

// The verdict, not the wording: the sentences differ on purpose (the panel talks
// to the owner, the Worker answers an API). What must agree is accept/refuse.
const CASI_ARTICOLI = [
  ['250 kg di cozze',        [{nome:'Cozze',qta:250,unita:'kg'}]],
  ['61 righe',               Array.from({length:61},(_,i)=>({nome:'Pesce '+i,qta:1,unita:'kg'}))],
  ['60 righe',               Array.from({length:60},(_,i)=>({nome:'Pesce '+i,qta:1,unita:'kg'}))],
  ['articolo senza nome',    [{qta:1,unita:'kg'}]],
  ['qta negativa',           [{nome:'Orata',qta:-1}]],
  ['qta zero',               [{nome:'Orata',qta:0}]],
  ['qta non numerica',       [{nome:'Orata',qta:'mezzo chilo'}]],
  ['carrello vuoto',         []],
  ['non-array',              'x'],
  ['ordine normale',         [{nome:'Orata',qta:1.5,unita:'kg'}]],
];
CASI_ARTICOLI.forEach(([nome, articoli]) => {
  const worker = !!cleanItems(articoli).error;
  const panel = !!specchio.validaArticoli(articoli).error;
  t(`articoli "${nome}": stesso verdetto (${worker ? 'rifiutato' : 'accettato'})`, worker === panel);
});

const CASI_PRODOTTI = [
  ['prezzo negativo',   {id:'orata',nome:'Orata',prezzo:'-5'}],
  ['prezzo assurdo',    {id:'orata',nome:'Orata',prezzo:'999999'}],
  ['passo zero',        {id:'orata',nome:'Orata',passo:'0'}],
  ['passo negativo',    {id:'orata',nome:'Orata',passo:'-0,5'}],
  ['senza nome',        {id:'orata'}],
  ['senza id',          {nome:'Orata'}],
  ['conf con passo 0,5',{id:'ostriche',nome:'Ostriche',unita:'conf',passo:'0,5',minimo:'0,5'}],
  ['unita "Kg"',        {id:'orata',nome:'Orata',unita:'Kg'}],
  ['unita ignota',      {id:'orata',nome:'Orata',unita:'scatola'}],
  ['prezzo testuale',   {id:'orata',nome:'Orata',prezzo:'12,50 €'}],
  ['id da ripulire',    {id:'Vongole Veraci ',nome:'Vongole',categoria:'molluschi'}],
  ['prodotto normale',  {id:'orata',nome:'Orata',categoria:'pesce',unita:'kg',prezzo:'12,5',
                         passo:'0,5',minimo:'0,5',disponibile:'SI',preparazioni:'intero'}],
];
CASI_PRODOTTI.forEach(([nome, p]) => {
  const w = cleanProduct(p);
  const a = specchio.validaProdotto(p);
  t(`prodotto "${nome}": stesso verdetto (${w.error ? 'rifiutato' : 'accettato'})`,
    !!w.error === !!a.error);
  if (!w.error && !a.error) {
    t(`prodotto "${nome}": stesso risultato`,
      JSON.stringify(w.product) === JSON.stringify(a.product));
  }
});

// Resolving an id: demo mode must refuse an ambiguity just as the Worker does.
const CASI_RIGHE = [
  ['id unico',   'spigola'],
  ['id assente', 'cozze'],
  ['id ambiguo', 'orata'],
];
CASI_RIGHE.forEach(([nome, id]) => {
  const w = findCatalogRow(FOGLIO, id);
  const a = specchio.trovaDemo({ catalog: FOGLIO.map((r) => ({ id: r[0] })) }, id);
  t(`risoluzione "${nome}": stesso verdetto`, !!w.error === !!a.error);
  if (!w.error && !a.error) {
    t(`risoluzione "${nome}": stessa riga`, w.riga === (a.i < 0 ? 0 : a.i + 2));
  }
});

// Row comparison: demo mode must reach the same verdict as the Worker. The
// Worker compares an object against a sheet row, demo compares two objects.
const comeOggetto = (riga) => {
  const o = {};
  CATALOG_HEAD.forEach((h, i) => { o[h] = riga[i]; });
  return o;
};
const CASI_RIGA = [
  ['identica',            RIGA],
  ['spazi attorno',       RIGA.map((v) => ' ' + v + ' ')],
  ['prezzo cambiato',     RIGA.map((v, i) => (i === 6 ? '15,00' : v))],
  ['disponibilita cambiata', RIGA.map((v, i) => (i === 7 ? 'NO' : v))],
];
CASI_RIGA.forEach(([nome, riga]) => {
  t(`confronto riga "${nome}": stesso verdetto`,
    sameRow(comeLetta, riga) === specchio.stessaRiga(comeLetta, comeOggetto(riga)));
});

// Prezzo: stesso verdetto e stesso valore scritto nel foglio.
const CASI_PREZZO = ['12,50', '12.50', '', '   ', '12,50 €', 'ciao', '-3', '0',
                     String(MAX_PREZZO + 1), '9999'];
CASI_PREZZO.forEach((caso) => {
  const w = cleanPrice(caso);
  const a = specchio.validaPrezzo(caso);
  t(`prezzo ${JSON.stringify(caso)}: stesso verdetto`, !!w.error === !!a.error);
  if (!w.error && !a.error) {
    t(`prezzo ${JSON.stringify(caso)}: stesso valore`, w.valore === a.valore);
  }
});

console.log(`\n${pass} passati, ${fail} falliti`);
process.exit(fail?1:0);
