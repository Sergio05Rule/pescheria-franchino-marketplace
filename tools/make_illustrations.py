"""Draw the product illustrations as SVG, one per catalogue id.

Stand-in for photography: a coherent drawn set reads better on a catalogue than
mismatched stock photos, carries no licence or branding risk, and costs about
2 KB per product instead of 90 KB. Replace any of these with a real photo by
dropping it into tools/photos.sh — that writes .webp, which wins over .svg.

Shapes are grouped by body type and reused across products, varying hue and
proportion, because a fishmonger's customer recognises "a flatfish" long before
it recognises a species. Run:  python3 -I tools/make_illustrations.py
"""
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
DEST = os.path.join(ROOT, "web", "assets", "img", "products")

# Brand blue #013080, coral #e8552f, card tint #e7eefb (see app.css).
PALETTES = {
    "pesce":      dict(bg="#e7eefb", dark="#3f6192", body="#7e9cc4", light="#b9cde6", fin="#5b7cab"),
    "cefalopodi": dict(bg="#f4ece9", dark="#9c6a5d", body="#c99383", light="#e5c3b6", fin="#b07b6b"),
    "crostacei":  dict(bg="#fdeee7", dark="#b8461f", body="#e8703f", light="#f4a983", fin="#cf5a2c"),
    "frutti":     dict(bg="#e9eef5", dark="#2d3c55", body="#4e6280", light="#8fa3bf", fin="#3d5070"),
    "filetti":    dict(bg="#fbefe9", dark="#c2603c", body="#e89070", light="#f6c3ac", fin="#d47650"),
}

W = 600


def frame(p, extra=""):
    """Card background: flat tint plus a soft pool of light under the subject."""
    return (f'<rect width="{W}" height="{W}" fill="{p["bg"]}"/>'
            f'<ellipse cx="300" cy="432" rx="208" ry="40" fill="#fff" opacity=".45"/>'
            + extra)


def eye(cx, cy, r, p):
    return (f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="#fff" opacity=".92"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{r*0.62:.1f}" fill="{p["dark"]}"/>'
            f'<circle cx="{cx - r*0.22:.1f}" cy="{cy - r*0.24:.1f}" r="{r*0.2:.1f}" fill="#fff"/>')


# --------------------------------------------------------------- body types

def fish(p, squat=1.0, stripes=0, spots=0, slim=False):
    """Side-on fish, head to the right. `squat` deepens the body."""
    d = 105 * squat
    top, bot = 300 - d, 300 + d
    body = (f'M 150,300 C 172,{top + 18:.0f} 252,{top - 12:.0f} 342,{top + 4:.0f} '
            f'C 422,{top + 22:.0f} 470,255 487,300 '
            f'C 470,345 422,{bot - 22:.0f} 342,{bot - 4:.0f} '
            f'C 252,{bot + 12:.0f} 172,{bot - 18:.0f} 150,300 Z')
    belly = (f'M 160,310 C 200,{bot - 6:.0f} 270,{bot + 6:.0f} 350,{bot - 10:.0f} '
             f'C 420,{bot - 28:.0f} 465,335 483,306 C 440,330 300,352 160,310 Z')
    tail = (f'M 156,300 C 128,286 104,262 74,{300 - d * 0.92:.0f} '
            f'C 96,300 96,300 74,{300 + d * 0.92:.0f} C 104,338 128,314 156,300 Z')
    dorsal = (f'M 244,{top + 6:.0f} C 272,{top - 52:.0f} 330,{top - 60:.0f} 366,{top - 34:.0f} '
              f'C 330,{top - 22:.0f} 282,{top - 6:.0f} 262,{top + 10:.0f} Z')
    pect = (f'M 368,{300 + d * 0.32:.0f} C 398,{300 + d * 0.62:.0f} 404,{300 + d * 0.92:.0f} '
            f'392,{300 + d * 1.02:.0f} C 372,{300 + d * 0.78:.0f} 362,{300 + d * 0.5:.0f} '
            f'358,{300 + d * 0.36:.0f} Z')
    gill = f'M 404,{300 - d * 0.58:.0f} C 388,255 388,345 404,{300 + d * 0.58:.0f}'

    marks = ""
    for i in range(stripes):
        x = 250 + i * 38
        marks += (f'<path d="M {x},{top + 26 + i * 4:.0f} C {x + 10},300 {x + 10},300 '
                  f'{x},{bot - 26 - i * 4:.0f}" stroke="{p["dark"]}" stroke-width="7" '
                  f'fill="none" opacity=".3" stroke-linecap="round"/>')
    for i in range(spots):
        import math
        a = 0.7 + i * 1.9
        cx, cy = 300 + math.cos(a) * 95, 290 + math.sin(a) * 52
        marks += f'<circle cx="{cx:.0f}" cy="{cy:.0f}" r="{9 - i}" fill="{p["dark"]}" opacity=".26"/>'

    return (f'<path d="{tail}" fill="{p["fin"]}"/>'
            f'<path d="{dorsal}" fill="{p["fin"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="{belly}" fill="{p["light"]}" opacity=".75"/>'
            + marks +
            f'<path d="{pect}" fill="{p["fin"]}" opacity=".9"/>'
            f'<path d="{gill}" stroke="{p["dark"]}" stroke-width="6" fill="none" opacity=".35"/>'
            + eye(438, 282, 17, p))


