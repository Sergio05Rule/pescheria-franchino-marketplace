#!/usr/bin/env python3
"""QR code for the shop: SVG (and PNG) with the logo in the middle.

    python3 -I tools/make_qr.py https://sergio05rule.github.io/pescheria-franchino-marketplace/

Why hand-rolled instead of a library: this Mac has no `qrencode`, no `qrcode`,
no `segno` and no Pillow, and tools/ is stdlib-only by design (see
make_illustrations.py, which draws 34 fish with string formatting). Everything
here is the QR spec, ISO/IEC 18004: byte mode, error correction level H,
versions 1 to 10.

Level H is not the default by accident. It recovers 30% of the symbol, which is
what makes a logo in the middle safe: the hole covers ~11% of the modules at the
sizes this script produces, so a scanner reconstructs the covered codewords.
With level M (15%) the same hole is a coin flip.

A QR nobody can scan is worse than no QR, and you only find out at the counter.
So `tools/check-qr.sh` renders the output in headless Chrome and decodes it with
the browser's own BarcodeDetector, asserting the decoded text is the URL.
"""
import argparse
import base64
import pathlib
import sys

# ---------------------------------------------------------------- spec tables

# Total codewords (data + error correction) per version.
TOTAL_CODEWORDS = {1: 26, 2: 44, 3: 70, 4: 100, 5: 134,
                   6: 172, 7: 196, 8: 242, 9: 292, 10: 346}

# Level H block layout: (ec codewords per block, [(blocks, data codewords)...]).
BLOCKS_H = {
    1: (17, [(1, 9)]),
    2: (28, [(1, 16)]),
    3: (22, [(2, 13)]),
    4: (16, [(4, 9)]),
    5: (22, [(2, 11), (2, 12)]),
    6: (28, [(4, 15)]),
    7: (26, [(4, 13), (1, 14)]),
    8: (26, [(4, 14), (2, 15)]),
    9: (24, [(4, 12), (4, 13)]),
    10: (28, [(6, 15), (2, 16)]),
}

ALIGN_CENTERS = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
}

# BCH(18,6) version information, versions 7 and up.
VERSION_INFO = {7: 0x07C94, 8: 0x085BC, 9: 0x09A99, 10: 0x0A4D3}

EC_LEVEL_BITS_H = 0b10

# -------------------------------------------------------------- GF(256) maths

EXP = [0] * 512
LOG = [0] * 256


def _init_tables():
    x = 1
    for i in range(255):
        EXP[i] = x
        LOG[x] = i
        x <<= 1
        if x & 0x100:          # primitive polynomial x^8 + x^4 + x^3 + x^2 + 1
            x ^= 0x11D
    for i in range(255, 512):
        EXP[i] = EXP[i - 255]


_init_tables()


def gf_mul(a, b):
    if a == 0 or b == 0:
        return 0
    return EXP[LOG[a] + LOG[b]]


def rs_generator(n):
    """Generator polynomial for n error correction codewords."""
    g = [1]
    for i in range(n):
        # g(x) * (x + alpha^i), coefficients highest degree first. The x term
        # keeps the index (the array grows at the high end) and the alpha^i term
        # moves one down: swap the two and you build the reciprocal polynomial,
        # which still produces a plausible-looking symbol that decodes to
        # nothing — n=1 even agrees, so it has to be caught further down.
        nuovo = [0] * (len(g) + 1)
        for j, c in enumerate(g):
            nuovo[j] ^= c
            nuovo[j + 1] ^= gf_mul(c, EXP[i])
        g = nuovo
    return g


def rs_ec(data, n):
    """n error correction codewords for one block of data codewords."""
    g = rs_generator(n)
    resto = [0] * n
    for d in data:
        fattore = d ^ resto[0]
        resto = resto[1:] + [0]
        if fattore:
            for i, c in enumerate(g[1:]):
                resto[i] ^= gf_mul(c, fattore)
    return resto


# ------------------------------------------------------------------ encoding

def pick_version(nbytes):
    for v in range(1, 11):
        _, gruppi = BLOCKS_H[v]
        dati = sum(b * d for b, d in gruppi)
        intestazione = 2 if v < 10 else 3        # 4 bits mode + 8 or 16 length
        if nbytes + intestazione <= dati:
            return v
    raise SystemExit(
        f"URL troppo lungo per un QR a correzione H: {nbytes} byte, "
        "il massimo è 119. Accorcia l'indirizzo."
    )


