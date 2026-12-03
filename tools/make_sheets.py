"""Generate the two .xlsx files to import into Google Sheets.

Run once at setup:   python3 -I tools/make_sheets.py

TWO files, never one with two tabs: the customer's browser reads the catalogue
with gviz, which takes the id of the FILE and serves ANY tab of it, so orders
sitting beside the catalogue would make customer names and phone numbers
downloadable by anyone (docs/DECISIONI.md section 2).

Headers must match ORDER_HEAD / CATALOG_HEAD in backend/worker/src/lib.js
exactly. The demo rows carry origine='demo' so they are easy to spot and delete
once real orders arrive.
"""

import json
import os
from datetime import date, datetime, timedelta

import openpyxl
from openpyxl.styles import Alignment, Font, PatternFill

ROOT = os.path.expanduser('~/Desktop/pescheria-franchino')
OUT = os.path.join(ROOT, 'data')

CATALOG_HEAD = ['id', 'nome', 'categoria', 'unita', 'passo', 'minimo',
                'prezzo', 'disponibile', 'preparazioni', 'immagine']
ORDER_HEAD = ['quando', 'codice', 'clientOrderId', 'ritiro', 'nome', 'telefono',
              'sede', 'note', 'articoli', 'totaleStimato', 'stato', 'origine']

# Shop opening days, mirroring config.js: 0=Sunday .. 6=Saturday
SEDI = {1: 'grassano', 3: 'grassano', 5: 'grassano', 2: 'grottole', 4: 'grottole'}

BLU = '013080'


def style_header(ws, head):
    fill = PatternFill('solid', fgColor=BLU)
    for c, h in enumerate(head, 1):
        cell = ws.cell(row=1, column=c, value=h)
        cell.font = Font(bold=True, color='FFFFFF', size=10)
        cell.fill = fill
        cell.alignment = Alignment(vertical='center')
    ws.freeze_panes = 'A2'


def next_open_days(n, start=None):
    """The next n opening days, as (iso_date, sede_id)."""
    d = (start or date.today()) + timedelta(days=1)
    out = []
    while len(out) < n:
        if d.weekday() is not None:
            # date.weekday(): Mon=0..Sun=6 -> convert to JS Sun=0..Sat=6
            js = (d.weekday() + 1) % 7
            if js in SEDI:
                out.append((d.isoformat(), SEDI[js]))
        d += timedelta(days=1)
    return out


def build_catalog():
    seed = json.load(open(os.path.join(ROOT, 'data', 'catalog.seed.json'), encoding='utf-8'))
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = 'Catalogo'
    style_header(ws, CATALOG_HEAD)

    for r, p in enumerate(seed['products'], 2):
        row = [
            p['id'], p['name'], p['cat'], p['unit'],
            p['step'], p['min'],
            '' if p.get('price') is None else p['price'],
            'SI' if p.get('available') else 'NO',
            ','.join(p.get('prep') or []),
            p.get('img') or '',
        ]
        for c, v in enumerate(row, 1):
            ws.cell(row=r, column=c, value=v)

    for col, w in zip('ABCDEFGHIJ', [20, 24, 13, 7, 7, 8, 9, 12, 34, 18]):
        ws.column_dimensions[col].width = w

    path = os.path.join(OUT, 'foglio-A-catalogo.xlsx')
    wb.save(path)
    return path, len(seed['products'])


def build_orders():
    seed = json.load(open(os.path.join(ROOT, 'data', 'catalog.seed.json'), encoding='utf-8'))
    by_id = {p['id']: p for p in seed['products']}

    def art(pid, qta, prep=''):
        p = by_id[pid]
        return {'id': pid, 'nome': p['name'], 'qta': qta, 'unita': p['unit'],
                'prep': prep, 'prezzoUnitario': p.get('price')}

    days = next_open_days(3)
    now = datetime.now().replace(microsecond=0)

    # Demo rows so the panel has something to show on first run. origine='demo'
    # makes them trivial to spot and delete once real orders arrive.
    demo = [
        ('DEMO1', days[0], 'Maria Rossi', '333 1234567', '',
         [art('sogliole', 2, 'Sfilettato'), art('scampi', 1)], 'attivo'),
        ('DEMO2', days[0], 'Giuseppe Lo Bianco', '340 7654321', 'Senza testa per favore',
         [art('alici', 1.5, 'Pulito')], 'attivo'),
        ('DEMO3', days[1], 'Anna Caruso', '347 1112223', '',
         [art('gamberi', 2), art('cozze-spagna', 3)], 'attivo'),
        ('DEMO4', days[1], 'Franco Dessì', '338 9998887', '',
         [art('pesce-spada', 1, 'A tranci')], 'attivo'),
        ('DEMO5', days[2], 'Lucia Mancini', '349 4445556', 'Passo verso le 9',
         [art('calamari', 1.5, 'Pulito'), art('triglie', 1, 'Eviscerato')], 'attivo'),
        ('DEMO6', days[0], 'Rocco Lerose', '331 2223334', '',
         [art('salmone', 1, 'A tranci')], 'archiviato'),
    ]

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = 'Ordini'
    style_header(ws, ORDER_HEAD)

    for r, (cod, (giorno, sede), nome, tel, note, articoli, stato) in enumerate(demo, 2):
        tot = sum((a['prezzoUnitario'] or 0) * a['qta'] for a in articoli)
        row = [now, cod, 'demo-' + cod, giorno, nome, tel, sede, note,
               json.dumps(articoli, ensure_ascii=False), round(tot, 2), stato, 'demo']
        for c, v in enumerate(row, 1):
            cell = ws.cell(row=r, column=c, value=v)
            if c == 1:
                cell.number_format = 'yyyy-mm-dd hh:mm:ss'
            if c == 4:
                cell.alignment = Alignment(horizontal='left')
        ws.cell(row=r, column=10).number_format = '0.00'

    for col, w in zip('ABCDEFGHIJKL', [19, 10, 14, 12, 22, 15, 12, 26, 52, 13, 12, 10]):
        ws.column_dimensions[col].width = w

    path = os.path.join(OUT, 'foglio-B-ordini.xlsx')
    wb.save(path)
    return path, len(demo), days


a, n = build_catalog()
b, m, days = build_orders()
print('Foglio A (PUBBLICO) :', a, '→', n, 'prodotti')
print('Foglio B (PRIVATO)  :', b, '→', m, 'ordini demo')
print('giorni usati:', ', '.join('%s (%s)' % d for d in days))