def flatfish(p):
    """Sole seen from above: narrow oval, a fin fringe all round, tail at the
    bottom, and both eyes on the same side of the head — which is the thing
    that makes a flatfish read as a flatfish."""
    fringe = ('M 300,72 C 372,92 416,190 416,300 C 416,410 372,486 300,506 '
              'C 228,486 184,410 184,300 C 184,190 228,92 300,72 Z')
    body = ('M 300,98 C 362,116 398,198 398,300 C 398,402 362,468 300,484 '
            'C 238,468 202,402 202,300 C 202,198 238,116 300,98 Z')
    return (f'<path d="M 300,470 C 332,492 352,524 348,552 C 330,534 312,524 300,520 '
            f'C 288,524 270,534 252,552 C 248,524 268,492 300,470 Z" fill="{p["fin"]}"/>'
            f'<path d="{fringe}" fill="{p["fin"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="M 300,98 C 362,116 398,198 398,300 C 398,402 362,468 300,484 Z" '
            f'fill="{p["dark"]}" opacity=".14"/>'
            f'<path d="M 300,116 C 300,190 300,410 300,470" stroke="{p["dark"]}" '
            f'stroke-width="5" opacity=".3" fill="none"/>'
            + "".join(
                f'<path d="M 300,{y} C 346,{y - 6} 376,{y + 6} 392,{y + 4}" '
                f'stroke="{p["dark"]}" stroke-width="4" fill="none" opacity=".2"/>'
                f'<path d="M 300,{y} C 254,{y - 6} 224,{y + 6} 208,{y + 4}" '
                f'stroke="{p["dark"]}" stroke-width="4" fill="none" opacity=".2"/>'
                for y in range(190, 440, 36))
            + "".join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{p["dark"]}" opacity=".2"/>'
                      for cx, cy, r in [(262, 250, 13), (344, 316, 11), (272, 388, 12),
                                        (338, 200, 9), (300, 436, 8)])
            + eye(330, 150, 15, p) + eye(330, 194, 13, p))


def ray(p):
    body = ('M 300,120 C 370,140 430,210 486,330 C 430,352 370,340 326,352 '
            'L 312,470 L 288,470 L 274,352 C 230,340 170,352 114,330 '
            'C 170,210 230,140 300,120 Z')
    return (f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="M 300,120 C 370,140 430,210 486,330 C 430,352 370,340 326,352 Z" '
            f'fill="{p["dark"]}" opacity=".14"/>'
            f'<path d="M 300,150 C 300,230 300,300 300,348" stroke="{p["dark"]}" '
            f'stroke-width="6" fill="none" opacity=".3"/>'
            + eye(272, 182, 12, p) + eye(328, 182, 12, p))


def bighead(p):
    """Big blunt head at the right tapering to a small tail: hake. The mouth is
    an open wedge, which is what carries the character."""
    body = ('M 494,286 C 494,206 442,152 368,150 C 288,148 220,194 188,262 '
            'C 172,284 160,292 142,296 C 160,306 172,316 188,338 '
            'C 220,400 288,440 368,438 C 442,436 494,382 494,302 Z')
    return (f'<path d="M 148,296 C 112,276 88,250 64,212 C 86,266 86,330 64,388 '
            f'C 88,350 112,324 148,304 Z" fill="{p["fin"]}"/>'
            f'<path d="M 252,196 C 282,146 334,132 370,142 C 330,158 288,178 268,198 Z" '
            f'fill="{p["fin"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="M 188,338 C 220,400 288,440 368,438 C 442,436 494,382 494,302 '
            f'C 440,368 300,386 188,338 Z" fill="{p["light"]}" opacity=".72"/>'
            f'<path d="M 494,292 C 462,300 430,318 410,344 C 446,344 476,330 494,312 Z" '
            f'fill="{p["dark"]}" opacity=".5"/>'
            f'<path d="M 418,186 C 392,240 392,360 418,404" stroke="{p["dark"]}" '
            f'stroke-width="8" fill="none" opacity=".28"/>'
            f'<path d="M 372,352 C 404,374 412,404 402,420 C 380,400 364,372 360,358 Z" '
            f'fill="{p["fin"]}" opacity=".9"/>'
            + eye(452, 248, 21, p))