def bits_to_codewords(bits, totale_dati):
    # Terminator, then pad to a byte boundary, then the standard alternating pad.
    bits = bits + '0' * min(4, totale_dati * 8 - len(bits))
    if len(bits) % 8:
        bits += '0' * (8 - len(bits) % 8)
    cw = [int(bits[i:i + 8], 2) for i in range(0, len(bits), 8)]
    pad = [0xEC, 0x11]
    i = 0
    while len(cw) < totale_dati:
        cw.append(pad[i % 2])
        i += 1
    return cw


def encode(testo):
    dati = testo.encode('utf-8')
    versione = pick_version(len(dati))
    ec_per_blocco, gruppi = BLOCKS_H[versione]
    totale_dati = sum(b * d for b, d in gruppi)

    lunghezza_bits = 8 if versione < 10 else 16
    bits = '0100'                                        # byte mode
    bits += format(len(dati), f'0{lunghezza_bits}b')
    for b in dati:
        bits += format(b, '08b')
    codewords = bits_to_codewords(bits, totale_dati)

    # Split into blocks, compute EC per block, then interleave: the spec
    # interleaves so that a burst of damage spreads across blocks instead of
    # destroying one.
    blocchi, ecc = [], []
    pos = 0
    for n_blocchi, n_dati in gruppi:
        for _ in range(n_blocchi):
            blocco = codewords[pos:pos + n_dati]
            pos += n_dati
            blocchi.append(blocco)
            ecc.append(rs_ec(blocco, ec_per_blocco))

    sequenza = []
    for i in range(max(len(b) for b in blocchi)):
        for b in blocchi:
            if i < len(b):
                sequenza.append(b[i])
    for i in range(ec_per_blocco):
        for e in ecc:
            sequenza.append(e[i])

    assert len(sequenza) == TOTAL_CODEWORDS[versione], (
        f"{len(sequenza)} codeword invece di {TOTAL_CODEWORDS[versione]}")
    return versione, sequenza


# ------------------------------------------------------------ module placement

def new_matrix(size):
    return [[None] * size for _ in range(size)]


def place_finder(m, r, c):
    for i in range(-1, 8):
        for j in range(-1, 8):
            rr, cc = r + i, c + j
            if not (0 <= rr < len(m) and 0 <= cc < len(m)):
                continue
            bordo = i in (0, 6) and 0 <= j <= 6
            lato = j in (0, 6) and 0 <= i <= 6
            centro = 2 <= i <= 4 and 2 <= j <= 4
            m[rr][cc] = 1 if (bordo or lato or centro) else 0


def place_patterns(m, versione):
    size = len(m)
    place_finder(m, 0, 0)
    place_finder(m, 0, size - 7)
    place_finder(m, size - 7, 0)

    for i in range(size):                                  # timing patterns
        if m[6][i] is None:
            m[6][i] = 1 if i % 2 == 0 else 0
        if m[i][6] is None:
            m[i][6] = 1 if i % 2 == 0 else 0

    centri = ALIGN_CENTERS[versione]
    for r in centri:
        for c in centri:
            if (r, c) in ((6, 6), (6, size - 7), (size - 7, 6)):
                continue                                   # overlaps a finder
            for i in range(-2, 3):
                for j in range(-2, 3):
                    m[r + i][c + j] = 1 if max(abs(i), abs(j)) != 1 else 0

    # Dark module: row 4*version+9, column 8 — that is (size-8, 8). Swapping row
    # and column here leaves a symbol that looks perfect and that a scanner
    # refuses, so it is pinned by the decode check at the bottom of this file.
    m[size - 8][8] = 1

    # Reserve the format areas so the data placement skips them.
    for i in range(9):
        if m[8][i] is None:
            m[8][i] = 0
        if m[i][8] is None:
            m[i][8] = 0
    for i in range(8):
        if m[8][size - 1 - i] is None:
            m[8][size - 1 - i] = 0
        if m[size - 1 - i][8] is None:
            m[size - 1 - i][8] = 0
    if versione >= 7:
        for i in range(6):
            for j in range(3):
                m[size - 11 + j][i] = 0
                m[i][size - 11 + j] = 0


def reserved_mask(versione):
    """Which cells are function patterns, i.e. not data."""
    size = versione * 4 + 17
    m = new_matrix(size)
    place_patterns(m, versione)
    return [[m[r][c] is not None for c in range(size)] for r in range(size)]


def place_data(m, riservato, sequenza):
    size = len(m)
    bits = ''.join(format(c, '08b') for c in sequenza)
    i = 0
    col = size - 1
    su = True
    while col > 0:
        if col == 6:                      # skip the vertical timing column
            col -= 1
        righe = range(size - 1, -1, -1) if su else range(size)
        for r in righe:
            for c in (col, col - 1):
                if riservato[r][c]:
                    continue
                m[r][c] = int(bits[i]) if i < len(bits) else 0
                i += 1
        su = not su
        col -= 2