def monkfish(p):
    """Monkfish: head nearly as wide as the body is long, enormous mouth,
    stubby tail. Nothing else in the catalogue looks like it."""
    body = ('M 300,150 C 410,150 486,206 486,274 C 486,320 452,352 404,366 '
            'C 388,420 356,452 300,452 C 244,452 212,420 196,366 '
            'C 148,352 114,320 114,274 C 114,206 190,150 300,150 Z')
    return (f'<path d="M 300,440 C 338,452 362,486 358,516 C 338,496 320,486 300,482 '
            f'C 280,486 262,496 242,516 C 238,486 262,452 300,440 Z" fill="{p["fin"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="M 300,150 C 410,150 486,206 486,274 C 486,320 452,352 404,366 '
            f'C 420,320 400,214 300,166 Z" fill="{p["dark"]}" opacity=".14"/>'
            f'<path d="M 128,286 C 190,336 410,336 472,286 C 440,322 360,340 300,340 '
            f'C 240,340 160,322 128,286 Z" fill="{p["dark"]}" opacity=".55"/>'
            + "".join(f'<path d="M {168 + k * 44},300 L {176 + k * 44},322" '
                      f'stroke="#fff" stroke-width="7" opacity=".55" '
                      f'stroke-linecap="round"/>' for k in range(7))
            + "".join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{p["dark"]}" opacity=".2"/>'
                      for cx, cy, r in [(206, 214, 15), (392, 220, 13), (300, 192, 10),
                                        (250, 398, 11), (352, 404, 9)])
            + eye(240, 236, 20, p) + eye(360, 236, 20, p))


def billfish(p):
    body = ('M 430,300 C 430,238 386,196 322,192 C 254,188 190,226 164,278 '
            'C 186,290 186,310 164,322 C 190,374 254,412 322,408 '
            'C 386,404 430,362 430,300 Z')
    return (f'<path d="M 158,290 C 124,272 100,250 76,216 C 96,268 96,332 76,384 '
            f'C 100,350 124,328 158,310 Z" fill="{p["fin"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="M 428,292 L 560,282 L 562,298 L 428,308 Z" fill="{p["dark"]}"/>'
            f'<path d="M 300,196 C 326,146 364,136 392,148 C 362,164 330,184 316,196 Z" '
            f'fill="{p["fin"]}"/>'
            f'<path d="M 190,322 C 230,370 300,400 322,404 C 386,400 430,360 430,300 '
            f'C 400,344 280,360 190,322 Z" fill="{p["light"]}" opacity=".7"/>'
            + eye(396, 268, 16, p))


def tuna(p):
    body = ('M 170,300 C 196,214 268,176 348,186 C 428,196 478,248 492,300 '
            'C 478,352 428,404 348,414 C 268,424 196,386 170,300 Z')
    return (f'<path d="M 176,300 C 142,282 118,256 92,214 C 112,268 112,332 92,386 '
            f'C 118,344 142,318 176,300 Z" fill="{p["dark"]}"/>'
            f'<path d="M 262,184 C 288,132 334,120 366,132 C 332,150 296,172 282,186 Z" '
            f'fill="{p["dark"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="M 182,310 C 240,384 300,412 348,414 C 428,404 478,352 492,300 '
            f'C 452,348 300,372 182,310 Z" fill="{p["light"]}" opacity=".8"/>'
            f'<path d="M 352,344 C 384,364 392,392 382,406 C 362,388 348,362 344,350 Z" '
            f'fill="{p["fin"]}"/>'
            + eye(442, 282, 17, p))


ARMS = [
    "M 248,316 C 206,356 164,378 124,368",
    "M 266,322 C 238,376 196,416 156,432",
    "M 284,326 C 272,386 250,438 224,474",
    "M 300,328 C 304,388 298,442 290,484",
    "M 316,326 C 328,386 350,438 376,474",
    "M 334,322 C 362,376 404,416 444,432",
    "M 352,316 C 394,356 436,378 476,368",
    "M 300,326 C 318,372 332,404 356,422",
]


def octopus(p):
    """Domed mantle, eyes bulging at the sides, eight curling arms underneath."""
    arms = "".join(f'<path d="{d}" stroke="{p["fin"]}" stroke-width="30" fill="none" '
                   f'stroke-linecap="round"/>' for d in ARMS)
    suckers = "".join(f'<path d="{d}" stroke="{p["light"]}" stroke-width="8" fill="none" '
                      f'stroke-linecap="round" stroke-dasharray="2 15" opacity=".8"/>'
                      for d in ARMS)
    return (arms + suckers +
            f'<path d="M 300,104 C 378,104 428,160 428,224 C 428,268 410,300 380,318 '
            f'L 220,318 C 190,300 172,268 172,224 C 172,160 222,104 300,104 Z" '
            f'fill="{p["body"]}"/>'
            f'<circle cx="214" cy="250" r="44" fill="{p["body"]}"/>'
            f'<circle cx="386" cy="250" r="44" fill="{p["body"]}"/>'
            f'<path d="M 300,104 C 378,104 428,160 428,224 C 428,268 410,300 380,318 '
            f'L 330,318 C 384,280 396,180 344,116 Z" fill="{p["dark"]}" opacity=".15"/>'
            + "".join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{p["light"]}" opacity=".55"/>'
                      for cx, cy, r in [(258, 160, 16), (308, 138, 11), (354, 166, 13),
                                        (286, 196, 9)])
            + eye(214, 248, 19, p) + eye(386, 248, 19, p))


def cuttlefish(p):
    """Broad mantle inside a fin skirt that runs the whole way round, zebra
    stripes on the back, short tentacles at the front. The skirt is what tells
    a cuttlefish from a squid at a glance."""
    skirt = ('M 300,92 C 398,92 458,174 458,284 C 458,384 392,442 300,442 '
             'C 208,442 142,384 142,284 C 142,174 202,92 300,92 Z')
    body = ('M 300,118 C 384,118 432,190 432,284 C 432,370 376,418 300,418 '
            'C 224,418 168,370 168,284 C 168,190 216,118 300,118 Z')
    tent = "".join(f'<path d="M {x},410 C {x - 5},452 {x + 7},474 {x + 1},498 '
                   f'C {x - 17},472 {x - 23},442 {x - 15},412 Z" fill="{p["fin"]}"/>'
                   for x in (246, 278, 310, 342, 374))
    return (tent +
            f'<path d="{skirt}" fill="{p["fin"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            + "".join(f'<path d="M 196,{y} C 252,{y - 16} 348,{y - 16} 404,{y}" '
                      f'stroke="{p["dark"]}" stroke-width="9" fill="none" opacity=".22" '
                      f'stroke-linecap="round"/>' for y in range(168, 360, 36))
            # Eyes sit high and wide on the mantle, not low and together: a
            # cuttlefish with two eyes side by side at the bottom reads as a face.
            + f'<path d="M 168,300 C 146,300 140,328 156,344 C 166,330 168,316 168,300 Z" '
              f'fill="{p["fin"]}"/>'
            f'<path d="M 432,300 C 454,300 460,328 444,344 C 434,330 432,316 432,300 Z" '
            f'fill="{p["fin"]}"/>'
            + eye(206, 306, 23, p) + eye(394, 306, 23, p))


def squid(p):
    """Long pointed mantle, twin fins at the tip, arms plus two longer
    tentacles at the front. Fills the frame: the earlier version read as a
    shuttlecock because it was too narrow."""
    tent = "".join(f'<path d="M {x},418 C {x - 6},464 {x + 8},492 {x + 2},520 '
                   f'C {x - 20},490 {x - 26},456 {x - 18},420 Z" fill="{p["fin"]}"/>'
                   for x in (252, 288, 324, 360))
    long_tent = ('<path d="M 236,412 C 198,470 162,502 128,516 C 158,486 190,446 '
                 '214,408 Z" fill="%s"/>'
                 '<path d="M 376,412 C 414,470 450,502 484,516 C 454,486 422,446 '
                 '398,408 Z" fill="%s"/>') % (p["fin"], p["fin"])
    return (f'<path d="M 254,120 C 196,154 168,220 186,268 C 214,218 238,164 262,132 Z" '
            f'fill="{p["fin"]}"/>'
            f'<path d="M 346,120 C 404,154 432,220 414,268 C 386,218 362,164 338,132 Z" '
            f'fill="{p["fin"]}"/>'
            + long_tent + tent +
            f'<path d="M 300,58 C 364,118 392,236 376,348 C 370,394 230,394 224,348 '
            f'C 208,236 236,118 300,58 Z" fill="{p["body"]}"/>'
            f'<path d="M 300,58 C 364,118 392,236 376,348 C 372,372 352,386 328,392 '
            f'C 356,252 346,142 300,74 Z" fill="{p["dark"]}" opacity=".16"/>'
            f'<path d="M 224,348 C 234,404 366,404 376,348 C 368,382 232,382 224,348 Z" '
            f'fill="{p["fin"]}"/>'
            + eye(262, 362, 19, p) + eye(338, 362, 19, p))