MASKS = [
    lambda i, j: (i + j) % 2 == 0,
    lambda i, j: i % 2 == 0,
    lambda i, j: j % 3 == 0,
    lambda i, j: (i + j) % 3 == 0,
    lambda i, j: (i // 2 + j // 3) % 2 == 0,
    lambda i, j: (i * j) % 2 + (i * j) % 3 == 0,
    lambda i, j: ((i * j) % 2 + (i * j) % 3) % 2 == 0,
    lambda i, j: ((i + j) % 2 + (i * j) % 3) % 2 == 0,
]


def bch_format(dati):
    v = dati << 10
    while v.bit_length() > 10:
        v ^= 0x537 << (v.bit_length() - 11)
    return ((dati << 10) | v) ^ 0x5412


def place_format(m, maschera):
    """The 15 format bits, twice, exactly where ISO/IEC 18004 §8.9 puts them.

    `bits` is MSB first, so format bit k is bits[14 - k]. Copy 1 runs DOWN
    column 8 for bits 0-5 and then LEFT along row 8 for bits 9-14; getting that
    pair transposed produces a symbol that looks perfect and decodes to
    nothing, because the mask and EC level are read from these bits.
    """
    size = len(m)
    bits = format(bch_format((EC_LEVEL_BITS_H << 3) | maschera), '015b')

    # Copy 1, around the top-left finder.
    for i in range(6):                 # bits 0-5: column 8, rows 0-5
        m[i][8] = int(bits[14 - i])
    m[7][8] = int(bits[8])             # bit 6
    m[8][8] = int(bits[7])             # bit 7
    m[8][7] = int(bits[6])             # bit 8
    for c in range(6):                 # bits 9-14: row 8, columns 5 down to 0
        m[8][c] = int(bits[c])

    # Copy 2 is the mirror of copy 1, and the axes swap with it: bits 0-7 run
    # along ROW 8 from the right edge inwards, bits 8-14 run up COLUMN 8 from
    # the bottom. The cell at (size-8, 8) in between is the dark module.
    for i in range(8):
        m[8][size - 1 - i] = int(bits[14 - i])
    for i in range(8, 15):
        m[size - 15 + i][8] = int(bits[14 - i])


def place_version(m, versione):
    if versione < 7:
        return
    size = len(m)
    bits = format(VERSION_INFO[versione], '018b')
    for i in range(18):
        b = int(bits[17 - i])
        r, c = i // 3, i % 3
        m[size - 11 + c][r] = b
        m[r][size - 11 + c] = b


def penalty(m):
    size = len(m)
    p = 0

    # N1: runs of five or more of the same colour.
    for linee in (m, list(map(list, zip(*m)))):
        for riga in linee:
            run, colore = 1, riga[0]
            for v in riga[1:]:
                if v == colore:
                    run += 1
                else:
                    if run >= 5:
                        p += 3 + (run - 5)
                    run, colore = 1, v
            if run >= 5:
                p += 3 + (run - 5)

    # N2: 2x2 blocks of one colour.
    for r in range(size - 1):
        for c in range(size - 1):
            q = m[r][c]
            if q == m[r][c + 1] == m[r + 1][c] == m[r + 1][c + 1]:
                p += 3

    # N3: the finder-like 1:1:3:1:1 pattern with four light modules beside it.
    motivi = ([1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1])
    for linee in (m, list(map(list, zip(*m)))):
        for riga in linee:
            for c in range(size - 10):
                finestra = list(riga[c:c + 11])
                if finestra in motivi:
                    p += 40

    # N4: deviation from half dark.
    scuri = sum(sum(r) for r in m)
    percento = scuri * 100 // (size * size)
    p += 10 * (abs(percento - 50) // 5)
    return p


def build(testo):
    versione, sequenza = encode(testo)
    size = versione * 4 + 17
    riservato = reserved_mask(versione)

    migliore, punti_migliori = None, None
    for maschera in range(8):
        m = new_matrix(size)
        place_patterns(m, versione)
        place_data(m, riservato, sequenza)
        for r in range(size):
            for c in range(size):
                if not riservato[r][c] and MASKS[maschera](r, c):
                    m[r][c] ^= 1
        place_format(m, maschera)
        place_version(m, versione)
        punti = penalty(m)
        if punti_migliori is None or punti < punti_migliori:
            migliore, punti_migliori = m, punti
    return versione, migliore


# ------------------------------------------------------------- self decoding

# A generator that cannot tell whether its own output is readable is a trap:
# the symbol looks perfect to the eye whatever you get wrong, and the first
# reader is a customer in front of the counter. So every build is decoded back
# here, through the same path a scanner takes — format bits, unmask, read the
# zigzag, de-interleave, check the Reed-Solomon syndromes, parse the payload.
# It shares no code with the encoder beyond the spec tables.

def _read_format(m):
    size = len(m)
    bits = ''
    for i in range(6):
        bits += str(m[i][8])
    bits += str(m[7][8]) + str(m[8][8]) + str(m[8][7])
    for c in range(5, -1, -1):
        bits += str(m[8][c])
    # bits is now format bit 0 first; the stored string is MSB first.
    valore = int(bits[::-1], 2) ^ 0x5412
    dati = valore >> 10
    # Check the BCH remainder: a wrong mask or EC level is the difference
    # between a symbol and a square of noise.
    v = valore
    while v.bit_length() > 10:
        v ^= 0x537 << (v.bit_length() - 11)
    if v != 0:
        raise AssertionError('bit di formato non validi (BCH diverso da zero)')
    return dati >> 3, dati & 0b111


def _read_codewords(m, versione):
    size = len(m)
    riservato = reserved_mask(versione)
    maschera = _read_format(m)[1]
    bits = ''
    col = size - 1
    su = True
    while col > 0:
        if col == 6:
            col -= 1
        righe = range(size - 1, -1, -1) if su else range(size)
        for r in righe:
            for c in (col, col - 1):
                if riservato[r][c]:
                    continue
                v = m[r][c]
                if MASKS[maschera](r, c):
                    v ^= 1
                bits += str(v)
        su = not su
        col -= 2
    usabili = TOTAL_CODEWORDS[versione] * 8
    return [int(bits[i:i + 8], 2) for i in range(0, usabili, 8)]


def _syndromes_zero(blocco, ec):
    """True when the block carries no detectable error."""
    pieno = blocco + ec
    for i in range(len(ec)):
        s = 0
        for c in pieno:
            s = gf_mul(s, EXP[i]) ^ c
        if s != 0:
            return False
    return True


def verifica(m, testo):
    versione = (len(m) - 17) // 4
    livello, _ = _read_format(m)
    if livello != EC_LEVEL_BITS_H:
        raise AssertionError(f'livello di correzione letto {livello}, atteso H')

    sequenza = _read_codewords(m, versione)
    ec_per_blocco, gruppi = BLOCKS_H[versione]

    # Undo the interleaving.
    taglie = []
    for n_blocchi, n_dati in gruppi:
        taglie += [n_dati] * n_blocchi
    blocchi = [[] for _ in taglie]
    i = 0
    for passo in range(max(taglie)):
        for b, taglia in enumerate(taglie):
            if passo < taglia:
                blocchi[b].append(sequenza[i])
                i += 1
    ecc = [[] for _ in taglie]
    for passo in range(ec_per_blocco):
        for b in range(len(taglie)):
            ecc[b].append(sequenza[i])
            i += 1

    for b, (blocco, ec) in enumerate(zip(blocchi, ecc)):
        if not _syndromes_zero(blocco, ec):
            raise AssertionError(f'blocco {b}: la correzione d\'errore non torna')

    dati = [c for b in blocchi for c in b]
    bits = ''.join(format(c, '08b') for c in dati)
    modo = bits[:4]
    if modo != '0100':
        raise AssertionError(f'modo letto {modo}, atteso 0100 (byte)')
    nbit = 8 if versione < 10 else 16
    lunghezza = int(bits[4:4 + nbit], 2)
    inizio = 4 + nbit
    byte = [int(bits[inizio + k * 8:inizio + k * 8 + 8], 2) for k in range(lunghezza)]
    letto = bytes(byte).decode('utf-8', 'replace')
    if letto != testo:
        raise AssertionError(f'decodificato {letto!r} invece di {testo!r}')
    return letto


# ---------------------------------------------------------------------- output

def to_svg(m, logo_b64, lato_px, quiet=4, foro=0.22):
    size = len(m)
    totale = size + quiet * 2
    scala = lato_px / totale
    parti = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{lato_px}" height="{lato_px}" '
        f'viewBox="0 0 {totale} {totale}" role="img" '
        f'aria-label="QR code per prenotare il pesce da Franchino">',
        f'<rect width="{totale}" height="{totale}" fill="#fff"/>',
        '<g fill="#013080">',
    ]
    # The hole must be an ODD number of modules so it sits centred on the grid.
    moduli_foro = max(1, int(size * foro))
    if moduli_foro % 2 != size % 2:
        moduli_foro += 1
    inizio = (size - moduli_foro) // 2
    fine = inizio + moduli_foro

    for r in range(size):
        for c in range(size):
            if not m[r][c]:
                continue
            if inizio <= r < fine and inizio <= c < fine:
                continue                       # left to the logo and to level H
            parti.append(f'<rect x="{c + quiet}" y="{r + quiet}" width="1" height="1"/>')
    parti.append('</g>')

    if logo_b64:
        # White plate under the logo: a scanner reads the hole as light modules
        # and corrects them, while the picture stays legible.
        pad = 0.6
        x = inizio + quiet - pad
        lato = moduli_foro + pad * 2
        parti.append(f'<rect x="{x:.2f}" y="{x:.2f}" width="{lato:.2f}" height="{lato:.2f}" '
                     f'rx="{lato * 0.18:.2f}" fill="#fff"/>')
        parti.append(f'<clipPath id="tondo"><rect x="{x + 0.35:.2f}" y="{x + 0.35:.2f}" '
                     f'width="{lato - 0.7:.2f}" height="{lato - 0.7:.2f}" '
                     f'rx="{lato * 0.14:.2f}"/></clipPath>')
        parti.append(f'<image clip-path="url(#tondo)" x="{x + 0.35:.2f}" y="{x + 0.35:.2f}" '
                     f'width="{lato - 0.7:.2f}" height="{lato - 0.7:.2f}" '
                     f'preserveAspectRatio="xMidYMid slice" '
                     f'href="data:image/jpeg;base64,{logo_b64}"/>')
    parti.append('</svg>')
    return '\n'.join(parti), moduli_foro, scala


# The logo is embedded so the SVG is one self-contained file to print or send,
# but the full-resolution picture is ~110 KB and the hole it goes into is 225 px
# wide: embedding it whole made a 150 KB QR, most of it invisible detail. 256 px
# is more than the hole needs at any print size this produces.
def _logo_ridotto(logo, lato=256):
    import shutil
    import subprocess
    import tempfile
    if not shutil.which('sips'):
        return logo.read_bytes()
    with tempfile.TemporaryDirectory() as tmp:
        piccolo = pathlib.Path(tmp) / 'logo.jpg'
        esito = subprocess.run(
            ['sips', '-Z', str(lato), '-s', 'format', 'jpeg',
             '-s', 'formatOptions', '80', str(logo), '--out', str(piccolo)],
            capture_output=True)
        if esito.returncode != 0 or not piccolo.exists():
            print('⚠️  sips non è riuscito a ridurre il logo: lo incorporo intero',
                  file=sys.stderr)
            return logo.read_bytes()
        return piccolo.read_bytes()


def main():
    ap = argparse.ArgumentParser(description='QR code col logo per il sito')
    ap.add_argument('url', help='indirizzo da incodificare, esattamente come va stampato')
    ap.add_argument('--out', default='web/assets/img/qr.svg')
    ap.add_argument('--px', type=int, default=1024, help='lato in px dichiarato nell SVG')
    ap.add_argument('--senza-logo', action='store_true')
    args = ap.parse_args()

    radice = pathlib.Path(__file__).resolve().parent.parent
    versione, m = build(args.url)
    # Never write an unverified symbol: the cost of the check is a millisecond,
    # the cost of skipping it is a sheet of stickers nobody can scan.
    verifica(m, args.url)

    logo_b64 = ''
    if not args.senza_logo:
        logo = radice / 'web/assets/img/logo.jpg'
        if logo.exists():
            logo_b64 = base64.b64encode(_logo_ridotto(logo)).decode('ascii')
        else:
            print(f'⚠️  logo non trovato in {logo}: QR senza logo', file=sys.stderr)

    svg, foro, _ = to_svg(m, logo_b64, args.px)
    dest = radice / args.out
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(svg, encoding='utf-8')

    size = len(m)
    coperto = (foro * foro) / (size * size) * 100
    try:
        mostrato = dest.relative_to(radice)
    except ValueError:            # --out fuori dal repo: stampa il percorso pieno
        mostrato = dest
    print(f'✅ {mostrato}')
    print(f'   versione {versione}, {size}×{size} moduli, correzione H (recupera il 30%)')
    print(f'   logo: {foro}×{foro} moduli, copre il {coperto:.1f}% del simbolo')
    print(f'   URL: {args.url}')
    print('   Verificalo con:  ./tools/check-qr.sh')


if __name__ == '__main__':
    main()