def shrimp(p, slim=False):
    segs = "".join(f'<path d="M {360 - i * 36},{188 + i * 6} '
                   f'C {392 - i * 36},{214 + i * 8} {392 - i * 36},{270 + i * 8} '
                   f'{356 - i * 36},{296 + i * 6}" stroke="{p["dark"]}" stroke-width="6" '
                   f'fill="none" opacity=".28"/>' for i in range(5))
    legs = "".join(f'<path d="M {300 - i * 34},318 C {296 - i * 34},356 {284 - i * 34},374 '
                   f'{272 - i * 34},386" stroke="{p["fin"]}" stroke-width="9" fill="none" '
                   f'stroke-linecap="round"/>' for i in range(4))
    return (legs +
            f'<path d="M 440,172 C 476,208 490,266 470,318 C 440,392 330,420 232,396 '
            f'C 160,378 128,336 140,300 C 170,330 250,344 316,330 '
            f'C 392,314 424,252 410,188 Z" fill="{p["body"]}"/>'
            f'<path d="M 410,188 C 424,252 392,314 316,330 C 250,344 170,330 140,300 '
            f'C 196,312 300,300 348,262 C 388,230 398,200 396,176 Z" '
            f'fill="{p["light"]}" opacity=".7"/>'
            + segs +
            f'<path d="M 140,300 C 100,286 72,258 54,222 C 86,250 116,268 136,276 Z" '
            f'fill="{p["fin"]}"/>'
            f'<path d="M 446,176 C 486,140 532,126 560,128 C 520,146 482,168 456,190 Z" '
            f'fill="{p["dark"]}" opacity=".55"/>'
            f'<path d="M 436,196 C 482,176 528,180 554,194 C 510,194 470,206 444,216 Z" '
            f'fill="{p["dark"]}" opacity=".4"/>'
            + eye(432, 212, 15, p))


def langoustine(p):
    claw = ("M 452,150 C 492,126 536,138 548,172 C 520,166 492,172 474,186 "
            "C 492,194 506,210 504,228 C 476,212 452,196 442,180 Z")
    return (f'<path d="{claw}" fill="{p["fin"]}"/>'
            f'<path d="{claw}" transform="translate(-14,250) scale(1,-1) translate(0,-600)" '
            f'fill="{p["fin"]}" opacity=".9"/>'
            + "".join(f'<path d="M {286 - i * 38},306 C {280 - i * 38},346 {266 - i * 38},366 '
                      f'{252 - i * 38},378" stroke="{p["fin"]}" stroke-width="8" fill="none" '
                      f'stroke-linecap="round"/>' for i in range(4))
            + f'<path d="M 436,228 C 460,262 460,306 436,348 C 390,392 272,402 180,382 '
              f'C 128,370 110,330 126,300 C 150,322 240,332 300,320 '
              f'C 368,306 418,276 420,236 Z" fill="{p["body"]}"/>'
            + "".join(f'<path d="M {392 - i * 44},244 C {416 - i * 44},276 {416 - i * 44},316 '
                      f'{388 - i * 44},346" stroke="{p["dark"]}" stroke-width="7" fill="none" '
                      f'opacity=".26"/>' for i in range(4))
            + f'<path d="M 126,300 C 90,288 62,264 44,232 C 76,258 104,276 122,282 Z" '
              f'fill="{p["fin"]}"/>'
            + eye(424, 252, 13, p))


def mantis(p):
    return (f'<path d="M 468,210 C 492,246 492,352 468,388 C 420,424 240,424 168,398 '
            f'C 126,382 118,318 150,300 C 182,322 300,330 364,318 '
            f'C 428,304 462,260 456,216 Z" fill="{p["body"]}"/>'
            + "".join(f'<path d="M {440 - i * 46},232 C {462 - i * 46},276 {462 - i * 46},326 '
                      f'{436 - i * 46},368" stroke="{p["dark"]}" stroke-width="8" fill="none" '
                      f'opacity=".3"/>' for i in range(6))
            + f'<path d="M 150,300 C 104,288 70,258 48,220 C 86,254 122,278 146,286 Z" '
              f'fill="{p["fin"]}"/>'
            f'<path d="M 170,398 C 130,428 104,452 96,476 C 134,452 166,428 180,412 Z" '
            f'fill="{p["fin"]}"/>'
            f'<path d="M 170,210 C 130,180 104,156 96,132 C 134,156 166,180 180,196 Z" '
            f'fill="{p["fin"]}"/>'
            + eye(462, 248, 14, p) + eye(462, 352, 14, p))


def mussel(p, count=3):
    """Mussels: elongated asymmetric shells, overlapped."""
    out = ""
    for i, (cx, cy, rot, sc) in enumerate([(250, 322, -24, 1.0), (348, 296, 14, .92),
                                           (300, 388, -4, .78)][:count]):
        out += (f'<g transform="translate({cx},{cy}) rotate({rot}) scale({sc})">'
                f'<path d="M -118,0 C -96,-66 0,-92 70,-62 C 112,-44 122,-6 112,24 '
                f'C 92,74 -14,86 -78,52 C -112,34 -126,16 -118,0 Z" fill="{p["body"]}"/>'
                f'<path d="M -118,0 C -96,-66 0,-92 70,-62 C 44,-44 -34,-30 -118,0 Z" '
                f'fill="{p["light"]}" opacity=".5"/>'
                f'<path d="M -102,10 C -58,-28 28,-50 94,-46" stroke="{p["dark"]}" '
                f'stroke-width="6" fill="none" opacity=".4"/>'
                f'</g>')
    return out


def clam(p, count=4, ridges=True):
    out = ""
    for cx, cy, sc in [(238, 300, 1.0), (352, 274, .86), (300, 384, .78), (178, 392, .62)][:count]:
        rid = "".join(f'<path d="M {-78 + k * 4},{10 + k * 2} A 82 74 0 0 0 {78 - k * 4},{10 + k * 2}" '
                      f'stroke="{p["dark"]}" stroke-width="4" fill="none" opacity=".22"/>'
                      for k in range(4)) if ridges else ""
        out += (f'<g transform="translate({cx},{cy}) scale({sc})">'
                f'<path d="M -96,12 C -96,-62 -46,-98 2,-98 C 50,-98 98,-62 98,12 '
                f'C 98,52 52,76 2,76 C -48,76 -96,52 -96,12 Z" fill="{p["body"]}"/>'
                f'<path d="M -96,12 C -96,-62 -46,-98 2,-98 C -22,-70 -44,-26 -52,52 Z" '
                f'fill="{p["light"]}" opacity=".55"/>' + rid + f'</g>')
    return out


def oyster(p):
    """An open oyster: craggy shell, nacre rim, the meat sitting in it. Drawn
    tilted and off-centre, because a concentric version reads as a washer."""
    shell = ('M 300,112 C 376,106 440,152 462,226 C 482,296 456,376 392,420 '
             'C 330,462 232,456 180,406 C 128,356 124,268 164,200 '
             'C 200,140 240,118 300,112 Z')
    # Deliberately off-centre and lopsided: concentric rings read as a washer.
    nacre = ('M 322,160 C 390,160 436,206 444,266 C 452,326 420,382 362,406 '
             'C 304,430 238,414 206,370 C 178,330 186,262 222,222 '
             'C 250,190 282,160 322,160 Z')
    meat = ('M 336,208 C 390,214 418,254 414,300 C 410,346 374,378 326,382 '
            'C 278,386 238,360 228,318 C 220,278 242,236 278,218 '
            'C 296,208 316,206 336,208 Z')
    return (f'<path d="{shell}" fill="{p["body"]}"/>'
            f'<path d="{shell}" fill="{p["dark"]}" opacity=".18"/>'
            + "".join(f'<path d="M {236 + k * 8},{150 + k * 6} C {300 + k * 10},{126 + k * 4} '
                      f'{414 - k * 4},{196 + k * 10} {430 - k * 8},{268 + k * 12}" '
                      f'stroke="{p["dark"]}" stroke-width="5" fill="none" opacity=".16"/>'
                      for k in range(5))
            + f'<path d="{nacre}" fill="{p["light"]}"/>'
            f'<path d="{meat}" fill="#f0d8c6"/>'
            f'<path d="M 340,232 C 386,238 406,272 400,308 C 394,342 364,362 330,362 '
            f'C 294,362 262,340 256,310 C 250,278 274,244 306,234 Z" '
            f'fill="#e3bca3" opacity=".8"/>'
            f'<path d="M 268,268 C 290,246 326,240 352,252" stroke="#fff" '
            f'stroke-width="12" fill="none" opacity=".4" stroke-linecap="round"/>'
            f'<path d="{nacre}" fill="none" stroke="{p["dark"]}" stroke-width="6" '
            f'opacity=".3"/>')


def fillet(p, skin=True):
    """A boneless side: salmon, pangasius, reformed fillet. The silhouette is
    outlined because a pale fillet on a pale card otherwise disappears."""
    shape = ('M 128,282 C 196,206 330,180 436,206 C 486,218 502,254 484,296 '
             'C 462,348 356,406 248,402 C 166,398 112,342 128,282 Z')
    lines = "".join(f'<path d="M {168 + k * 10},{250 + k * 14} C {268 + k * 8},{214 + k * 12} '
                    f'{372 + k * 6},{230 + k * 12} {440 - k * 6},{272 + k * 10}" '
                    f'stroke="{p["light"]}" stroke-width="9" fill="none" opacity=".75"/>'
                    for k in range(5))
    return (f'<path d="{shape}" fill="{p["body"]}"/>'
            + lines
            + (f'<path d="M 436,206 C 486,218 502,254 484,296 C 476,316 456,336 430,354 '
               f'C 452,300 452,250 430,210 Z" fill="{p["dark"]}" opacity=".45"/>' if skin else "")
            + f'<path d="M 128,282 C 196,206 330,180 436,206 C 340,206 212,238 136,300 Z" '
              f'fill="{p["light"]}" opacity=".5"/>'
            + f'<path d="{shape}" fill="none" stroke="{p["dark"]}" stroke-width="8" '
              f'opacity=".55"/>')


def shark(p):
    """Smooth-hound: pointed snout, tall first dorsal, crescent tail. Reads as
    a small shark rather than just another fish."""
    body = ('M 176,300 C 206,236 268,206 340,206 C 410,206 470,250 522,300 '
            'C 470,350 410,386 340,386 C 268,386 206,360 176,300 Z')
    return (f'<path d="M 182,300 C 150,276 128,240 110,196 C 130,254 130,346 110,404 '
            f'C 128,360 150,324 182,300 Z" fill="{p["fin"]}"/>'
            f'<path d="M 268,210 C 290,142 334,120 368,130 C 336,152 306,184 292,212 Z" '
            f'fill="{p["fin"]}"/>'
            f'<path d="M 232,374 C 248,414 268,436 290,444 C 262,432 240,406 226,382 Z" '
            f'fill="{p["fin"]}"/>'
            f'<path d="{body}" fill="{p["body"]}"/>'
            f'<path d="M 176,300 C 206,360 268,386 340,386 C 410,386 470,350 522,300 '
            f'C 452,338 300,352 176,300 Z" fill="{p["light"]}" opacity=".75"/>'
            f'<path d="M 352,336 C 390,362 400,396 388,414 C 362,390 344,356 340,342 Z" '
            f'fill="{p["fin"]}"/>'
            + "".join(f'<path d="M {404 + k * 16},244 C {394 + k * 16},264 {394 + k * 16},290 '
                      f'{404 + k * 16},308" stroke="{p["dark"]}" stroke-width="5" '
                      f'fill="none" opacity=".3"/>' for k in range(4))
            + f'<path d="M 494,318 C 470,330 444,332 426,328" stroke="{p["dark"]}" '
              f'stroke-width="8" fill="none" opacity=".4" stroke-linecap="round"/>'
            + eye(438, 268, 16, p))


def saltcod(p):
    return (f'<path d="M 300,112 C 356,128 392,196 398,282 C 404,368 368,452 300,484 '
            f'C 232,452 196,368 202,282 C 208,196 244,128 300,112 Z" fill="#efe3d2"/>'
            f'<path d="M 300,112 C 356,128 392,196 398,282 C 404,368 368,452 300,484 Z" '
            f'fill="{p["dark"]}" opacity=".12"/>'
            + "".join(f'<path d="M 300,{150 + k * 42} C {344 + k * 2},{160 + k * 42} '
                      f'{366 - k},{190 + k * 40} {368 - k * 2},{220 + k * 38}" '
                      f'stroke="{p["dark"]}" stroke-width="5" fill="none" opacity=".2"/>'
                      f'<path d="M 300,{150 + k * 42} C {256 - k * 2},{160 + k * 42} '
                      f'{234 + k},{190 + k * 40} {232 + k * 2},{220 + k * 38}" '
                      f'stroke="{p["dark"]}" stroke-width="5" fill="none" opacity=".2"/>'
                      for k in range(5))
            + f'<path d="M 300,124 C 300,220 300,400 300,470" stroke="{p["dark"]}" '
              f'stroke-width="6" fill="none" opacity=".3"/>'
            + "".join(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="#fff" opacity=".8"/>'
                      for cx, cy, r in [(262, 200, 7), (336, 254, 6), (276, 330, 8),
                                        (330, 388, 6), (292, 428, 5)]))


def smallfish_group(p):
    """A handful of little fish in a heap: paranza, anchovies, sardines."""
    out = ""
    for i, (cx, cy, rot, sc) in enumerate([(238, 252, -14, .52), (356, 288, 10, .48),
                                           (268, 358, 8, .44), (372, 396, -8, .4),
                                           (180, 332, -4, .4)]):
        out += (f'<g transform="translate({cx - 300 * sc},{cy - 300 * sc}) scale({sc}) '
                f'rotate({rot},300,300)">{fish(p, squat=.62)}</g>')
    return out


# ------------------------------------------------------- product assignments

def P(cat, **over):
    p = dict(PALETTES[cat])
    p.update(over)
    return p


SPEC = {
    # pesce
    "alici":            ("pesce", lambda p: smallfish_group(P("pesce", body="#8fa8c9"))),
    "sgombro":          ("pesce", lambda p: fish(P("pesce", body="#6f8fb9"), squat=.72, stripes=4)),
    "suri":             ("pesce", lambda p: fish(P("pesce", body="#93a9c6"), squat=.74, stripes=2)),
    "paranza":          ("pesce", lambda p: smallfish_group(P("pesce", body="#7e9cc4"))),
    "triglie":          ("pesce", lambda p: fish(P("pesce", body="#d4705e", fin="#b8523f",
                                                   light="#eda898", dark="#8e3a2a"), squat=.86)),
    "merluzzo":         ("pesce", lambda p: bighead(P("pesce", body="#92a7bf"))),
    "merluzzo-seconda": ("pesce", lambda p: bighead(P("pesce", body="#a3b4c8"))),
    "sogliole":         ("pesce", lambda p: flatfish(P("pesce", body="#8a7f6e", dark="#4e4538",
                                                       light="#c0b4a0"))),
    "palombo":          ("pesce", lambda p: shark(P("pesce", body="#6d7f96", light="#b4c3d6"))),
    "razza-pulita":     ("pesce", lambda p: ray(P("pesce", body="#9aa8b8", dark="#4c5a6c"))),
    "pescatrice":       ("pesce", lambda p: monkfish(P("pesce", body="#8a7b6c", dark="#463a2f",
                                                       light="#bcae9d", fin="#73655a"))),
    "persico":          ("pesce", lambda p: fish(P("pesce", body="#9aa876", fin="#7b8956",
                                                   light="#cdd7b0", dark="#555f36"),
                                                 squat=.92, stripes=3)),
    "orata":            ("pesce", lambda p: fish(P("pesce", body="#a8bcd4", light="#dce7f3"),
                                                 squat=1.02, spots=1)),
    "spigola":          ("pesce", lambda p: fish(P("pesce", body="#93aac6", light="#cfdeee"),
                                                 squat=.88)),
    "tonno":            ("pesce", lambda p: tuna(P("pesce", body="#49617f", dark="#22344b",
                                                   light="#8c9fb8"))),
    "pesce-spada":      ("pesce", lambda p: billfish(P("pesce", body="#6a7f9c",
                                                       dark="#33465e", light="#a9bbd0"))),
    # cefalopodi
    "polpo":            ("cefalopodi", lambda p: octopus(P("cefalopodi"))),
    "polpo-t8":         ("cefalopodi", lambda p: octopus(P("cefalopodi", body="#bd8272",
                                                           light="#ddb3a4"))),
    "seppie":           ("cefalopodi", lambda p: cuttlefish(P("cefalopodi"))),
    "seppie-pulite":    ("cefalopodi", lambda p: cuttlefish(P("cefalopodi", body="#e3d2c9",
                                                              light="#f2e7e0", dark="#a98e80"))),
    "calamari":         ("cefalopodi", lambda p: squid(P("cefalopodi", body="#d9a394",
                                                         light="#eccbbf"))),
    # crostacei
    "gamberi":          ("crostacei", lambda p: shrimp(P("crostacei"))),
    "scampi":           ("crostacei", lambda p: langoustine(P("crostacei", body="#eb8b5c",
                                                              light="#f7c3a4"))),
    "cicale":           ("crostacei", lambda p: mantis(P("crostacei", body="#c99a66",
                                                         dark="#6e4a24", light="#e4c79e",
                                                         fin="#a97c4c"))),
    # frutti
    "cozze-spagna":     ("frutti", lambda p: mussel(P("frutti"))),
    "cozze-datterina":  ("frutti", lambda p: mussel(P("frutti", body="#6b5a46", dark="#3b3024",
                                                      light="#a8957e"), count=3)),
    "lupini":           ("frutti", lambda p: clam(P("frutti", body="#b8a68a", dark="#6d5f49",
                                                    light="#ddd2bd"))),
    "lupini-mega":      ("frutti", lambda p: clam(P("frutti", body="#a9977b", dark="#625740",
                                                    light="#d3c7af"), count=3)),
    "vongole-veraci":   ("frutti", lambda p: clam(P("frutti", body="#9c8f78", dark="#564d3c",
                                                    light="#cfc5b0"), count=4)),
    "ostriche":         ("frutti", lambda p: oyster(P("frutti", body="#9aa0a6", dark="#5a6066",
                                                      light="#c9ced3"))),
    # filetti
    "salmone":          ("filetti", lambda p: fillet(P("filetti"))),
    "pangasio":         ("filetti", lambda p: fillet(P("filetti", body="#cbc0ae",
                                                       light="#e8e1d4", dark="#6f6450"),
                                                     skin=False)),
    "baccala":          ("filetti", lambda p: saltcod(P("filetti", dark="#6b5a3c"))),
    "ricomposto":       ("filetti", lambda p: fillet(P("filetti", body="#c2b49d",
                                                       light="#ded3bf", dark="#6a5c44"),
                                                     skin=False)),
}

def build():
    os.makedirs(DEST, exist_ok=True)
    made = 0
    for pid, (cat, draw) in SPEC.items():
        pal = PALETTES[cat]
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {W}" '
               f'width="{W}" height="{W}" role="img">'
               + frame(pal) + draw(pal) + '</svg>')
        path = os.path.join(DEST, f"{pid}.svg")
        with open(path, "w", encoding="utf-8") as f:
            f.write(svg)
        made += 1
    print(f"{made} illustrazioni scritte in {os.path.relpath(DEST, ROOT)}")
    total = sum(os.path.getsize(os.path.join(DEST, f))
                for f in os.listdir(DEST) if f.endswith(".svg"))
    print(f"peso totale: {total // 1024} KB")


if __name__ == "__main__":
    build()
