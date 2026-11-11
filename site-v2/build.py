#!/usr/bin/env python3
"""Builds the Synergy Concepts Hub static site (plain HTML, no framework).
Run:  python build.py             Output: HTML files next to this script (the public site).
      python build.py --preview   Output: _review/preview/ (local review copy that also shows
                                  PENDING portfolio items, clearly marked; never deployed).
                                  Open _review/preview/index.html directly (preview links are
                                  relative), or serve it with `python preview.py`.
Edit copy in this file; edit the look in assets/css/sch.css.
Portfolio items come from _review/portfolio.json. After editing it, run build_images.py first."""
import os, sys, html, json, shutil, datetime, subprocess, hashlib

SRC = os.path.dirname(os.path.abspath(__file__))
PREVIEW = "--preview" in sys.argv
ROOT = os.path.join(SRC, "_review", "preview") if PREVIEW else SRC
SITE = "https://synergyconceptshub.com"
SMA = "https://synergymultimediaacademy.com/"
PORTAL = "https://portal.synergyconceptshub.com"
EMAIL = "info@synergyconceptshub.com"
PHONE_DISPLAY = "+256 706 739 311"
PHONE_TEL = "+256706739311"
WHATSAPP = "https://wa.me/256706739311?text=Hello%20Synergy%20Concepts%20Hub"
IMG = "/assets/img/"

# ---- Business-content switches (see CONTENT_REVIEW.md) ----
# Flip to True only after the business has confirmed the item.
SHOW_SELECTED_CLIENTS = False        # homepage "Selected clients" line: client names approved for public display?
# Social package quantities and prices are no longer shown as a table: they are published only once the
# business confirms them (see CONTENT_REVIEW.md). Portfolio images are gated by _review/portfolio.json.

# ---- Portfolio (see _review/portfolio.json and _review/ASSET_REVIEW.md) ----
with open(os.path.join(SRC, "_review", "portfolio.json"), encoding="utf8") as _f:
    _MANIFEST = json.load(_f)
with open(os.path.join(SRC, "_review", "portfolio.images.json"), encoding="utf8") as _f:
    _SIZES = json.load(_f)

def _visible(it):
    if not it.get("proposed", True) or it["status"] == "rejected" or it["id"] not in _SIZES:
        return False
    if PREVIEW:
        return True
    if it["status"] == "approved" and _SIZES[it["id"]]["dir"] != "public":
        sys.exit(f"ABORT: {it['id']} is approved but its images are not prepared. Run build_images.py first.")
    return it["status"] == "approved"

ITEMS = [it for it in _MANIFEST["items"] if _visible(it)]

# Public-build gate: assets/img/work/ may hold only files that belong to approved items.
_approved_files = {v[0] for i, s in _SIZES.items() if s["dir"] == "public"
                   for v in s["files"].values()
                   if any(it["id"] == i and it["status"] == "approved" for it in _MANIFEST["items"])}
# Each approved JPEG may have its WebP copy (build_webp.py) beside it.
_approved_files |= {os.path.splitext(n)[0] + ".webp" for n in _approved_files}
_work_dir = os.path.join(SRC, "assets", "img", "work")
_stray = sorted(set(os.listdir(_work_dir)) - _approved_files) if os.path.isdir(_work_dir) else []
if _stray and not PREVIEW:
    sys.exit("ABORT: assets/img/work/ contains files that are not approved in portfolio.json "
             "(run build_images.py, then remove these by hand):\n  " + "\n  ".join(_stray))

def items(category=None, group=None):
    return [it for it in ITEMS if (category is None or it["category"] == category)
            and (group is None or it["group"] == group)]

# ---- Business destinations (information architecture, Oct 2026) ----
# The four Synergy businesses are the primary navigation. Synergy Concepts Hub is the parent company and
# also the home of its own technology services and software products. Each business has a section bar
# (secondary navigation) shown on its pages: pages declare their business with page(..., biz=KEY).
# Shared corporate pages (Work, About, Contact) belong to no business.
BUSINESSES = {
    "sch": {
        "name": "Synergy Concepts Hub", "short": "Concepts Hub", "tag": "Technology &amp; products",
        "href": "/technology/",
        "sub": [("Technology", "/technology/"), ("Products", "/products/"),
                ('SMA Sync<span style="margin-left:6px;padding:1px 5px;font-size:.6875rem;font-weight:700;letter-spacing:.06em;color:#141517;background:#FF6A00;vertical-align:1px">NEW</span>', "/downloads/sma-sync/"),
                ("Technology work", "/work/#technology"), ("Start a Project", "/contact/?service=technology")],
    },
    "films": {
        "name": "Synergy Capture Films", "short": "Capture Films", "tag": "Photography &amp; video",
        "href": "/capture-films/",
        "sub": [("Overview", "/capture-films/"), ("Events", "/capture-films/events/"),
                ("Weddings &amp; Ceremonies", "/capture-films/weddings/"), ("From abroad", "/capture-films/diaspora/"),
                ("Portraits &amp; Studio", "/capture-films/photography/"),
                ("Videography", "/capture-films/videography/"), ("Our Work", "/work/#photography"), ("Get a Quote", "/capture-films/quote/")],
    },
    "creative": {
        "name": "Synergy Creative Hub", "short": "Creative Hub", "tag": "Design &amp; content",
        "href": "/creative-hub/",
        "sub": [("Overview", "/creative-hub/"), ("Design &amp; Branding", "/creative-hub/design/"),
                ("Social Media Content", "/creative-hub/social-media-content/"),
                ("Our Work", "/work/#design"), ("Send a Brief", "/creative-hub/brief/")],
    },
    "academy": {
        "name": "Synergy Multimedia Academy", "short": "Multimedia Academy", "tag": "Courses &amp; training",
        "href": "/academy/",
        "sub": [("Overview", "/academy/"), ("Courses &amp; admissions", SMA)],
    },
}
BIZ_ORDER = ["sch", "films", "creative", "academy"]

def esc(s): return html.escape(s, quote=True)
SUPPORT_NAV = [("Our Work", "/work/"), ("About", "/about/")]
# The last secondary link of a business is its enquiry action, shown with the accent.
_CTA_LABELS = {"Start a Project", "Get a Quote", "Send a Brief"}

def ext_link(label, href, cls=""):
    """External link (other Synergy sites, social channels): opens in a new tab, says so to screen readers."""
    c = f' class="{cls}"' if cls else ""
    return (f'<a{c} href="{href}" target="_blank" rel="noopener">{label}&nbsp;<span aria-hidden="true">&#8599;</span>'
            f'<span class="vh"> (opens another website)</span></a>')

def section_bar(biz, current):
    b = BUSINESSES[biz]
    lis = ""
    for label, href in b["sub"]:
        if href.startswith("http"):
            lis += f"<li>{ext_link(label, href)}</li>"
            continue
        cur = ' aria-current="page"' if current == href else ""
        cls = ' class="secbar-cta"' if label in _CTA_LABELS else ""
        lis += f'<li><a href="{href}"{cls}{cur}>{label}</a></li>'
    return (f'<nav class="secbar" aria-label="{b["name"]}"><div class="secbar-in">'
            f'<a class="secbar-name" href="{b["href"]}">{b["name"]}</a><ul>{lis}</ul></div></nav>')

SMA_ANNOUNCE = '''<div class="sma-announce" style="background:#FF6A00;color:#141517;font-size:.875rem;line-height:1.4;text-align:center;padding:8px 16px"><a href="/downloads/sma-sync/" style="color:#141517;text-decoration:none"><strong>New:</strong> SMA Sync, multicamera sync for Premiere Pro, Final Cut Pro and DaVinci Resolve. Now in Early Access <span aria-hidden="true">&rarr;</span></a></div>
'''

def header(current, biz=None):
    links = ""
    for key in BIZ_ORDER:
        b = BUSINESSES[key]
        cur = ' aria-current="page"' if current == b["href"] else (' aria-current="true"' if key == biz else "")
        links += (f'<li class="nav-biz"><a href="{b["href"]}"{cur}><span class="nb">{b["short"]}</span>'
                  f'<span class="nt">{b["tag"]}</span></a></li>')
    links += '<li class="nav-gap" aria-hidden="true"></li>'
    # SMA Sync launch (Nov 2026): in the main menu and in a strip above the header while it is new.
    _sc = ' aria-current="page"' if current == "/downloads/sma-sync/" else ""
    links += f'<li class="nav-sup"><a href="/downloads/sma-sync/"{_sc} style="color:#FF8A3D">SMA Sync</a></li>'
    for label, href in SUPPORT_NAV:
        cur = ' aria-current="page"' if current == href else ""
        links += f'<li class="nav-sup"><a href="{href}"{cur}>{label}</a></li>'
    actions = (
        f'<a class="nav-portal" href="{PORTAL}">Portal&nbsp;&#8594;</a>'
        '<a class="btn" href="/contact/">Start a Project</a>'
    )
    bar = section_bar(biz, current) if biz else ""
    announce = '' if current == "/downloads/sma-sync/" else SMA_ANNOUNCE
    return f'''<a class="skip" href="#main">Skip to content</a>
{announce}<header class="site-header"><div class="hdr">
<a class="brand" href="/" aria-label="Synergy Concepts Hub, home"><img src="{IMG}logo-mark-light.png" alt="" width="30" height="30"><span>Synergy Concepts Hub</span></a>
<button class="menu-btn" aria-expanded="false" aria-controls="nav">Menu</button>
<nav class="nav" id="nav" aria-label="Main"><ul class="nav-links">{links}</ul><div class="nav-actions">{actions}</div></nav>
</div></header>
{bar}'''

def _flinks(lst):
    return "".join(f'<li><a href="{h}">{l}</a></li>' for l, h in lst)

FOOTER = f'''<footer class="site-footer"><div class="wrap">
<div class="grid">
<div><a class="brand" href="/"><img src="{IMG}logo-mark-light.png" alt="" width="30" height="30"><span>Synergy Concepts Hub</span></a>
<p class="about">Technology company in Kampala, Uganda, and the parent company of Synergy Capture Films, Synergy Creative Hub and Synergy Multimedia Academy.</p></div>
<div><p class="lbl">Concepts Hub</p><ul>{_flinks([
    ("Business Systems", "/technology/#business-systems"), ("Web &amp; Digital Platforms", "/technology/#web-digital-platforms"),
    ("AI &amp; Automation", "/technology/#ai-automation"), ("Managed Technology", "/technology/#managed-technology"),
    ("Products", "/products/"), ("SMA Sync", "/downloads/sma-sync/")])}</ul></div>
<div><p class="lbl">Capture Films</p><ul>{_flinks([
    ("Events", "/capture-films/events/"), ("Weddings &amp; Ceremonies", "/capture-films/weddings/"),
    ("Portraits &amp; Studio", "/capture-films/photography/"), ("Videography", "/capture-films/videography/"),
    ("Get a Quote", "/capture-films/quote/")])}</ul></div>
<div><p class="lbl">Creative Hub</p><ul>{_flinks([
    ("Overview", "/creative-hub/"), ("Design &amp; Branding", "/creative-hub/design/"),
    ("Social Media Content", "/creative-hub/social-media-content/"),
    ("Campaign Production", "/creative-hub/#campaign-content-production"), ("Send a Brief", "/creative-hub/brief/")])}</ul></div>
<div><p class="lbl">Company</p><ul>{_flinks([
    ("Multimedia Academy", "/academy/"), ("Our Work", "/work/"), ("About", "/about/"), ("Contact", "/contact/"),
    ("Portal", PORTAL)])}</ul></div>
<div><p class="lbl">Elsewhere</p><ul>
<li><a href="{SMA}" target="_blank" rel="noopener">Academy website &#8599;</a></li>
<li><a href="https://www.linkedin.com/company/synergyconceptshub" target="_blank" rel="noopener">LinkedIn</a></li>
<li><a href="https://www.instagram.com/synergycapturefilms_weddings" target="_blank" rel="noopener">Instagram</a></li>
<li><a href="https://www.youtube.com/@synergycapturefilms_ug" target="_blank" rel="noopener">YouTube</a></li></ul></div>
</div>
<div class="base"><span>&copy; 2026 Synergy Concepts Hub. Kampala, Uganda.</span><a href="#top">Back to top &#8593;</a></div>
</div></footer>'''

import re as _re

# Cache-busting: the CSS/JS links carry a short hash of the file, so browsers fetch a new copy
# the moment it changes instead of reusing a cached one for hours.
def _asset_version(rel):
    with open(os.path.join(SRC, rel), "rb") as f:
        return hashlib.sha256(f.read().replace(b"\r\n", b"\n")).hexdigest()[:10]
ASSET_V = {"css": _asset_version("assets/css/sch.css"), "js": _asset_version("assets/js/sch.js"),
           "qb": _asset_version("assets/js/quote-builder.js")}

# Output folders of pages that moved to a business section (old URLs now 301-redirect, see _redirects).
# They are generated files only; removing them keeps stale copies out of the deploy folder.
RETIRED_OUTPUT_DIRS = ["creative"]
for _d in RETIRED_OUTPUT_DIRS:
    _p = os.path.join(ROOT, _d)
    if os.path.isdir(_p):
        shutil.rmtree(_p)

def _relativize(out, path):
    """Review preview only: rewrite root-relative URLs (/assets/..., /work/) as relative ones, so the
    preview also works when its HTML files are opened straight from disk (file://). The public build
    keeps root-relative URLs, exactly as served by Cloudflare Pages."""
    depth = len([p for p in path.strip("/").split("/") if p])
    pre = "../" * depth or "./"
    def fix(url):
        m = _re.match(r"/([^?#]*)([?#].*)?$", url)
        rest, tail = m.group(1), m.group(2) or ""
        if rest == "" or rest.endswith("/"):
            rest += "index.html"
        return pre + rest + tail
    out = _re.sub(r'((?:href|src)=")(/(?!/)[^"]*)"', lambda m: m.group(1) + fix(m.group(2)) + '"', out)
    out = _re.sub(r'(srcset=")([^"]*)"', lambda m: m.group(1) + _re.sub(r"(^|,\s*)/(?!/)", lambda n: n.group(1) + pre, m.group(2)) + '"', out)
    return out

def _webp_file(url):
    """The WebP copy of a site JPEG URL, if build_webp.py made one (public or review-preview images)."""
    if not url.startswith(IMG) or not url.lower().endswith((".jpg", ".jpeg")):
        return None
    rel = url[1:].rsplit(".", 1)[0] + ".webp"
    for base in (SRC, os.path.join(SRC, "_review", "preview")):
        if os.path.exists(os.path.join(base, rel)):
            return "/" + rel
    return None

def _webpify(out):
    """Serve WebP where a copy exists: wrap each JPEG <img> in <picture> with a WebP <source>
    (the JPEG stays as the fallback), and give full-size viewer links a data-webp URL.
    og:image / twitter:image stay JPEG for the social platforms."""
    def pic(m):
        tag = m.group(0)
        src = _re.search(r'\bsrc="([^"]+)"', tag)
        if not src or not _webp_file(src.group(1)):
            return tag
        srcset = _re.search(r'\bsrcset="([^"]+)"', tag)
        if srcset:
            parts = []
            for c in srcset.group(1).split(","):
                u, *d = c.strip().split()
                w = _webp_file(u)
                if not w:
                    return tag
                parts.append(" ".join([w] + d))
            ws = ", ".join(parts)
        else:
            ws = _webp_file(src.group(1))
        sizes = _re.search(r'\bsizes="([^"]+)"', tag)
        sz = f' sizes="{sizes.group(1)}"' if sizes else ""
        return f'<picture><source type="image/webp" srcset="{ws}"{sz}>{tag}</picture>'
    out = _re.sub(r'<img\b[^>]*>', pic, out)
    def link(m):
        w = _webp_file(m.group(2))
        return m.group(0) if not w or "data-webp=" in m.group(0) else f'{m.group(1)}{m.group(2)}" data-webp="{w}"'
    out = _re.sub(r'(<a\b(?=[^>]*\bdata-gallery=)[^>]*?\bhref=")([^"]+)"', link, out)
    return out

DEFAULT_OG_IMAGE = (f"{IMG}brand-stationery.jpg", 1400, 1400, "Synergy Concepts Hub stationery: notebook, letterhead, business card and mug")
PAGE_LASTMOD = {}

def og_from_item(item_id, fallback=DEFAULT_OG_IMAGE):
    if item_id and item_id in _SIZES and _SIZES[item_id].get("dir") == "public":
        files = _SIZES[item_id]["files"]
        chosen = files.get("1280") or files.get("full") or next(iter(files.values()))
        it = next((x for x in ITEMS if x["id"] == item_id), None)
        alt = it["alt"] if it and it.get("alt") else fallback[3]
        return (f"{IMG}work/{chosen[0]}", chosen[1], chosen[2], alt)
    return fallback

def _source_lastmod():
    """Return the latest Git commit date among the source files that determine public page content.

    Public pages are generated entirely from build.py and the portfolio metadata files,
    so their lastmod should reflect the most recent change to any of those inputs, not the
    build execution date. If Git history is unavailable, fall back to today and document it.
    """
    sources = [
        "build.py",
        "_review/portfolio.json",
        "_review/portfolio.images.json",
    ]
    dates = []
    for rel in sources:
        try:
            lg = subprocess.run(
                ["git", "log", "-1", "--format=%cs", "--", rel],
                cwd=SRC, capture_output=True, text=True, timeout=5, check=False
            )
            dt = lg.stdout.strip()
            if _re.match(r"^\d{4}-\d{2}-\d{2}$", dt):
                dates.append(dt)
        except Exception:
            pass
    if dates:
        return max(dates)
    # Deterministic fallback: build date. This is not a verified content-change date.
    return datetime.date.today().isoformat()

SOURCE_LASTMOD = _source_lastmod()

def json_ld(*entities):
    payload = {
        "@context": "https://schema.org",
        "@graph": [e for e in entities if e],
    }
    return f'<script type="application/ld+json">{json.dumps(payload, ensure_ascii=False, separators=(",", ":"))}</script>'

def breadcrumb_ld(*crumbs):
    return {
        "@type": "BreadcrumbList",
        "itemListElement": [
            {
                "@type": "ListItem",
                "position": idx + 1,
                "name": name,
                "item": f"{SITE}{href}",
            }
            for idx, (name, href) in enumerate(crumbs)
        ],
    }

def page(path, title, desc, body, current="", schema="", out_file=None, og_img=None, biz=None, extra_js=()):
    url = SITE + path
    # data-business: which Synergy business a page belongs to (parent-level pages: "sch-group").
    # A stable hook for business-level attribution if analytics is added later; no tracking runs today.
    body_attr = f' data-business="{biz or "sch-group"}"' + (' class="has-secbar"' if biz else "")
    og_path, og_w, og_h, og_alt = og_img or DEFAULT_OG_IMAGE
    og_url_full = f"{SITE}{og_path}"
    # out_file: write a single top-level file (used for 404.html) with noindex and no canonical
    canon = "" if out_file else f'<link rel="canonical" href="{url}">'
    robots = '<meta name="robots" content="noindex">' if (out_file or PREVIEW) else ""
    if PREVIEW:
        body = ('<div class="preview-bar" role="note">Review preview. Items marked '
                '<span class="pend">Pending</span> are not on the public site.</div>') + body
    out = f'''<!doctype html>
<html lang="en" id="top">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
{canon}{robots}
<meta property="og:locale" content="en_UG">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Synergy Concepts Hub">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(desc)}">
{"" if out_file else f'<meta property="og:url" content="{url}">'}
<meta property="og:image" content="{og_url_full}">
<meta property="og:image:width" content="{og_w}">
<meta property="og:image:height" content="{og_h}">
<meta property="og:image:alt" content="{esc(og_alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{esc(title)}">
<meta name="twitter:description" content="{esc(desc)}">
<meta name="twitter:image" content="{og_url_full}">
<meta name="twitter:image:alt" content="{esc(og_alt)}">
<meta name="theme-color" content="#0B0F19">
<link rel="icon" type="image/png" href="{IMG}logo-mark-light.png">
<link rel="apple-touch-icon" href="{IMG}app/apple-touch-icon.png">
<link rel="manifest" href="/manifest.json">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Sora:wght@600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/css/sch.css?v={ASSET_V["css"]}">
{schema}
</head>
<body{body_attr}>
{header(current, biz)}
<main id="main">
{body}
</main>
{FOOTER}
<script src="/assets/js/sch.js?v={ASSET_V["js"]}" defer></script>{"".join(f'<script src="/assets/js/{n}.js?v={ASSET_V[k]}" defer></script>' for n, k in extra_js)}
</body>
</html>
'''
    out = _webpify(out)
    if PREVIEW:
        out = _relativize(out, "/" if out_file else path)
    if out_file:
        target = os.path.join(ROOT, out_file)
        if not (os.path.exists(target) and open(target, encoding="utf8").read() == out):
            with open(target, "w", encoding="utf8", newline="\n") as f:
                f.write(out)
        return
    d = os.path.join(ROOT, path.strip("/"))
    os.makedirs(d, exist_ok=True)
    target = os.path.join(d, "index.html")
    if not (os.path.exists(target) and open(target, encoding="utf8").read() == out):
        with open(target, "w", encoding="utf8", newline="\n") as f:
            f.write(out)
    if not PREVIEW:
        PAGE_LASTMOD[path] = SOURCE_LASTMOD

# ---------- shared blocks ----------
def sec_head(num, label, h2, lede=""):
    p = f'<p class="lede">{lede}</p>' if lede else ""
    return f'''<div class="sec-head"><p class="eyebrow"><b>{num}</b>{label}</p><div class="title"><h2>{h2}</h2>{p}</div></div>'''

def rows(items):
    out = '<div class="rows">'
    for n, t, d, href in items:
        out += f'<a class="row" href="{href}"><span class="n">{n}</span><span class="t">{t}</span><span class="d">{d}</span><span class="a" aria-hidden="true">&rarr;</span></a>'
    return out + "</div>"

def img_rows(items):
    """Rows with a picture. `pic` is a portfolio item dict, or None for a plain row."""
    out = '<div class="rows">'
    for n, t, d, href, pic in items:
        if pic:
            out += f'''<a class="row row--img" href="{href}"><span class="n">{n}</span><span class="txt"><span class="t">{t}</span><span class="d">{d}</span></span><span class="pic">{img_tag(pic, "(max-width: 900px) 100vw, 40vw")}{pend(pic)}</span></a>'''
        else:
            out += f'<a class="row row--img row--noimg" href="{href}"><span class="n">{n}</span><span class="txt"><span class="t">{t}</span><span class="d">{d}</span></span><span class="a" aria-hidden="true">&rarr;</span></a>'
    return out + "</div>"

# ---------- portfolio images ----------
WORK = IMG + "work/"

def pend(it):
    return '<span class="pend">Pending</span>' if it["status"] != "approved" else ""

def img_tag(it, sizes, eager=False):
    s = _SIZES[it["id"]]["files"]
    widths = sorted((v for k, v in s.items() if k != "full"), key=lambda v: v[1])
    small = widths[0]
    srcset = ", ".join(f"{WORK}{n} {w}w" for n, w, h in widths)
    load = 'loading="eager" fetchpriority="high"' if eager else 'loading="lazy"'
    return (f'<img src="{WORK}{small[0]}" srcset="{srcset}" sizes="{sizes}" width="{small[1]}" height="{small[2]}" '
            f'alt="{esc(it["alt"])}" {load} decoding="async">')

def caption(it):
    who = esc(it["client"]) if it.get("client") and "own brand" not in it["client"].lower() else ""
    return f'<b>{esc(it["caption"])}</b>' + (f'<span>{who}</span>' if who else "")

def figure(it, gallery, sizes, extra_cap="", siblings=()):
    """A gallery figure. The link opens the full-size image (the viewer in sch.js enhances it).
    `siblings` = further pages of a set: hidden links that join the same viewer sequence."""
    full = _SIZES[it["id"]]["files"]["full"]
    cap_txt = it["caption"] + (f" — {it['client']}" if it.get("client") else "")
    out = (f'<figure class="gi" style="--ar:{full[1] / full[2]:.4f}">'
           f'<a href="{WORK}{full[0]}" data-gallery="{gallery}" data-caption="{esc(cap_txt)}" '
           f'data-w="{full[1]}" data-h="{full[2]}" aria-label="View larger: {esc(it["alt"])}">'
           f'{img_tag(it, sizes)}</a>{pend(it)}'
           f'<figcaption>{caption(it)}{extra_cap}</figcaption>')
    for sib in siblings:
        f2 = _SIZES[sib["id"]]["files"]["full"]
        c2 = sib["caption"] + (f" — {sib['client']}" if sib.get("client") else "")
        if sib["status"] != "approved":
            c2 += " (pending)"
        out += (f'<a hidden href="{WORK}{f2[0]}" data-gallery="{gallery}" data-caption="{esc(c2)}" '
                f'data-w="{f2[1]}" data-h="{f2[2]}" data-alt="{esc(sib["alt"])}"></a>')
    return out + "</figure>"

GAL_SIZES = {
    "c2": "(max-width: 560px) 100vw, (max-width: 900px) 50vw, 600px",
    "c3": "(max-width: 560px) 50vw, (max-width: 900px) 50vw, 400px",
    "c4": "(max-width: 560px) 50vw, (max-width: 900px) 33vw, 300px",
}

def gallery(its, cols="c3", name="g"):
    """Native-ratio gallery. Items that share a 'set' collapse to one figure (the first page) whose
    viewer sequence walks through every page of the set."""
    # Balance: when every visible tile shares one shape (all square logos, all 2:3 portraits), a plain grid
    # gives identical tiles in every row. Mixed shapes use equal-height rows instead. Nothing is cropped.
    rows_cls = ""
    if cols == "c3":
        tiles = []
        for it in its:
            if it.get("set") and any(t.get("set") == it["set"] for t in tiles):
                continue
            tiles.append(it)
        ars = [_SIZES[t["id"]]["files"]["full"][1] / _SIZES[t["id"]]["files"]["full"][2] for t in tiles]
        if ars and max(ars) / min(ars) > 1.10:
            rows_cls = " gal--rows"
        elif ars:  # near-identical shapes: one shared tile shape (trims at most a few percent at the edges)
            tile = sorted(ars)[len(ars) // 2]
            if len(tiles) % 3 and len(tiles) % 4 == 0:
                cols = "c4"   # e.g. 4 tiles: one full row of four instead of three plus one
            rows_cls = f'" style="--tile:{tile:.4f}'
    out, seen = f'<div class="gal gal--{cols}{rows_cls}">', set()
    for it in its:
        st = it.get("set")
        if st:
            if st in seen:
                continue
            seen.add(st)
            pages = [x for x in ITEMS if x.get("set") == st]
            extra = f'<span>{len(pages)} pages</span>' if len(pages) > 1 else ""
            case = case_for_set(st)
            if case:
                extra += f'<a class="link case-link" href="/work/{case["slug"]}/">Case study &rarr;</a>'
            out += figure(pages[0], f"{name}-{st}", GAL_SIZES[cols], extra, pages[1:])
        else:
            out += figure(it, name, GAL_SIZES[cols])
    return out + "</div>"

# Case studies are published only when the case and every page of its set are approved
# (the preview shows pending cases, marked).
def case_for_set(st):
    for c in _MANIFEST.get("cases", []):
        if c["set"] == st and (PREVIEW or c["status"] == "approved"):
            pages = [x for x in _MANIFEST["items"] if x.get("set") == st]
            if PREVIEW or all(p["status"] == "approved" for p in pages):
                return c
    return None

CONTACT_DL = f'''<dl>
<div><dt>Email</dt><dd><a href="mailto:{EMAIL}">{EMAIL}</a></dd></div>
<div><dt>Phone and WhatsApp</dt><dd><a href="tel:{PHONE_TEL}">{PHONE_DISPLAY}</a> &middot; <a href="{WHATSAPP}" target="_blank" rel="noopener">WhatsApp</a></dd></div>
<div><dt>Location</dt><dd>Kampala, Uganda</dd></div>
</dl>'''

ACADEMY_NOTE = (f'<p class="small">Looking for courses or training? Visit '
                f'<a class="link" href="{SMA}" target="_blank" rel="noopener">Synergy Multimedia Academy &#8599;</a></p>')

def contact_block(sec_cls="dark"):
    return f'''<section class="sec {sec_cls}" id="contact"><div class="wrap">
{sec_head("", "Contact", "Start a project.", "Tell us what you need. A short description is enough. We reply within 24 hours.")}
<div class="contact">
<div class="info">{CONTACT_DL}
{ACADEMY_NOTE}</div>
<div class="form">{form_html()}</div>
</div></div></section>'''

# Enquiry options, grouped by the business that delivers them. The option values are what the portal's
# /api/quote receives (mapped to its lead categories in sch.js); data-business is written into the brief
# ("Business: ...") so each lead shows which Synergy business it is for. Values are never renamed:
# existing ?service= links and portal records depend on them.
FORM_GROUPS = [
    ("films", "Synergy Capture Films", [
        ("events", "Events: corporate, conferences, celebrations"), ("weddings", "Weddings"), ("kukyala", "Kukyala"),
        ("introduction", "Introduction ceremony"), ("photography", "Portraits, studio or product photography"),
        ("video", "Business or promotional video")]),
    ("creative", "Synergy Creative Hub", [
        ("design", "Graphic Design &amp; Branding"), ("social", "Social Media Content"),
        ("social-management", "Social Media Management"), ("campaign", "Campaign &amp; Content Production"),
        ("creative", "Other creative work")]),
    ("sch", "Synergy Concepts Hub", [
        ("technology", "Systems, websites or automation"), ("products", "Products")]),
]

def form_html(scope=None, business=""):
    """The enquiry form (id="enquiry", handled by sch.js). scope: business keys to offer (default: all).
    business: the form-level business name, used when "Other" is chosen on a business page."""
    groups = [g for g in FORM_GROUPS if scope is None or g[0] in scope]
    opts = ""
    for _key, name, options in groups:
        inner = "".join(f'<option value="{v}" data-business="{name}">{l}</option>' for v, l in options)
        opts += f'<optgroup label="{name}">{inner}</optgroup>' if len(groups) > 1 else inner
    biz_attr = f' data-business="{business}"' if business else ""
    return f'''<form id="enquiry" novalidate{biz_attr}>
<div class="two">
<div class="field"><label for="f-name">Name</label><input id="f-name" name="name" type="text" required autocomplete="name"></div>
<div class="field"><label for="f-email">Email</label><input id="f-email" name="email" type="email" required autocomplete="email"></div>
</div>
<div class="two">
<div class="field"><label for="f-phone">Phone or WhatsApp (optional)</label><input id="f-phone" name="phone" type="tel" autocomplete="tel"></div>
<div class="field"><label for="f-service">What do you need?</label><select id="f-service" name="service" required>
<option value="">Select</option>
{opts}
<option value="other">Other</option></select></div>
</div>
<div class="field"><label for="f-brief">About your project</label><textarea id="f-brief" name="brief" required></textarea></div>
<div class="hp" aria-hidden="true"><label for="f-website">Website</label><input id="f-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="form-foot"><button class="btn" type="submit">Send enquiry</button><p id="formStatus" role="status"></p></div>
</form>'''

def cta_band(text="Have a project in mind?", label="Start a Project", href="/contact/"):
    return f'''<section class="sec dark sec--tight"><div class="wrap"><div class="actions" style="justify-content:space-between">
<h2 style="max-width:22ch">{text}</h2><a class="btn" href="{href}">{label}</a></div></div></section>'''

# Enquiry links: each opens the business's own enquiry page with the right service pre-selected.
QUOTE = "/capture-films/quote/"
BRIEF = "/creative-hub/brief/"
CTA = {
    "photography": ("Request a photography quote", f"{QUOTE}?service=photography"),
    "events": ("Request an event quote", f"{QUOTE}?service=events"),
    "weddings": ("Request a wedding quote", f"{QUOTE}?service=weddings"),
    "kukyala": ("Request a Kukyala quote", f"{QUOTE}?service=kukyala"),
    "introduction": ("Request an introduction quote", f"{QUOTE}?service=introduction"),
    "video": ("Request a video quote", f"{QUOTE}?service=video"),
    "design": ("Request a design quote", f"{BRIEF}?service=design"),
    "social": ("Get a content quote", f"{BRIEF}?service=social"),
    "social-management": ("Ask about account management", f"{BRIEF}?service=social-management"),
    "campaign": ("Plan a campaign", f"{BRIEF}?service=campaign"),
}

def cta_link(key):
    label, href = CTA[key]
    return f'<a class="link" href="{href}">{label} &rarr;</a>'

def plain(lst):
    return '<ul class="plain-list">' + "".join(f"<li>{i}</li>" for i in lst) + "</ul>"

# ---------- STRUCTURED DATA ----------
ORG_ID = f"{SITE}/#organization"
ORG_REF = {"@id": ORG_ID}
ORG_ENTITY = {
    "@type": ["Organization", "ProfessionalService"],
    "@id": ORG_ID,
    "name": "Synergy Concepts Hub",
    "url": f"{SITE}/",
    "logo": {
        "@type": "ImageObject",
        "url": f"{SITE}{IMG}logo-mark-light.png",
        "width": 250,
        "height": 256,
    },
    "image": f"{SITE}{IMG}brand-stationery.jpg",
    "description": "Technology company in Kampala, Uganda, and parent company of Synergy Capture Films (photography and video), Synergy Creative Hub (graphic design, branding and content) and Synergy Multimedia Academy (training). Builds business systems, websites, automation and software products.",
    "email": EMAIL,
    "telephone": PHONE_TEL,
    "address": {
        "@type": "PostalAddress",
        "addressLocality": "Kampala",
        "addressCountry": "UG",
    },
    "areaServed": {
        "@type": "Country",
        "name": "Uganda",
    },
    "department": [
        {
            "@type": "Organization",
            "name": "Synergy Capture Films",
            "url": f"{SITE}/capture-films/",
            "description": "Photography and video business of Synergy Concepts Hub in Kampala, Uganda: events, weddings, Kukyala and introduction ceremonies, portraits, studio and product photography, and business video.",
        },
        {
            "@type": "Organization",
            "name": "Synergy Creative Hub",
            "url": f"{SITE}/creative-hub/",
            "description": "Graphic design, brand identity, social media content and campaign production business of Synergy Concepts Hub in Kampala, Uganda.",
        },
    ],
    "subOrganization": {
        "@type": "EducationalOrganization",
        "name": "Synergy Multimedia Academy",
        "url": SMA,
        "description": "Education brand by Synergy Concepts Hub offering creative and digital media courses.",
    },
    "sameAs": [
        "https://www.linkedin.com/company/synergyconceptshub",
        "https://www.instagram.com/synergycapturefilms_weddings",
        "https://www.youtube.com/@synergycapturefilms_ug",
        SMA,
    ],
}
WEBSITE_ENTITY = {
    "@type": "WebSite",
    "@id": f"{SITE}/#website",
    "url": f"{SITE}/",
    "name": "Synergy Concepts Hub",
    "publisher": ORG_REF,
    "inLanguage": "en",
}
HOME_LD = json_ld(ORG_ENTITY, WEBSITE_ENTITY)

TECH = [
    ("01", "Business Systems", "Software for lending, bookings, customer records and daily operations, built around how your business works.", "/technology/#business-systems"),
    ("02", "Web &amp; Digital Platforms", "Websites and online platforms your customers can use, from company sites to booking systems.", "/technology/#web-digital-platforms"),
    ("03", "AI &amp; Automation", "Automation that removes repetitive work, and AI where it genuinely helps.", "/technology/#ai-automation"),
    ("04", "Managed Technology", "Hosting, backups, maintenance and support, so your systems keep running.", "/technology/#managed-technology"),
]
def first(category, group=None):
    its = items(category, group)
    return its[0] if its else None

PRODUCT_ROWS = f'''<div class="rows rows--sm">
<a class="row row--kind" href="/products/#quickcredit"><span class="n">In use</span><span class="t">QuickCredit</span><span class="d">Enterprise lending platform with mobile money integration, credit scoring and real-time analytics.</span><span class="a" aria-hidden="true">&rarr;</span></a>
<a class="row row--kind" href="/downloads/sma-sync/"><span class="n">Early Access</span><span class="t">SMA Sync</span><span class="d">Multicamera footage and separate sound, synchronized while cards copy, then handed to Premiere Pro, Final Cut Pro or DaVinci Resolve.</span><span class="a" aria-hidden="true">&rarr;</span></a>
<a class="row row--kind" href="/products/#recovery-tools"><span class="n">Coming soon</span><span class="t">Creative and media recovery tools</span><span class="d">Tools for creative production, and for recovering and organizing photo and video files.</span><span class="a" aria-hidden="true">&rarr;</span></a>
</div>'''

def any_link(label, href):
    return ext_link(label, href) if href.startswith("http") else f'<a href="{href}">{label}</a>'

def static_img(name, w, h, alt, eager=False):
    load = 'loading="eager" fetchpriority="high"' if eager else 'loading="lazy"'
    return f'<img src="{IMG}{name}" alt="{esc(alt)}" width="{w}" height="{h}" {load} decoding="async">'

def item_by_id(item_id):
    return next((it for it in ITEMS if it["id"] == item_id), None)

def pic_for(item_id, fallback):
    """A portfolio image if that item is approved, otherwise a fallback static image (name, w, h, alt)."""
    it = item_by_id(item_id)
    return img_tag(it, "(max-width: 900px) 100vw, 40vw") if it else static_img(*fallback)

# The four business destinations, as shown on the homepage. Copy states only services the site already offers.
DESTINATIONS = [
    ("sch", "01", "Business software, websites, automation and managed technology, and our own software products, built and supported in Kampala.",
     [("Business Systems", "/technology/#business-systems"), ("Websites &amp; platforms", "/technology/#web-digital-platforms"),
      ("AI &amp; Automation", "/technology/#ai-automation"), ("Products", "/products/")],
     "Go to Concepts Hub",
     static_img("brand-stationery.jpg", 1400, 1400, "Synergy Concepts Hub stationery: notebook, letterhead, business card and mug")),
    ("films", "02", "Photography and video for events, weddings, Kukyala and introduction ceremonies, plus portraits, product shoots and business video.",
     [("Events", "/capture-films/events/"), ("Weddings &amp; Ceremonies", "/capture-films/weddings/"),
      ("Videography", "/capture-films/videography/"), ("Get a Quote", "/capture-films/quote/")],
     "Go to Capture Films",
     pic_for("wed-vannie-5", ("studio-portrait.jpg", 1000, 1500, "Studio portrait by Synergy Capture Films"))),
    ("creative", "03", "Logos and brand identity, company profiles, promotional design, and monthly social media content.",
     [("Design &amp; Branding", "/creative-hub/design/"), ("Social Media Content", "/creative-hub/social-media-content/"),
      ("Campaign Production", "/creative-hub/#campaign-content-production"), ("Send a Brief", "/creative-hub/brief/")],
     "Go to Creative Hub",
     static_img("design-matsen.jpg", 1400, 788, "Company profile designed by Synergy Creative Hub")),
    ("academy", "04", "Practical courses and intakes, monthly masterclasses, Project Lab and holiday programmes for the next generation of creators.",
     [("About the Academy", "/academy/"), ("Courses &amp; admissions", SMA)],
     "Go to the Academy",
     static_img("sma-learning.jpg", 1400, 933, "A student editing photos on a laptop at Synergy Multimedia Academy")),
]

def destinations():
    out = '<div class="bizlist">'
    for key, n, prop, links, go, pic in DESTINATIONS:
        b = BUSINESSES[key]
        lis = "".join(f"<li>{any_link(l, h)}</li>" for l, h in links)
        out += f'''<article class="biz" id="biz-{key}" aria-labelledby="h-biz-{key}">
<div class="biz-head"><span class="n">{n}</span><h3 id="h-biz-{key}"><a href="{b["href"]}">{b["name"]}</a></h3><p class="lbl">{b["tag"]}</p></div>
<div class="biz-body"><p class="biz-prop">{prop}</p><ul class="biz-links">{lis}</ul>
<a class="link" href="{b["href"]}">{go} &rarr;</a></div>
<a class="biz-pic" href="{b["href"]}" tabindex="-1" aria-hidden="true">{pic}</a>
</article>'''
    return out + "</div>"

CLIENTS_STRIP = '''<div class="clients"><div class="wrap"><span class="label">Selected clients</span><span>QuickCredit</span><span>Afrisites</span><span>Octagon Africa</span><span>Elgon Bottling</span><span>Ecotrust</span><span>Diani Art Gallery</span></div></div>''' if SHOW_SELECTED_CLIENTS else '<!-- Selected clients line hidden until client names are approved for public display (SHOW_SELECTED_CLIENTS in build.py) -->'

# Selected work: items flagged "home" in portfolio.json (approved only, even in the preview),
# shown in justified pairs at their native proportions, then one technology project.
def item_page(it):
    if it["category"] == "photography":
        return "/capture-films/weddings/" if it["group"] == "weddings" else "/capture-films/photography/"
    return "/creative-hub/design/"
CAT_LABEL = {"photography": "Photography &middot; Capture Films", "design": "Design &middot; Creative Hub"}

def selected_work():
    picks = sorted((it for it in ITEMS if it.get("home") and it["status"] == "approved"), key=lambda it: it["home"])[:4]
    out = ""
    for i in range(0, len(picks), 2):
        out += '<div class="jrow">'
        for it in picks[i:i + 2]:
            s = _SIZES[it["id"]]["files"]["full"]
            out += (f'<figure class="ji" style="--ar:{s[1] / s[2]:.4f}"><a href="{item_page(it)}">'
                    f'{img_tag(it, "(max-width: 560px) 100vw, 50vw")}</a>'
                    f'<figcaption><b>{esc(it["caption"])}</b><span>{CAT_LABEL[it["category"]]}</span></figcaption></figure>')
        out += "</div>"
    return out

# The SMA Sync launch band: on the home and products pages while SMA Sync is new (Early Access, Nov 2026).
SMA_SYNC_BAND = '''<section class="sma-sync-band" aria-labelledby="sma-sync-band-h" style="background:#141517;color:#ECECEA;border-top:1px solid #2A2B2F;border-bottom:1px solid #2A2B2F">
<div class="wrap" style="display:flex;flex-wrap:wrap;gap:40px;align-items:center;padding-block:56px">
<div style="flex:1 1 380px;min-width:0">
<p style="margin:0 0 14px;display:flex;flex-wrap:wrap;gap:10px;align-items:center"><span style="background:#FF6A00;color:#141517;font-weight:700;font-size:.75rem;letter-spacing:.08em;padding:4px 8px">NEW</span><span style="font-size:.8125rem;letter-spacing:.08em;color:#FF8A3D;font-weight:600">SMA SYNC &middot; EARLY ACCESS</span></p>
<h2 id="sma-sync-band-h" style="margin:0 0 12px;font-family:Sora,Inter,system-ui,sans-serif;font-size:clamp(1.6rem,3vw,2.25rem);line-height:1.15;color:#fff">Every camera and recorder, synchronized while your cards copy.</h2>
<p style="margin:0 0 22px;font-size:1rem;line-height:1.6;color:#C4C4BF;max-width:36rem">Our own software for event and wedding editors. SMA Sync lines up multicamera footage and separate sound, then hands an organised project to Premiere Pro, Final Cut Pro or DaVinci Resolve.</p>
<p style="margin:0;display:flex;flex-wrap:wrap;gap:12px;align-items:center"><a href="/downloads/sma-sync/" style="background:#FF6A00;color:#141517;font-weight:600;padding:12px 20px;text-decoration:none">Discover SMA Sync</a><a href="/contact/?service=products" style="color:#ECECEA;border:1px solid #3A3B40;padding:11px 18px;text-decoration:none">Ask about Early Access</a></p>
</div>
<a href="/downloads/sma-sync/" style="flex:1 1 440px;min-width:0;display:block"><img src="/assets/img/sma-sync/timeline.jpg" alt="SMA Sync's timeline: two cameras and two recorder tracks lined up by sound" width="2559" height="976" loading="lazy" style="display:block;width:100%;height:auto;border:1px solid #2A2B2F"></a>
</div></section>'''

home = f'''
<section class="hero"><div class="wrap">
<p class="eyebrow">Synergy Concepts Hub &middot; Kampala, Uganda</p>
<h1>One company. Four Synergy businesses.</h1>
<p class="lede">Synergy Concepts Hub builds business software, websites and its own software products. Through Synergy Capture Films, Synergy Creative Hub and Synergy Multimedia Academy, it also photographs and films, designs, and trains. Choose the business that fits what you need.</p>
<div class="actions"><a class="btn" href="/contact/">Start a Project</a><a class="link" href="#businesses">Find the right business &darr;</a></div>
</div></section>
{SMA_SYNC_BAND}
{CLIENTS_STRIP}

<section class="sec" id="businesses"><div class="wrap">
{sec_head("01", "Our businesses", "Four businesses, one point of contact.", "Each Synergy business has its own team and its own services. Not sure which one you need? Tell us about the project and we will pass it to the right team.")}
{destinations()}
</div></section>

<section class="sec stone" id="technology"><div class="wrap">
{sec_head("02", "Concepts Hub &middot; Technology", "Systems, platforms and automation, built properly and looked after.")}
{rows(TECH)}
</div></section>

<section class="sec sec--work" id="work"><div class="wrap">
<div class="sel-head"><p class="eyebrow">Selected work</p>
<p class="sel-links"><a class="link" href="/capture-films/photography/">Photography &rarr;</a><a class="link" href="/creative-hub/design/">Design &rarr;</a><a class="link" href="/work/">All work &rarr;</a></p></div>
{selected_work()}
<div class="rows" style="margin-top:48px">
<a class="row row--kind" href="/work/#technology"><span class="n">Business system</span><span class="t">QuickCredit</span><span class="d">Lending platform with mobile money, credit scoring and live analytics.</span><span class="a" aria-hidden="true">&rarr;</span></a>
</div>
</div></section>

<section class="sec stone sec--tight" id="products"><div class="wrap">
{sec_head("03", "Products", "We also build our own software.")}
{PRODUCT_ROWS}
</div></section>

{contact_block()}
'''
page("/", "Synergy Concepts Hub | Technology, Creative & Training in Uganda",
     "Synergy Concepts Hub, Kampala: business software and products, and the parent company of Synergy Capture Films, Synergy Creative Hub and Synergy Multimedia Academy.",
     home, schema=HOME_LD)

# ---------- TECHNOLOGY ----------
def svc(id_, n, title, intro, deliver, suited, work=""):
    w = f'<div><h3 class="lbl">Related work</h3>{work}</div>' if work else ""
    return f'''<article class="svc" id="{id_}"><div class="head"><span class="n">{n}</span><h2>{title}</h2></div>
<div class="body"><p class="lede">{intro}</p>
<div class="cols"><div><h3 class="lbl">What we deliver</h3>{plain(deliver)}</div><div><h3 class="lbl">Suited to</h3><p class="prose">{suited}</p>{"<div style='margin-top:28px'>"+w+"</div>" if w else ""}</div></div></div></article>'''

tech_body = f'''
<section class="page-head"><div class="wrap"><p class="eyebrow">Synergy Concepts Hub &middot; Technology</p>
<h1>Custom business software, websites and systems in Uganda.</h1>
<p class="lede">We design, build and run the software your business depends on. One team, from first conversation to ongoing support.</p></div></section>
<section class="sec"><div class="wrap">
{svc("business-systems","01","Business Systems","Software that follows the way your business already works: lending, bookings, customer records, approvals and reporting.",
 ["Custom business software and internal tools","Client and customer portals","CRM, pipelines and dashboards","Payments and mobile money integration","Reporting and analytics"],
 "Businesses replacing spreadsheets, paper processes or disconnected tools.",
 '<p class="prose"><a class="link" href="/work/#technology">QuickCredit, Solverscreations, Elgon Bottling &rarr;</a></p>')}
{svc("web-digital-platforms","02","Web &amp; Digital Platforms","Websites and platforms your customers can use, from a corporate site to a full booking or e-commerce platform.",
 ["Business and corporate websites","Booking and reservation platforms","Web applications and portals","Content management your team can use","Fast, search-ready structure"],
 "Organisations that need a credible online presence, or want to take bookings and payments online.",
 '<p class="prose"><a class="link" href="/work/#websites">Afrisites, Octagon Africa, Diani Art Gallery &rarr;</a></p>')}
{svc("ai-automation","03","AI &amp; Automation","Automation that removes repeat work, and AI where it genuinely helps.",
 ["Workflow automation across forms, email, spreadsheets and systems","Approval, invoice and notification flows","Integrations between the tools you already use","Reports that update themselves","AI assistants for internal or customer tasks"],
 "Teams spending hours on manual, repeated tasks that follow clear rules.")}
{svc("managed-technology","04","Managed Technology","We keep what we build running, backed up and supported, under one name and one point of contact.",
 ["Managed hosting","Database hosting","Infrastructure management","System maintenance and updates","Backups and recovery","Deployment and operational support","Technical support"],
 "Businesses that want their systems looked after, without hiring an in-house technical team.")}
</div></section>
<section class="sec stone"><div class="wrap">
{sec_head("", "How we work", "Understand, build, support.")}
<ol class="steps">
<li><h3>Understand</h3><p>We start by understanding the business, the problem and what needs to change.</p></li>
<li><h3>Build</h3><p>We design and build practical technology and creative solutions around that need.</p></li>
<li><h3>Support</h3><p>We stay involved where ongoing maintenance, infrastructure or creative support is required.</p></li>
</ol></div></section>
<section class="sec" id="products"><div class="wrap">
{sec_head("", "Products", "Software we build and run ourselves.")}
{PRODUCT_ROWS}
</div></section>
{cta_band("Tell us what you need to build.", "Start a Project", "/contact/?service=technology")}
'''
TECH_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Technology", "/technology/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/technology/#service",
        "name": "Custom Business Software, Websites, AI Automation and Managed Hosting",
        "url": f"{SITE}/technology/",
        "provider": ORG_REF,
        "areaServed": {"@type": "Country", "name": "Uganda"},
        "serviceType": [
            "Custom Business Software & Internal Tools",
            "Business & Corporate Websites",
            "Workflow & AI Automation",
            "Managed Hosting & Infrastructure Support",
        ],
    },
)
page("/technology/", "Custom Software, Websites & Business Systems in Kampala, Uganda",
     "Custom business software, corporate websites, workflow automation and managed hosting built and supported by Synergy Concepts Hub in Kampala, Uganda.",
     tech_body, "/technology/", schema=TECH_LD, biz="sch")

# ---------- BUSINESS SECTION HELPERS ----------
PHOTO_GROUPS = [  # key, title, description, gallery columns
    ("portraits", "Portraits &amp; headshots", "Professional portraits for company profiles, websites and personal branding.", "c3"),
    ("studio", "Studio sessions", "Personal, couple and graduation portraits, photographed in the studio.", "c3"),
    ("product", "Product &amp; brand", "Products, and the people using them, photographed for brand and social media use.", "c3"),
]
WEDDING_GROUPS = [
    ("weddings", "Weddings &amp; ceremonies", "Weddings, introduction ceremonies and traditional ceremonies.", "c3"),
]
DESIGN_GROUPS = [
    ("logos", "Logos &amp; brand identity", "Logos for businesses and organisations, shown flat, as delivered.", "c4"),
    ("profiles", "Company profiles &amp; documents", "Company profiles and presentation slides. Open a profile to read it page by page.", "c2"),
    ("social", "Social &amp; promotional design", "Flyers and social media graphics for products, services and launches.", "c3"),
    ("stationery", "Stationery &amp; collateral", "Stationery and printed collateral.", "c3"),
]

def gallery_sections(category, groups, cta_key):
    """One section per group that has items. Empty groups are left out entirely."""
    out, nav = "", []
    for key, title, desc, cols in groups:
        its = items(category, key)
        if not its:
            continue
        nav.append(f'<a href="#{key}">{title}</a>')
        out += f'''<section class="gsec" id="{key}" aria-labelledby="h-{key}"><div class="gsec-head">
<h2 id="h-{key}" class="h3">{title}</h2><p class="small">{desc}</p></div>
{gallery(its, cols, key)}
<p class="gsec-cta">{cta_link(cta_key)}</p></section>'''
    jump = f'<nav class="jump" aria-label="Categories on this page">{"".join(nav)}</nav>' if len(nav) > 1 else ""
    return jump, out

def svc_pics(its, href):
    if not its:
        return ""
    return '<div class="imgs imgs--native">' + "".join(
        f'<a href="{href}" class="pic">{img_tag(it, "(max-width: 560px) 100vw, 30vw")}{pend(it)}</a>' for it in its[:2]) + "</div>"

def creative_svc(id_, n, title, brand, intro, deliver, suited, pics, links):
    b = f'<p class="eyebrow">{brand}</p>' if brand else ""
    return f'''<article class="svc" id="{id_}"><div class="head"><span class="n">{n}</span><h2>{title}</h2>{b}</div>
<div class="body"><p class="lede">{intro}</p>
<div class="cols"><div><h3 class="lbl">What we deliver</h3>{plain(deliver)}</div><div><h3 class="lbl">Suited to</h3><p class="prose">{suited}</p>
<p class="svc-links">{links}</p></div></div>
{pics}</div></article>'''

def crumb(biz, label):
    b = BUSINESSES[biz]
    return f'<p class="eyebrow"><a href="{b["href"]}" style="text-decoration:none">{b["name"]}</a> &nbsp;/&nbsp; {label}</p>'

def biz_head(biz, h1, lede, actions):
    """Page head for a business landing page: the business name, and its place in the parent company."""
    b = BUSINESSES[biz]
    return f'''<section class="page-head"><div class="wrap"><p class="eyebrow">{b["name"]} &middot; <a href="/" style="text-decoration:none">Part of Synergy Concepts Hub</a></p>
<h1>{h1}</h1>
<p class="lede">{lede}</p>
<div class="actions" style="margin-top:36px">{actions}</div></div></section>'''

BIZ_SUMMARY = {
    "sch": "Business software, websites, automation and our own software products.",
    "films": "Photography and video for events, weddings, Kukyala and introduction ceremonies, and for businesses.",
    "creative": "Brand identity, company profiles, promotional design and social media content.",
    "academy": "Practical courses, masterclasses, Project Lab and holiday programmes.",
}

def other_businesses(key, sec_cls=""):
    out = ""
    for k in BIZ_ORDER:
        if k == key:
            continue
        b = BUSINESSES[k]
        out += (f'<a class="row row--kind" href="{b["href"]}"><span class="n">{b["tag"]}</span><span class="t">{b["name"]}</span>'
                f'<span class="d">{BIZ_SUMMARY[k]}</span><span class="a" aria-hidden="true">&rarr;</span></a>')
    return f'''<section class="sec sec--tight {sec_cls}" id="other-businesses"><div class="wrap">
{sec_head("", "Synergy Concepts Hub", "The other Synergy businesses.")}
<div class="rows rows--sm">{out}</div>
<p style="margin-top:32px"><a class="link" href="/">Synergy Concepts Hub home &rarr;</a></p></div></section>'''

def enquiry_body(biz, label, h1, lede, guide, scope, extra=""):
    """A business's own enquiry page: what to include, contact details, and the shared enquiry form
    limited to that business's services."""
    b = BUSINESSES[biz]
    return f'''
<section class="page-head"><div class="wrap">{crumb(biz, label)}
<h1>{h1}</h1>
<p class="lede">{lede}</p></div></section>
<section class="sec" id="enquiry-form"><div class="wrap"><div class="contact">
<div class="info"><div><h2 class="h3" style="margin-bottom:20px">What to tell us</h2>{plain(guide)}</div>
{CONTACT_DL}{extra}</div>
<div class="form">{form_html(scope, b["name"])}</div>
</div></div></section>'''

def biz_org(key):
    b = BUSINESSES[key]
    return {"@type": "Organization", "name": b["name"], "url": f'{SITE}{b["href"]}', "parentOrganization": ORG_REF}

client_design = [it for it in items("design") if "own brand" not in (it.get("client") or "").lower()]

# ---------- SYNERGY CAPTURE FILMS ----------
# Core offer (confirmed by the business, Oct 2026): photography and videography for events, weddings,
# Kukyala and introduction ceremonies; also portraits, studio and product photography and business video.
# Drone coverage is an optional inclusion in suitable packages, never a standalone service or a guarantee.
# Prices are shown only by the quotation builder at QUOTE, loaded live from the portal's price list
# (portal: /admin/services/capture-films). Do not hard-code prices in these pages.
DRONE_NOTE = ("Drone coverage can be included as an option in suitable photography and videography packages, "
              "where the venue and conditions allow. Ask about it when you request a quote.")

def coverage_options(cta_key, sec_cls="stone"):
    """Photography, videography or both, with drone as an optional extra. No packages or prices are stated."""
    return f'''<section class="sec {sec_cls}" id="coverage"><div class="wrap">
{sec_head("", "Coverage", "Photography, videography or both.", "Coverage, team size and deliverables are agreed with you in the quote.")}
<div class="duo">
<div><p class="lbl">Photography</p><h3>Photographs of the day</h3><p class="prose">Photographers cover the occasion, and you receive edited photographs.</p></div>
<div><p class="lbl">Videography</p><h3>A film of the day</h3><p class="prose">Videographers film the occasion, and you receive an edited film.</p></div>
<div><p class="lbl">Both</p><h3>Photography and video together</h3><p class="prose">One team covering the occasion in photographs and on film.</p></div>
<div><p class="lbl">Optional</p><h3>Drone coverage</h3><p class="prose">{DRONE_NOTE}</p></div>
</div>
<p style="margin-top:40px">{cta_link(cta_key)}</p>
</div></section>'''

FILMS_SERVICES = [
    ("01", "Events", "Corporate events, conferences, celebrations and other occasions, in photographs and on film.",
     "/capture-films/events/", None),
    ("02", "Weddings, Kukyala &amp; Introductions", "Weddings, Kukyala visits and traditional introduction ceremonies such as Kwanjula.",
     "/capture-films/weddings/", item_by_id("wed-brenda-jan") or first("photography", "weddings")),
    ("03", "Portraits, Studio &amp; Product", "Portraits and headshots, studio sessions, and product and brand photography.",
     "/capture-films/photography/", first("photography", "product") or first("photography", "portraits")),
    ("04", "Videography", "Event and ceremony films, business and promotional video, and social media video and Reels.",
     "/capture-films/videography/", None),
]
films_body = f'''
{biz_head("films", "Photography and video for events, weddings and ceremonies.",
  "Synergy Capture Films is the photography and video business of Synergy Concepts Hub in Kampala. We photograph and film events, weddings, Kukyala and introduction ceremonies, and also shoot portraits, products and video for businesses.",
  f'<a class="btn" href="{QUOTE}">Get a Quote</a><a class="link" href="/work/#photography">See our work &rarr;</a>')}
<section class="sec" id="services"><div class="wrap">
{sec_head("", "Services", "What we photograph and film.")}
{img_rows(FILMS_SERVICES)}
<p class="small" style="margin-top:40px">Need regular photos, video and Reels for social media? <a class="link" href="/creative-hub/social-media-content/">Social Media Content &rarr;</a> (produced with Synergy Creative Hub)</p>
</div></section>
<section class="sec stone" id="quotes"><div class="wrap">
{sec_head("", "Quotes", "Every quote starts with the occasion.", "Tell us what you are planning and what you would like covered. We reply within 24 hours with questions or a quote for that coverage.")}
<ol class="steps">
<li><h3>Tell us the occasion</h3><p>An event, a wedding, a Kukyala or an introduction ceremony, or a shoot. Include the date and the location.</p></li>
<li><h3>Choose the coverage</h3><p>Photography, videography or both. Drone coverage can be added to suitable packages where the venue and conditions allow.</p></li>
<li><h3>Receive a quote</h3><p>We confirm the details with you and send a quote for that coverage.</p></li>
</ol>
<!-- The Capture Films quotation builder lives at {QUOTE} (assets/js/quote-builder.js). -->
<div class="actions" style="margin-top:48px"><a class="btn" href="{QUOTE}">Get a Quote</a></div>
</div></section>
{other_businesses("films")}
'''
FILMS_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Capture Films", "/capture-films/")),
    {**biz_org("films"), "@id": f"{SITE}/capture-films/#organization",
     "description": "Photography and video business of Synergy Concepts Hub in Kampala, Uganda: events, weddings, Kukyala and introduction ceremonies, portraits and business video.",
     "areaServed": {"@type": "City", "name": "Kampala"},
     "sameAs": ["https://www.instagram.com/synergycapturefilms_weddings", "https://www.youtube.com/@synergycapturefilms_ug"]},
)
page("/capture-films/", "Synergy Capture Films | Event & Wedding Photography, Kampala",
     "Synergy Capture Films: photography and videography for events, weddings, Kukyala and introduction ceremonies in Kampala, plus portraits and business video.",
     films_body, "/capture-films/", schema=FILMS_LD, og_img=og_from_item("wed-brenda-jan"), biz="films")

# Events
events_body = f'''
<section class="page-head"><div class="wrap">{crumb("films", "Events")}
<h1>Event photography and videography in Kampala.</h1>
<p class="lede">Synergy Capture Films photographs and films corporate events, conferences, celebrations and other occasions, with photography, videography or both.</p>
<div class="actions" style="margin-top:36px"><a class="btn" href="{CTA["events"][1]}">{CTA["events"][0]}</a><a class="link" href="/capture-films/weddings/">Weddings &amp; ceremonies &rarr;</a></div></div></section>
<section class="sec"><div class="wrap">
{svc("events-covered", "01", "Events we cover", "Coverage for business and personal occasions, planned around your programme for the day.",
 ["Corporate events", "Conferences", "Celebrations", "Other occasions"],
 "Organisations recording a conference or corporate event, and families and hosts marking a celebration.")}
</div></section>
{coverage_options("events")}
{cta_band("Planning an event?", CTA["events"][0], CTA["events"][1])}
'''
EVENTS_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Capture Films", "/capture-films/"), ("Events", "/capture-films/events/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/capture-films/events/#service",
        "name": "Event Photography and Videography in Kampala",
        "url": f"{SITE}/capture-films/events/",
        "provider": biz_org("films"),
        "areaServed": {"@type": "City", "name": "Kampala"},
        "serviceType": ["Event Photography", "Event Videography", "Corporate Event Coverage", "Conference Photography and Video"],
    },
)
page("/capture-films/events/", "Event Photography & Videography in Kampala | Synergy Capture Films",
     "Photography and videography for corporate events, conferences, celebrations and other occasions in Kampala by Synergy Capture Films. Request a quote.",
     events_body, "/capture-films/events/", schema=EVENTS_LD, biz="films")

# Portraits, studio and product photography
_jump, _secs = gallery_sections("photography", PHOTO_GROUPS, "photography")
photo_body = f'''
<section class="page-head"><div class="wrap">{crumb("films", "Portraits &amp; Studio")}
<h1>Portrait, studio and product photography in Kampala.</h1>
<p class="lede">Portraits and headshots, studio sessions and product photography by Synergy Capture Films. Select any image to see it larger.</p>
<div class="actions" style="margin-top:36px"><a class="btn" href="{CTA["photography"][1]}">{CTA["photography"][0]}</a><a class="link" href="/capture-films/events/">Events &rarr;</a><a class="link" href="/capture-films/weddings/">Weddings &amp; ceremonies &rarr;</a></div>{_jump}</div></section>
<section class="sec"><div class="wrap">{_secs}</div></section>
{cta_band("Planning a shoot?", CTA["photography"][0], CTA["photography"][1])}
'''
PHOTO_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Capture Films", "/capture-films/"), ("Portraits & Studio", "/capture-films/photography/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/capture-films/photography/#service",
        "name": "Portrait, Studio and Product Photography in Kampala",
        "url": f"{SITE}/capture-films/photography/",
        "provider": biz_org("films"),
        "areaServed": {"@type": "City", "name": "Kampala"},
        "serviceType": ["Corporate Headshots & Portraits", "Studio Photography Sessions", "Product & Brand Photography"],
    },
)
page("/capture-films/photography/", "Portrait & Product Photography in Kampala | Synergy Capture Films",
     "Corporate headshots, professional portraits, studio sessions and product photography in Kampala by Synergy Capture Films, part of Synergy Concepts Hub.",
     photo_body, "/capture-films/photography/", schema=PHOTO_LD, og_img=og_from_item("christine-10"), biz="films")

# Weddings, Kukyala and introduction ceremonies
if not items("photography", "weddings"):
    print("WARNING: no approved wedding images; /capture-films/weddings/ has no gallery")
_jump, _secs = gallery_sections("photography", WEDDING_GROUPS, "weddings")
CEREMONIES = [
    ("weddings", "Weddings", "Wedding ceremonies and receptions."),
    ("kukyala", "Kukyala", "The visit to the bride&rsquo;s family that comes before the introduction."),
    ("introduction", "Introduction ceremonies", "Kwanjula and other traditional introduction ceremonies."),
]
_cer_rows = "".join(
    f'<div class="row row--kind" id="{k}"><span class="n">{n:02d}</span><span class="t">{t}</span>'
    f'<span class="d">{d}<br><a class="link" href="{CTA[k][1]}" style="margin-top:10px">{CTA[k][0]} &rarr;</a></span></div>'
    for n, (k, t, d) in enumerate(CEREMONIES, 1))
wed_body = f'''
<section class="page-head"><div class="wrap">{crumb("films", "Weddings &amp; Ceremonies")}
<h1>Wedding, Kukyala and introduction photography and video.</h1>
<p class="lede">Synergy Capture Films photographs and films weddings, Kukyala visits and traditional introduction ceremonies, with photography, videography or both.</p>
<div class="actions" style="margin-top:36px"><a class="btn" href="{CTA["weddings"][1]}">{CTA["weddings"][0]}</a><a class="link" href="#gallery">See wedding and ceremony work &darr;</a></div></div></section>
<section class="sec" id="ceremonies"><div class="wrap">
{sec_head("", "Ceremonies", "Weddings and the ceremonies before them.")}
<div class="rows rows--sm">{_cer_rows}</div>
<p style="margin-top:40px">Living abroad and coming home for your ceremony? <a class="link" href="/capture-films/diaspora/">How we work with clients abroad &rarr;</a></p>
</div></section>
{coverage_options("weddings")}
<section class="sec" id="gallery"><div class="wrap">{_jump}{_secs}</div></section>
{cta_band("Planning a wedding or ceremony?", CTA["weddings"][0], CTA["weddings"][1])}
'''
WED_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Capture Films", "/capture-films/"), ("Weddings & Ceremonies", "/capture-films/weddings/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/capture-films/weddings/#service",
        "name": "Wedding, Kukyala and Introduction Ceremony Photography and Videography in Kampala",
        "url": f"{SITE}/capture-films/weddings/",
        "provider": biz_org("films"),
        "areaServed": {"@type": "City", "name": "Kampala"},
        "serviceType": ["Wedding Photography", "Wedding Videography", "Kukyala Photography and Video",
                        "Introduction Ceremony (Kwanjula) Photography and Video"],
    },
)
page("/capture-films/weddings/", "Wedding, Kukyala & Introduction Coverage | Synergy Capture Films",
     "Photography and videography for weddings, Kukyala and introduction ceremonies (Kwanjula) in Kampala by Synergy Capture Films. See the work and request a quote.",
     wed_body, "/capture-films/weddings/", schema=WED_LD, og_img=og_from_item("wed-brenda-jan"), biz="films")

# Coming home from abroad (diaspora clients holding their ceremony in Uganda).
# Confirmed by the owner, 23 Oct 2026: live streaming, highlights delivered before the client flies back,
# international payments accepted, and coordination with the client's planner and vendors (Synergy does not
# plan events). Not stated (not confirmed): turnaround in days, payment methods, deposit terms, prices.
WHATSAPP_DIASPORA = ("https://wa.me/256706739311?text=" +
    "Hello%20Synergy%20Capture%20Films%2C%20I%20live%20abroad%20and%20I%27m%20coming%20home%20for%20a%20ceremony.%20"
    "Ceremony%3A%20%20Date%3A%20%20Location%3A%20")
DIASPORA_FAQ = [
    ("Can we book without meeting you in person?",
     "Yes. We agree everything with you on WhatsApp, by phone or by email, wherever you live."),
    ("Can family and friends abroad watch the ceremony?",
     "Yes. We can live stream the ceremony so relatives and friends who cannot travel can watch it as it happens."),
    ("When do we receive our photographs and film?",
     "Your highlights are delivered before you fly back. The full set of edited photographs and the film follow as agreed in your quote."),
    ("Do you plan the ceremony?",
     "No. We do not plan events, but we coordinate with your planner, venue and other vendors so the coverage fits the programme."),
    ("Can we pay from abroad?",
     "Yes. We accept international payments. The payment options are confirmed with your quote."),
    ("Do you cover ceremonies outside Kampala?",
     "Yes. Tell us the location when you request a quote, and travel and accommodation for the team are agreed with you."),
]
_dfaq = "".join(
    f'<div class="row row--kind"><span class="n">{n:02d}</span><span class="t">{q}</span><span class="d">{a}</span></div>'
    for n, (q, a) in enumerate(DIASPORA_FAQ, 1))
diaspora_body = f"""
<section class="page-head"><div class="wrap">{crumb("films", "Coming home from abroad")}
<h1>Coming home for your Kwanjula or wedding? Book your coverage before you fly.</h1>
<p class="lede">For Ugandans living abroad who are coming home to hold an introduction ceremony, a Kukyala or a wedding. Arrange your photography and video from wherever you are, and we are ready when you land.</p>
<div class="actions" style="margin-top:36px">{ext_link("Message us on WhatsApp", WHATSAPP_DIASPORA, "btn")}<a class="link" href="{CTA["introduction"][1]}">{CTA["introduction"][0]} &rarr;</a></div></div></section>
<section class="sec" id="what-you-get"><div class="wrap">
{sec_head("", "For clients abroad", "Everything arranged before you arrive.", "You may only be home for a few weeks. We agree the coverage with you in advance, so the day runs without you having to chase anyone.")}
<div class="duo">
<div><p class="lbl">Coverage</p><h3>Photography, video or both</h3><p class="prose">Photographers and videographers cover your ceremony, and you receive edited photographs and a film. {DRONE_NOTE}</p></div>
<div><p class="lbl">Live streaming</p><h3>Family abroad can watch live</h3><p class="prose">Relatives and friends who cannot travel can watch the ceremony as it happens, wherever they are.</p></div>
<div><p class="lbl">Delivery</p><h3>Highlights before you fly back</h3><p class="prose">Your highlights are ready before your return flight, so you leave Uganda with the day to share.</p></div>
<div><p class="lbl">Coordination</p><h3>We work with your planner and vendors</h3><p class="prose">We do not plan the event. We coordinate with your planner, venue and other vendors so the coverage fits the programme.</p></div>
<div><p class="lbl">Payment</p><h3>Pay from abroad</h3><p class="prose">We accept international payments. The payment options are confirmed with your quote.</p></div>
</div>
<p style="margin-top:40px"><a class="link" href="/capture-films/weddings/#gallery">See our wedding and ceremony work &rarr;</a></p>
</div></section>
<section class="sec stone" id="how-it-works"><div class="wrap">
{sec_head("", "How it works", "Three steps, from abroad to the day.")}
<ol class="steps">
<li><h3>Tell us your plans</h3><p>Message us on WhatsApp or request a quote. Tell us the ceremony, the date, the location in Uganda and when you will be in the country.</p></li>
<li><h3>Confirm from abroad</h3><p>We agree the coverage, live streaming and delivery with you, and you confirm the booking with payment from abroad.</p></li>
<li><h3>Arrive and celebrate</h3><p>We coordinate with your planner and vendors, cover the day, stream it to family abroad and deliver your highlights before you fly back.</p></li>
</ol>
<div class="actions" style="margin-top:48px">{ext_link("Message us on WhatsApp", WHATSAPP_DIASPORA, "btn")}<a class="link" href="{QUOTE}">Get a Quote &rarr;</a></div>
</div></section>
<section class="sec" id="questions"><div class="wrap">
{sec_head("", "Questions", "Booking from abroad.")}
<div class="rows rows--sm">{_dfaq}</div>
</div></section>
{cta_band("Coming home for the holidays? Book early for holiday dates: message us when you know your travel dates.", "Request a quote", CTA["introduction"][1])}
"""
DIASPORA_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Capture Films", "/capture-films/"), ("Coming home from abroad", "/capture-films/diaspora/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/capture-films/diaspora/#service",
        "name": "Kwanjula, Kukyala and Wedding Photography, Video and Live Streaming for Ugandans Abroad",
        "url": f"{SITE}/capture-films/diaspora/",
        "provider": biz_org("films"),
        "areaServed": {"@type": "Country", "name": "Uganda"},
        "audience": {"@type": "Audience", "audienceType": "Ugandans living abroad holding a ceremony in Uganda"},
        "serviceType": ["Introduction Ceremony (Kwanjula) Photography and Video", "Wedding Photography and Video",
                        "Kukyala Photography and Video", "Ceremony Live Streaming"],
    },
    {"@type": "FAQPage", "mainEntity": [
        {"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in DIASPORA_FAQ]},
)
page("/capture-films/diaspora/", "Kwanjula & Weddings for Ugandans Abroad | Synergy Capture Films",
     "Living abroad and coming home for your Kwanjula, Kukyala or wedding? Book photography, video and live streaming from abroad. Highlights before you fly back.",
     diaspora_body, "/capture-films/diaspora/", schema=DIASPORA_LD, og_img=og_from_item("intro-7467"), biz="films")

# Videography (service page; films are published on the YouTube channel, not on this site)
YOUTUBE = "https://www.youtube.com/@synergycapturefilms_ug"
video_body = f'''
<section class="page-head"><div class="wrap">{crumb("films", "Videography")}
<h1>Event, ceremony and business video.</h1>
<p class="lede">Synergy Capture Films films events, weddings and ceremonies, and produces video for businesses: promotional films, campaign content, social media video and Reels, and corporate communication.</p>
<div class="actions" style="margin-top:36px"><a class="btn" href="{CTA["video"][1]}">{CTA["video"][0]}</a>{ext_link("Watch on YouTube", YOUTUBE, "link")}</div></div></section>
<section class="sec"><div class="wrap">
{svc("video-services", "01", "What we film", "Video planned around what it needs to do: record an occasion, promote, launch or explain.",
 ["Events, weddings, Kukyala and introduction ceremonies", "Business and promotional video", "Campaign and product launch video",
  "Social media video and Reels", "Corporate communication and internal video", "Behind-the-scenes and highlights"],
 "Hosts and families recording an occasion, businesses launching a product or campaign, and teams that need video for social media or internal communication.",
 f'<p class="prose">{DRONE_NOTE}</p><p class="prose" style="margin-top:16px">{ext_link("Synergy Capture Films on YouTube", YOUTUBE, "link")}</p>')}
</div></section>
<section class="sec stone"><div class="wrap">
{sec_head("", "Related", "Video alongside other work.")}
<div class="duo">
<div><p class="lbl">Synergy Capture Films</p><h3>Events and ceremonies</h3><p class="prose">Photography and video for events, weddings, Kukyala and introduction ceremonies.</p><p><a class="link" href="/capture-films/events/">Events &rarr;</a> &nbsp; <a class="link" href="/capture-films/weddings/">Weddings &amp; ceremonies &rarr;</a></p></div>
<div><p class="lbl">With Synergy Creative Hub</p><h3>Monthly social media content</h3><p class="prose">Short-form video, photos and graphics for your channels, planned and produced each month.</p><p><a class="link" href="/creative-hub/social-media-content/">Social Media Content &rarr;</a></p></div>
</div></div></section>
{cta_band("Need a video made?", CTA["video"][0], CTA["video"][1])}
'''
VIDEO_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Capture Films", "/capture-films/"), ("Videography", "/capture-films/videography/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/capture-films/videography/#service",
        "name": "Event, Ceremony and Business Video Production in Kampala",
        "url": f"{SITE}/capture-films/videography/",
        "provider": biz_org("films"),
        "areaServed": {"@type": "City", "name": "Kampala"},
        "serviceType": ["Event & Ceremony Videography", "Business & Promotional Video", "Social Media Video & Reels",
                        "Corporate Communication Video"],
    },
)
page("/capture-films/videography/", "Event & Business Videography in Kampala | Synergy Capture Films",
     "Videography for events, weddings, Kukyala and introduction ceremonies, plus promotional, social media and corporate video in Kampala by Synergy Capture Films.",
     video_body, "/capture-films/videography/", schema=VIDEO_LD, biz="films")

# Quote request: the Capture Films quotation builder (assets/js/quote-builder.js) plus the simple form.
# The builder loads the price list from the portal (/api/quote/catalog) and stays hidden if it cannot;
# the simple enquiry form below always works. Both post to the portal's /api/quote.
_guide = ["The occasion: an event, a wedding, a Kukyala or an introduction ceremony, a portrait or product shoot, or business video",
          "The date, or how flexible it is, and the location",
          "What you would like covered: photography, videography or both, and roughly for how long",
          "Whether you would like drone coverage considered (available in suitable packages, where the venue and conditions allow)",
          "What you need at the end: edited photographs, a film, or both"]
quote_body = f'''
<section class="page-head"><div class="wrap">{crumb("films", "Get a Quote")}
<h1>Request a quote from Synergy Capture Films.</h1>
<p class="lede">Tell us about the occasion. We reply within 24 hours with questions or a quotation.</p></div></section>
<section class="sec" id="builder" hidden data-api="{PORTAL}"><div class="wrap">
<div class="qb-intro"><p class="eyebrow">Quotation builder</p>
<p class="prose">Choose your event, the services and any extras to see an itemised estimate, then send it to our team. This is a quotation request: nothing is booked or charged.</p></div>
<div id="qb"></div>
<p style="margin-top:48px"><button type="button" class="link" id="simple-toggle" hidden aria-expanded="false" aria-controls="enquiry-form">Prefer to describe it in your own words? Use the simple form</button></p>
</div></section>
<section class="sec" id="enquiry-form"><div class="wrap"><div class="contact">
<div class="info"><div><h2 class="h3" style="margin-bottom:20px">What to tell us</h2>{plain(_guide)}</div>
{CONTACT_DL}</div>
<div class="form">{form_html(["films"], BUSINESSES["films"]["name"])}</div>
</div></div></section>
'''
QUOTE_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Capture Films", "/capture-films/"), ("Get a Quote", QUOTE)),
    {"@type": "ContactPage", "@id": f"{SITE}{QUOTE}#webpage", "name": "Request a quote from Synergy Capture Films",
     "url": f"{SITE}{QUOTE}", "about": biz_org("films")},
)
page(QUOTE, "Request a Photography or Video Quote | Synergy Capture Films",
     "Request a photography or videography quote from Synergy Capture Films for an event, wedding, Kukyala, introduction ceremony, portrait shoot or business video.",
     quote_body, QUOTE, schema=QUOTE_LD, biz="films", extra_js=(("quote-builder", "qb"),))

# ---------- SYNERGY CREATIVE HUB ----------
creative_body = f'''
{biz_head("creative", "Brand identity, design and content for businesses.",
  "Synergy Creative Hub is the design and creative production business of Synergy Concepts Hub: logos and brand identity, company profiles, promotional design, social media content and campaign production.",
  f'<a class="btn" href="{BRIEF}">Send a Brief</a><a class="link" href="/creative-hub/design/">See design work &rarr;</a>')}
<section class="sec" id="services"><div class="wrap">
<nav class="jump" aria-label="Creative Hub services" style="margin:0 0 56px"><a href="#graphic-design">Graphic Design &amp; Branding</a><a href="#social-media-content">Social Media Content</a><a href="#campaign-content-production">Campaign &amp; Content Production</a></nav>
{creative_svc("graphic-design", "01", "Graphic Design &amp; Branding", "",
  "Branding and materials that make a business look established and consistent.",
  ["Logos and brand identity", "Company profiles and presentations", "Marketing materials and flyers", "Corporate communication and reports", "Social media graphics"],
  "Businesses launching or refreshing a brand, and teams that need documents and promotional material to match it.",
  svc_pics(client_design, "/creative-hub/design/"),
  '<a class="link" href="/creative-hub/design/">See design work &rarr;</a>' + cta_link("design"))}
{creative_svc("social-media-content", "02", "Social Media Content", "",
  "Business photography, video and short-form content for the platforms your customers use, produced in one session a month.",
  ["Business photography", "Business video", "Short-form content for Reels, Shorts and TikTok", "Product and content shoots", "Visual content sized for each platform"],
  "Businesses that want a steady supply of their own photos and videos rather than stock images. Account management is a separate service.",
  svc_pics(items("design", "social"), "/creative-hub/social-media-content/"),
  '<a class="link" href="/creative-hub/social-media-content/">How it works &rarr;</a>' + cta_link("social"))}
{creative_svc("campaign-content-production", "03", "Campaign &amp; Content Production", "",
  "Content for launches, promotions and corporate communication, planned and produced as one piece of work.",
  ["Campaign photography and video", "Product launch content", "Corporate communication and internal video", "Promotional films", "Behind-the-scenes and highlights"],
  "Launches, promotions and announcements that need photography, video and design produced together.",
  "", cta_link("campaign"))}
<p class="small" style="margin-top:48px">Looking for photography or video on its own? <a class="link" href="/capture-films/">Synergy Capture Films &rarr;</a></p>
</div></section>
{cta_band("Need design or content for your business?", "Send a Brief", BRIEF)}
{other_businesses("creative")}
'''
CREATIVE_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Creative Hub", "/creative-hub/")),
    {**biz_org("creative"), "@id": f"{SITE}/creative-hub/#organization",
     "description": "Graphic design, brand identity, social media content and campaign production business of Synergy Concepts Hub in Kampala, Uganda.",
     "areaServed": {"@type": "City", "name": "Kampala"}},
    {
        "@type": "Service",
        "@id": f"{SITE}/creative-hub/#service",
        "name": "Graphic Design, Brand Identity, Social Media Content and Campaign Production",
        "url": f"{SITE}/creative-hub/",
        "provider": {"@id": f"{SITE}/creative-hub/#organization"},
        "areaServed": {"@type": "City", "name": "Kampala"},
        "serviceType": ["Graphic Design & Brand Identity", "Social Media Content Production", "Campaign & Content Production"],
    },
)
page("/creative-hub/", "Synergy Creative Hub | Design, Branding & Content in Kampala",
     "Synergy Creative Hub: logo and brand identity design, company profiles, promotional design, social media content and campaign production in Kampala.",
     creative_body, "/creative-hub/", schema=CREATIVE_LD, og_img=og_from_item("matsen-01"), biz="creative")

# Design & branding
_jump, _secs = gallery_sections("design", DESIGN_GROUPS, "design")
design_body = f'''
<section class="page-head"><div class="wrap">{crumb("creative", "Design &amp; Branding")}
<h1>Graphic design, brand identity and company profiles.</h1>
<p class="lede">Logos, company profiles and promotional design by Synergy Creative Hub. Work for clients is credited to the client; Synergy&rsquo;s own brands are labelled as such. Select any design to see it larger.</p>
<div class="actions" style="margin-top:36px"><a class="btn" href="{CTA["design"][1]}">{CTA["design"][0]}</a></div>{_jump}</div></section>
<section class="sec"><div class="wrap">{_secs}</div></section>
{cta_band("Need a brand or a document designed?", CTA["design"][0], CTA["design"][1])}
'''
DESIGN_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Creative Hub", "/creative-hub/"), ("Design & Branding", "/creative-hub/design/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/creative-hub/design/#service",
        "name": "Graphic Design, Logo Design, Brand Identity and Company Profiles in Kampala",
        "url": f"{SITE}/creative-hub/design/",
        "provider": biz_org("creative"),
        "areaServed": {"@type": "City", "name": "Kampala"},
        "serviceType": [
            "Logo Design & Brand Identity",
            "Company Profiles & Presentation Design",
            "Social Media & Promotional Graphics",
            "Corporate Stationery & Collateral",
        ],
    },
)
page("/creative-hub/design/", "Graphic Design and Branding in Kampala | Synergy Creative Hub",
     "Logo design, brand identity, company profiles, presentations and promotional design in Kampala by Synergy Creative Hub, part of Synergy Concepts Hub.",
     design_body, "/creative-hub/design/", schema=DESIGN_LD, og_img=og_from_item("matsen-01"), biz="creative")

# Social media content
_social = items("design", "social")
_social_examples = f'''<section class="sec stone" id="examples"><div class="wrap">
{sec_head("", "Examples", "Graphics made for social media.")}
{gallery(_social, "c3", "social")}
</div></section>''' if _social else ""
_split_pic = first("photography", "product")
sm_body = f'''
<section class="page-head"><div class="wrap">{crumb("creative", "Social Media Content")}
<h1>Monthly social media content production for businesses.</h1>
<p class="lede">We plan, shoot and edit the photos, videos and graphics your business needs for social media in one monthly recording session. You post them when it suits you.</p>
<p class="small" style="margin-top:20px">A shared service: Synergy Creative Hub designs the graphics, carousels and branded templates; <a class="link" href="/capture-films/videography/">Synergy Capture Films</a> shoots the photos, video and Reels.</p>
<div class="actions" style="margin-top:36px"><a class="btn" href="{CTA["social"][1]}">{CTA["social"][0]}</a></div></div></section>
<section class="sec"><div class="wrap">
{sec_head("", "How it works", "Plan, record, deliver.")}
<ol class="steps">
<li><h3>Plan</h3><p>We agree a monthly content plan around your offers, products and calendar.</p></li>
<li><h3>Record</h3><p>One recording session produces a month of material.</p></li>
<li><h3>Deliver</h3><p>Edited videos and designed graphics, sized for each platform and ready to post.</p></li>
</ol></div></section>
<section class="sec stone"><div class="wrap"><div class="split">
<div class="pic pic--native">{img_tag(_split_pic, "(max-width: 900px) 100vw, 50vw") if _split_pic else ""}</div>
<div class="txt"><p class="eyebrow">What you get</p><h2>Content built for business, not just for likes.</h2>
{plain(["Monthly content plan","Recording session with lighting, audio and direction","Short-form videos for Reels, Shorts and TikTok","Graphic designs and promotional flyers","Files sized for each platform"])}
</div></div></div></section>
{_social_examples}
<section class="sec" id="services"><div class="wrap">
{sec_head("", "Two services", "Producing content and managing accounts are separate.")}
<div class="duo">
<div><p class="lbl">Core service</p><h3>Content production</h3><p class="prose">We plan, record, edit and design your content and deliver ready-to-post files. You publish them on your own accounts.</p><p>{cta_link("social")}</p></div>
<div><p class="lbl">Separate add-on</p><h3>Account management</h3><p class="prose">If you would also like us to look after your accounts, we scope that separately with you: which platforms, and what we handle. Nothing is included until it has been agreed with you.</p><p>{cta_link("social-management")}</p></div>
</div></div></section>
<section class="sec stone sec--tight" id="pricing"><div class="wrap">
{sec_head("", "Pricing", "Quoted after a short consultation.", "We agree what will be produced each month, then send a quote. Fixed packages with starting prices are being finalised.")}
<div class="actions"><a class="btn" href="{CTA["social"][1]}">Request a quote</a></div>
</div></section>
'''
SOCIAL_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Creative Hub", "/creative-hub/"), ("Social Media Content", "/creative-hub/social-media-content/")),
    {
        "@type": "Service",
        "@id": f"{SITE}/creative-hub/social-media-content/#service",
        "name": "Social Media Content Production for Businesses in Kampala",
        "url": f"{SITE}/creative-hub/social-media-content/",
        "provider": biz_org("creative"),
        "areaServed": {"@type": "City", "name": "Kampala"},
        "serviceType": [
            "Monthly Social Media Content Production",
            "Short-Form Video Production (Reels, Shorts, TikTok)",
            "Social Media Graphic Design",
            "Social Media Account Management",
        ],
    },
)
page("/creative-hub/social-media-content/", "Social Media Content Production in Kampala | Synergy Creative Hub",
     "Business photography, short-form video and graphic design for social media, planned and recorded in one monthly session in Kampala, Uganda.",
     sm_body, "/creative-hub/social-media-content/", schema=SOCIAL_LD, og_img=og_from_item("flyer-watches-2"), biz="creative")

# Brief
brief_body = enquiry_body("creative", "Send a Brief", "Send a brief to Synergy Creative Hub.",
    "Tell us what you need designed or produced. A short description is enough: we reply within 24 hours with questions or a quote.",
    ["What you need: a logo or brand identity, a company profile, promotional design, social media content or a campaign",
     "Where it will be used: print, social media, presentations or your website",
     "Your deadline, if you have one",
     "Any brand material you already have, such as a logo, colours or earlier documents"],
    ["creative"])
BRIEF_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Creative Hub", "/creative-hub/"), ("Send a Brief", BRIEF)),
    {"@type": "ContactPage", "@id": f"{SITE}{BRIEF}#webpage", "name": "Send a brief to Synergy Creative Hub",
     "url": f"{SITE}{BRIEF}", "about": biz_org("creative")},
)
page(BRIEF, "Send a Design or Content Brief | Synergy Creative Hub",
     "Send a brief to Synergy Creative Hub for brand identity, company profiles, promotional design, social media content or campaign production in Kampala.",
     brief_body, BRIEF, schema=BRIEF_LD, biz="creative")

# ---------- SYNERGY MULTIMEDIA ACADEMY ----------
# The Academy's courses, intakes, admissions and applications live on its own website (SMA). This page
# introduces the Academy within the group and refers visitors to that site. It never collects applications,
# shows fees or reproduces the Academy's admissions workflow.
# Destinations verified by rendering each page on 21 Oct 2026. The Academy site shows its homepage for any
# unknown path, so only these verified paths may be linked. Intake dates and masterclass speakers are NOT
# copied here: they change, and this page is only rebuilt by hand. The linked pages always show the current ones.
SMA_PAGES = {
    "programs": SMA + "programs",          # programme catalogue: regular, holiday, bootcamp, corporate
    "intake": SMA + "intake",              # admissions: open intakes and application links
    "masterclass": SMA + "masterclass",    # monthly masterclass (The Creative Talk Series)
    "project-lab": SMA + "project-lab",    # Project Lab
    "holiday": SMA + "holiday-programs",   # holiday programmes
}
ACADEMY_HIGHLIGHTS = [
    ("Courses &amp; intakes", "Courses and upcoming intakes",
     "Practical programmes in photography, video production, graphic design, animation, social media, UI/UX design and AI for creatives. Intakes open during the year: the Academy&rsquo;s admissions page shows which are open now and when applications close.",
     [("Browse programmes", "programs"), ("See open intakes and apply", "intake")]),
    ("Masterclasses", "The SMA Monthly Masterclass",
     "A monthly talk series, The Creative Talk Series, where Uganda&rsquo;s creatives, entrepreneurs and innovators share their experience with the next generation. The Academy announces each session&rsquo;s date and speaker.",
     [("About the masterclass", "masterclass")]),
    ("Project Lab", "Project Lab",
     "Practical projects with mentorship, for turning skills into professional, portfolio-ready work. Courses teach the skills; Project Lab puts them to work.",
     [("Explore Project Lab", "project-lab")]),
    ("Holiday &amp; other programmes", "Holiday programmes, bootcamps and corporate training",
     "Short practical programmes for students and beginners during the school holidays, plus bootcamps and corporate training listed in the programme catalogue.",
     [("Holiday programmes", "holiday"), ("All programmes", "programs")]),
]

def academy_highlights():
    out = ""
    for lbl, title, text, links in ACADEMY_HIGHLIGHTS:
        ls = " &nbsp; ".join(ext_link(l, SMA_PAGES[k], "link") for l, k in links)
        out += f'<div><p class="lbl">{lbl}</p><h3>{title}</h3><p class="prose">{text}</p><p>{ls}</p></div>'
    return f'<div class="duo">{out}</div>'

academy_body = f'''
{biz_head("academy", "Practical courses in creative and digital media.",
  "Synergy Multimedia Academy is the education business of Synergy Concepts Hub: practical courses, holiday programmes, masterclasses and project-based learning for the next generation of creators. Courses, intakes and applications are on the Academy&rsquo;s own website.",
  ext_link("Visit the Academy website", SMA, "btn") + '<a class="link" href="#highlights">Highlights &darr;</a>')}
<section class="sec" id="highlights"><div class="wrap">
{sec_head("", "Highlights", "Courses, masterclasses, projects and programmes.", "Full details, fees and registration are on the Academy website.")}
{academy_highlights()}
</div></section>
<section class="sec stone" id="teaches"><div class="wrap"><div class="split">
<div class="pic">{static_img("sma-learning.jpg", 1400, 933, "A student editing photos on a laptop at Synergy Multimedia Academy")}</div>
<div class="txt"><p class="eyebrow">What the Academy teaches</p><h2>Photography, film, design and more.</h2>
{plain(["Photography", "Video production", "Graphic design", "Animation", "Social media", "UI/UX design", "AI for creatives"])}
<p class="small">Built by Synergy Concepts Hub, <a class="link" href="/products/#sma-sync">SMA Sync</a> is media synchronization software used by the Academy.</p>
</div></div></div></section>
{other_businesses("academy")}
'''
ACADEMY_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Synergy Multimedia Academy", "/academy/")),
    {"@type": "EducationalOrganization", "@id": f"{SITE}/academy/#organization", "name": "Synergy Multimedia Academy",
     "url": SMA, "parentOrganization": ORG_REF,
     "description": "Education business of Synergy Concepts Hub offering practical courses, holiday programmes, masterclasses and Project Lab."},
)
page("/academy/", "Synergy Multimedia Academy | Creative & Digital Media Training",
     "Synergy Multimedia Academy, part of Synergy Concepts Hub: practical courses and intakes, monthly masterclasses, Project Lab and holiday programmes in Kampala.",
     academy_body, "/academy/", schema=ACADEMY_LD, og_img=(f"{IMG}sma-learning.jpg", 1400, 933, "A student editing photos on a laptop at Synergy Multimedia Academy"), biz="academy")

# ---------- PRODUCTS ----------
prod_body = f'''
<section class="page-head"><div class="wrap"><p class="eyebrow">Synergy Concepts Hub &middot; Products</p>
<h1>Software products built by Synergy Concepts Hub.</h1>
<p class="lede">Alongside client systems and creative work, Synergy Concepts Hub develops and maintains its own software products in Kampala, Uganda.</p></div></section>
{SMA_SYNC_BAND}
<section class="sec"><div class="wrap">
<div class="cards">
<div class="card" id="quickcredit"><span class="k">In use &middot; Financial systems</span><h2 class="h3">QuickCredit</h2><p>Enterprise lending and credit management platform built for lending operations, combining borrower workflows, mobile money integration, credit scoring and real-time analytics.</p><p class="small"><a class="link" href="https://quickcreditclientportal.netlify.app/home" target="_blank" rel="noopener">View QuickCredit platform &#8599;</a></p></div>
<div class="card" id="sma-sync"><span class="k">Early Access &middot; Media workflows</span><h2 class="h3">SMA Sync</h2><p>Synchronizes multicamera footage and separate sound while your cards copy, then hands an organised project to Premiere Pro, Final Cut Pro or DaVinci Resolve. In private Early Access for Windows.</p><p class="small"><a class="link" href="/downloads/sma-sync/">About SMA Sync &rarr;</a> <!-- Early Access: invitation-only. No download, installer, purchase, pricing or sign-up links on the public site, and no link to the licensing dashboard. --></p></div>
<div class="card" id="recovery-tools"><span class="k">Coming soon</span><h2 class="h3">Creative &amp; Media Recovery Tools</h2><p>Practical utilities for creative production teams to organize, verify and recover photo and video files from studio and field shoots.</p></div>
</div>
<div class="prose" style="margin-top:72px">
<p>Each product grows out of real operational needs in business finance, media production and creative education. Dedicated product documentation and release details are published as products open to external organisations.</p>
</div>
</div></section>
<section class="sec stone sec--tight"><div class="wrap"><div class="actions" style="justify-content:space-between"><p class="prose">Interested in QuickCredit or our software products?</p><a class="link" href="/contact/?service=products">Get in touch &rarr;</a></div></div></section>
'''
PRODUCTS_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Products", "/products/")),
    {
        "@type": "ItemList",
        "@id": f"{SITE}/products/#list",
        "name": "Software Products by Synergy Concepts Hub",
        "itemListElement": [
            {
                "@type": "ListItem",
                "position": 1,
                "item": {
                    "@type": "SoftwareApplication",
                    "name": "QuickCredit",
                    "applicationCategory": "BusinessApplication",
                    "operatingSystem": "Web",
                    "url": f"{SITE}/products/#quickcredit",
                    "description": "Enterprise lending platform with mobile money integration, credit scoring and real-time analytics.",
                    "creator": ORG_REF,
                },
            },
            {
                "@type": "ListItem",
                "position": 2,
                "item": {
                    "@type": "SoftwareApplication",
                    "name": "SMA Sync",
                    "applicationCategory": "MultimediaApplication",
                    "url": f"{SITE}/downloads/sma-sync/",
                    "operatingSystem": "Windows 10, Windows 11",
                    "description": "Synchronizes multicamera footage and separate sound while cards copy, and hands a project to Premiere Pro, Final Cut Pro or DaVinci Resolve.",
                    "creator": ORG_REF,
                },
            },
        ],
    },
)
page("/products/", "Software Products: QuickCredit & SMA Sync | Synergy Concepts",
     "Proprietary software products built by Synergy Concepts Hub in Uganda, including the QuickCredit lending platform and SMA Sync media workflow tool.",
     prod_body, "/products/", schema=PRODUCTS_LD, biz="sch")

# ---------- SMA SYNC (product page, /downloads/sma-sync/ as approved) ----------
# Early Access rule: invitation-only. No download button, installer link, pricing or sign-up, and no link to
# licensing.synergyconceptshub.com. The page keeps SMA Sync's own dark look inside the SCH layout.
# Screenshots: assets/img/sma-sync/ (from build 78; footage shown with permission).
SMA_SYNC_BODY = r'''<div class="sma-sync-page" style="background: #141517; color: #ECECEA; font-family: Inter, system-ui, sans-serif">
<!-- ===================== Hero ===================== -->
<section style="border-bottom: 1px solid #2A2B2F">
  <div style="max-width: 1200px; margin: 0 auto; padding: 28px 24px 72px">
    <p style="margin: 0 0 40px; font-size: 13px; color: #8E8E89"><a href="/products/" style="color: #8E8E89; text-decoration: none">Products</a>  /  <span style="color: #ECECEA">SMA Sync</span></p>
    <div style="display: flex; flex-wrap: wrap; gap: 56px; align-items: center">
      <div style="flex: 1 1 440px; min-width: 0; display: flex; flex-direction: column; gap: 24px">
        <div style="display: flex; align-items: center; gap: 14px">
          <svg width="52" height="52" viewBox="0 0 64 64" aria-hidden="true">
            <rect width="64" height="64" fill="#1C1D20"></rect>
            <rect x="9.3" y="18.65" width="3.4" height="5.7" fill="#FF6A00"></rect><rect x="14.55" y="15.61" width="3.4" height="11.78" fill="#FF6A00"></rect><rect x="19.8" y="17.23" width="3.4" height="8.55" fill="#FF6A00"></rect><rect x="25.05" y="12.47" width="3.4" height="18.05" fill="#FF6A00"></rect><rect x="30.3" y="14.85" width="3.4" height="13.3" fill="#FF6A00"></rect><rect x="35.55" y="12" width="3.4" height="19" fill="#FF6A00"></rect><rect x="40.8" y="16.27" width="3.4" height="10.45" fill="#FF6A00"></rect><rect x="46.05" y="13.9" width="3.4" height="15.2" fill="#FF6A00"></rect><rect x="51.3" y="17.89" width="3.4" height="7.22" fill="#FF6A00"></rect>
            <rect x="9.3" y="39.65" width="3.4" height="5.7" fill="#ECECEA"></rect><rect x="14.55" y="36.61" width="3.4" height="11.78" fill="#ECECEA"></rect><rect x="19.8" y="38.23" width="3.4" height="8.55" fill="#ECECEA"></rect><rect x="25.05" y="33.48" width="3.4" height="18.05" fill="#ECECEA"></rect><rect x="30.3" y="35.85" width="3.4" height="13.3" fill="#ECECEA"></rect><rect x="35.55" y="33" width="3.4" height="19" fill="#ECECEA"></rect><rect x="40.8" y="37.27" width="3.4" height="10.45" fill="#ECECEA"></rect><rect x="46.05" y="34.9" width="3.4" height="15.2" fill="#ECECEA"></rect><rect x="51.3" y="38.89" width="3.4" height="7.22" fill="#ECECEA"></rect>
          </svg>
          <div style="font-family: Sora, Inter, system-ui, sans-serif; line-height: 1">
            <div style="font-weight: 700; font-size: 26px; letter-spacing: 0.06em">SMA</div>
            <div style="font-weight: 500; font-size: 22px; letter-spacing: 0.32em; color: #FF6A00; margin-top: 4px">SYNC</div>
          </div>
        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 10px">
          <span style="border: 1px solid #FF6A00; color: #FF8A3D; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; padding: 6px 10px">EARLY ACCESS — PRIVATE TESTING</span>
          <span style="border: 1px solid #3A3B40; color: #A3A39E; font-size: 12px; font-weight: 600; letter-spacing: 0.08em; padding: 6px 10px">WINDOWS</span>
        </div>
        <h1 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: clamp(2.4rem, 5vw, 4rem); line-height: 1.04; letter-spacing: -0.01em">Synchronize intelligently.<br>Edit freely. <span style="color: #FF6A00">Stay in sync.</span></h1>
        <p style="margin: 0; font-size: 18px; line-height: 1.6; color: #C4C4BF; max-width: 34rem">Multicamera footage and separate sound, synchronized while your cards are still copying, then handed straight to Premiere Pro, Final Cut Pro or DaVinci Resolve.</p>
        <div style="display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin-top: 8px">
          <a href="/contact/?service=products" style="background: #FF6A00; color: #141517; font-weight: 600; font-size: 15px; padding: 14px 22px; text-decoration: none">Ask about Early Access</a>
          <a href="#early-access" style="border: 1px solid #3A3B40; color: #ECECEA; font-weight: 500; font-size: 15px; padding: 13px 20px; text-decoration: none">How Early Access works</a>
          <a href="#film" style="color: #FF8A3D; font-weight: 500; font-size: 15px; padding: 13px 4px; text-decoration: none">▶ Watch the 2-minute film</a>
        </div>
        <p style="margin: 0; font-size: 13px; color: #8E8E89">Invitation-only. There's no public download during Early Access.</p>
      </div>

      <!-- hero visual: tracks lined up by sound -->
      <div role="img" aria-label="Three cameras and one audio recorder, lined up by their sound on a shared timeline" style="flex: 1 1 460px; min-width: 0; background: #1C1D20; border: 1px solid #2A2B2F; padding: 24px">
        <div style="display: flex; justify-content: space-between; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 11px; color: #8E8E89; padding-left: 96px; margin-bottom: 14px">
          <span>14:02</span><span>14:03</span><span>14:04</span><span>14:05</span>
        </div>
        <div style="display: flex; flex-direction: column; gap: 10px">
            <div style="display: flex; align-items: center; gap: 12px">
              <span style="width: 84px; flex: none; font-size: 13px; color: #C4C4BF">EOS R6</span>
              <div style="flex: 1; min-width: 0; height: 40px; background: #232428; position: relative; overflow: hidden">
                <div style="position:absolute;top:0;bottom:0;left:6%;width:38%;background:#FF6A00;display:flex;align-items:center;padding-left:6px;overflow:hidden"><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:20px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:28px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:27px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:23px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:28px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:30px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:28px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:13px;background:#2A1404;opacity:.85"></span></div>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 12px">
              <span style="width: 84px; flex: none; font-size: 13px; color: #C4C4BF">Camera B</span>
              <div style="flex: 1; min-width: 0; height: 40px; background: #232428; position: relative; overflow: hidden">
                <div style="position:absolute;top:0;bottom:0;left:24%;width:50%;background:#FF6A00;display:flex;align-items:center;padding-left:6px;overflow:hidden"><span style="display:inline-block;width:2px;margin-right:3px;height:15px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:20px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:13px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:25px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:22px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:15px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:23px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:18px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:23px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:18px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:19px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:27px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:19px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:18px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:27px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:22px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:28px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:30px;background:#2A1404;opacity:.85"></span></div>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 12px">
              <span style="width: 84px; flex: none; font-size: 13px; color: #C4C4BF">Drone</span>
              <div style="flex: 1; min-width: 0; height: 40px; background: #232428; position: relative; overflow: hidden">
                <div style="position:absolute;top:0;bottom:0;left:55%;width:22%;background:#C9661F;display:flex;align-items:center;padding-left:6px;overflow:hidden"><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:26px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:26px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:20px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:15px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:18px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:26px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:22px;background:#2A1404;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#2A1404;opacity:.85"></span></div>
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 12px">
              <span style="width: 84px; flex: none; font-size: 13px; color: #C4C4BF">Recorder</span>
              <div style="flex: 1; min-width: 0; height: 40px; background: #232428; position: relative; overflow: hidden">
                <div style="position:absolute;top:0;bottom:0;left:2%;width:94%;background:#3FB57A;display:flex;align-items:center;padding-left:6px;overflow:hidden"><span style="display:inline-block;width:2px;margin-right:3px;height:19px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:22px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:13px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:27px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:25px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:26px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:20px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:13px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:15px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:29px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:19px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:15px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:26px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:23px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:13px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:20px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:19px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:26px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:22px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:27px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:22px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:18px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:20px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:19px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:6px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:22px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:26px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:12px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:27px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:20px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:8px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:17px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:11px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:25px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:16px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:7px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:24px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:13px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:21px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:28px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:15px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:10px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:30px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:14px;background:#0F2A1C;opacity:.85"></span><span style="display:inline-block;width:2px;margin-right:3px;height:9px;background:#0F2A1C;opacity:.85"></span></div>
              </div>
            </div>

        </div>
        <div style="display: flex; flex-wrap: wrap; gap: 8px 20px; margin-top: 18px; font-size: 13px; color: #A3A39E">
          <span style="display: flex; align-items: center; gap: 8px"><span style="width: 8px; height: 8px; background: #3FB57A; display: inline-block"></span>Locked by sound</span>
          <span>3 cameras · 1 recorder · lined up to the frame</span>
        </div>
      </div>
    </div>
  </div>
</section>

<!-- ===================== The film ===================== -->
<section id="film" style="border-bottom: 1px solid #2A2B2F; background: #18191B">
  <div style="max-width: 1200px; margin: 0 auto; padding: 72px 24px">
    <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">THE FILM · 2 MINUTES</p>
    <h2 style="margin: 0 0 28px; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15; max-width: 44rem">From the camera card to a cut, in two minutes.</h2>
    <video src="/assets/video/sma-sync-film.mp4" poster="/assets/img/sma-sync/sma-sync-film-poster.jpg" controls playsinline preload="none" width="1920" height="1080" aria-label="SMA Sync product film, 2 minutes 16 seconds, with voice-over and captions: copying and proving the cards, syncing, messy shoots, reviewing the day, the hand-over to Premiere Pro, Check Premiere and Sync Guard, and keeping footage private" style="display: block; width: 100%; height: auto; border: 1px solid #2A2B2F; background: #141517; box-shadow: 0 30px 80px rgba(0,0,0,0.45)"></video>
    <p style="margin: 10px 0 0; font-size: 13px; color: #8E8E89">With voice-over and on-screen captions. 10.6 MB.</p>
  </div>
</section>

<!-- ===================== What it does: three steps in a row, no boxes ===================== -->
<section style="border-bottom: 1px solid #2A2B2F">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px">
    <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">WHAT IT DOES</p>
    <h2 style="margin: 0 0 16px; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15; max-width: 44rem">From the camera cards to a synchronized timeline, ready to cut.</h2>
    <p style="margin: 0 0 48px; font-size: 17px; line-height: 1.6; color: #C4C4BF; max-width: 44rem">By the time the last card has copied, the sync is usually done.</p>
    <ol style="margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 32px 48px">
      <li style="display: flex; flex-direction: column; gap: 10px; padding-top: 18px; border-top: 1px solid #3A3B40">
        <span style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: 40px; line-height: 1; color: #FF6A00">1</span>
        <h3 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: 20px">Copy and check each card</h3>
        <p style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Each card is copied to your footage drive and proved against the card, with an optional second copy to a backup drive. The sound is read as it copies.</p>
      </li>
      <li style="display: flex; flex-direction: column; gap: 10px; padding-top: 18px; border-top: 1px solid #3A3B40">
        <span style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: 40px; line-height: 1; color: #FF6A00">2</span>
        <h3 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: 20px">Line everything up</h3>
        <p style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Sound first, checked against every camera's clock, with the clock to fall back on when a clip has no usable sound. No clapper or timecode needed.</p>
      </li>
      <li style="display: flex; flex-direction: column; gap: 10px; padding-top: 18px; border-top: 1px solid #3A3B40">
        <span style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: 40px; line-height: 1; color: #FF6A00">3</span>
        <h3 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: 20px">Hand over a project</h3>
        <p style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">One click opens an organised project in Premiere Pro, or exports one for Final Cut Pro and DaVinci Resolve, with the day split into moments.</p>
      </li>
    </ol>
  </div>
</section>

<!-- ===================== How it syncs: a ruled list, not cards ===================== -->
<section style="border-bottom: 1px solid #2A2B2F; background: #18191B">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px">
    <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">HOW IT SYNCS</p>
    <h2 style="margin: 0 0 16px; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15; max-width: 48rem">Sound is the first method, not the only one.</h2>
    <p style="margin: 0 0 40px; font-size: 17px; line-height: 1.6; color: #C4C4BF; max-width: 48rem">When the sound is clear, SMA Sync locks clips by their audio. When it isn't, the clip isn't dropped: it's placed with the strongest evidence available, and the timeline shows which.</p>
    <dl style="margin: 0; border-top: 1px solid #2A2B2F">
      <div style="display: flex; flex-wrap: wrap; gap: 6px 40px; padding: 24px 0; border-bottom: 1px solid #2A2B2F">
        <dt style="flex: 0 0 280px; min-width: 0"><span style="display: block; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: #FF8A3D; margin-bottom: 6px">SOUND</span><strong style="font-family: Sora, Inter, system-ui, sans-serif; font-size: 19px">Whole-length sound matching</strong></dt>
        <dd style="margin: 0; flex: 1 1 420px; min-width: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Every clip is searched against the full length of every other camera and recorder, not just a few seconds either side. Long gaps between takes don't stop a match.</dd>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px 40px; padding: 24px 0; border-bottom: 1px solid #2A2B2F">
        <dt style="flex: 0 0 280px; min-width: 0"><span style="display: block; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: #FF8A3D; margin-bottom: 6px">SOUND + CLOCK</span><strong style="font-family: Sora, Inter, system-ui, sans-serif; font-size: 19px">Each camera's clock as a second opinion</strong></dt>
        <dd style="margin: 0; flex: 1 1 420px; min-width: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">SMA Sync learns how far each camera's clock is from the others. A weak sound match that agrees with the clock is accepted; one that strongly disagrees is flagged for you instead of being trusted blindly.</dd>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px 40px; padding: 24px 0; border-bottom: 1px solid #2A2B2F">
        <dt style="flex: 0 0 280px; min-width: 0"><span style="display: block; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: #FF8A3D; margin-bottom: 6px">CLOCK</span><strong style="font-family: Sora, Inter, system-ui, sans-serif; font-size: 19px">No usable sound? Placed by the clock</strong></dt>
        <dd style="margin: 0; flex: 1 1 420px; min-width: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Clips with no sound, or too little to match, are placed from the camera's own clock, corrected by what the matched clips taught it. Even a camera set to another time zone is caught.</dd>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px 40px; padding: 24px 0; border-bottom: 1px solid #2A2B2F">
        <dt style="flex: 0 0 280px; min-width: 0"><span style="display: block; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: #FF8A3D; margin-bottom: 6px">BY HAND</span><strong style="font-family: Sora, Inter, system-ui, sans-serif; font-size: 19px">You have the final say</strong></dt>
        <dd style="margin: 0; flex: 1 1 420px; min-width: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Any clip can be moved by hand in SMA Sync's timeline, and it stays where you put it.</dd>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px 40px; padding: 24px 0; border-bottom: 1px solid #2A2B2F">
        <dt style="flex: 0 0 280px; min-width: 0"><span style="display: block; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; color: #FF8A3D; margin-bottom: 6px">ALWAYS ON</span><strong style="font-family: Sora, Inter, system-ui, sans-serif; font-size: 19px">Drift corrected along long clips</strong></dt>
        <dd style="margin: 0; flex: 1 1 420px; min-width: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Camera clocks run slightly fast or slow, often a frame or two per hour. SMA Sync measures each camera's drift against the recorder, so a speech or ceremony stays in sync to the end, not just at the start.</dd>
      </div>
    </dl>
    <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 12px 28px; margin-top: 28px; font-size: 14px; color: #C4C4BF">
      <span style="color: #8E8E89">Every clip shows how it was placed:</span>
      <span style="display: inline-flex; align-items: center; gap: 8px"><span style="width: 22px; height: 10px; background: #2E7556; display: inline-block"></span>Synced by sound</span>
      <span style="display: inline-flex; align-items: center; gap: 8px"><span style="width: 22px; height: 10px; background: #2A6F78; display: inline-block"></span>Sound, confirmed by clock</span>
      <span style="display: inline-flex; align-items: center; gap: 8px"><span style="width: 22px; height: 10px; background: #8F6420; display: inline-block"></span>Placed by clock</span>
      <span style="display: inline-flex; align-items: center; gap: 8px"><span style="width: 22px; height: 10px; background: #933838; display: inline-block"></span>Check this</span>
      <span style="display: inline-flex; align-items: center; gap: 8px"><span style="width: 22px; height: 10px; background: #5E5390; display: inline-block"></span>Placed by hand</span>
    </div>
  </div>
</section>

<!-- ===================== Real-world footage: plain two-column list ===================== -->
<section style="border-bottom: 1px solid #2A2B2F">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px; display: flex; flex-wrap: wrap; gap: 48px">
    <div style="flex: 1 1 320px; min-width: 0; display: flex; flex-direction: column; gap: 16px">
      <p style="margin: 0; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">REAL-WORLD FOOTAGE</p>
      <h2 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15">Messy shoots welcome.</h2>
      <p style="margin: 0; font-size: 17px; line-height: 1.6; color: #C4C4BF">Real events don't arrive as tidy matching files. SMA Sync is built for the day as it was actually shot.</p>
    </div>
    <ul style="flex: 2 1 560px; min-width: 0; margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 26px 40px">
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">HD, 4K and mixed resolutions</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Syncing works on sound and time, not pixels. A 4K shoot gives you 4K sequences.</span></li>
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">Mixed frame rates</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Cameras at different frame rates on the same day, in one timeline. Phone footage with a variable frame rate is recognised and noted.</span></li>
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">Short clips</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Quick cutaways and seconds-long grabs are matched when their sound allows, and placed by the camera's clock when it doesn't.</span></li>
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">Slow motion</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Recognised by its frame rate, placed where it was recorded, and marked, because it plays longer than the moment it captured.</span></li>
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">Phones, drones and silent cameras</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Phones are recognised by their file names, silent angles are placed by clock, and a clock set to the wrong time zone is caught.</span></li>
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">Many cards, many folders</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Footage split across cards and folders is gathered by device, so each camera is one angle however many cards it filled.</span></li>
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">Stray clips set aside</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">A clip from another day, or a camera whose clock was never set, isn't stretched across your timeline. It's set aside, with the reason.</span></li>
      <li><strong style="display: block; font-size: 16px; margin-bottom: 6px">Card after card</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Finish one card, insert the next. The previous one keeps being checked in the background.</span></li>
    </ul>
  </div>
</section>

<!-- ===================== Delivered ready to cut ===================== -->
<section style="border-bottom: 1px solid #2A2B2F; background: #18191B">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px">
    <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">DELIVERED READY TO CUT</p>
    <h2 style="margin: 0 0 16px; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15; max-width: 50rem">Not just a synced timeline. A head start on the edit.</h2>
    <p style="margin: 0 0 44px; font-size: 17px; line-height: 1.6; color: #C4C4BF; max-width: 50rem">SMA Sync splits the day into moments and, if you want them, prepares first cuts. Tick what goes into the project before you send it.</p>
    <div style="display: flex; flex-wrap: wrap; gap: 48px; align-items: flex-start">
      <dl style="flex: 1 1 460px; min-width: 0; margin: 0; border-top: 1px solid #2A2B2F">
        <div style="padding: 18px 0; border-bottom: 1px solid #2A2B2F"><dt style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 600; font-size: 18px; margin-bottom: 6px">Full Day</dt><dd style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Every camera and recorder lined up from first clip to last, for scrubbing the day or cutting long-form.</dd></div>
        <div style="padding: 18px 0; border-bottom: 1px solid #2A2B2F"><dt style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 600; font-size: 18px; margin-bottom: 6px">A sequence per moment</dt><dd style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">The ceremony, the speeches, the first dance, each starting at 00:00. Rename, split or remove moments first; the names become your sequence names.</dd></div>
        <div style="padding: 18px 0; border-bottom: 1px solid #2A2B2F"><dt style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 600; font-size: 18px; margin-bottom: 6px">Rough cuts</dt><dd style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">A first cut between the angles for each moment, guided by what was said and the key moments. Watch it in SMA Sync before you send it.</dd></div>
        <div style="padding: 18px 0; border-bottom: 1px solid #2A2B2F"><dt style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 600; font-size: 18px; margin-bottom: 6px">Highlight draft</dt><dd style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Key moments, quotes and pictures from across the day, in the order they happened, at 1, 3 or 5 minutes.</dd></div>
        <div style="padding: 18px 0; border-bottom: 1px solid #2A2B2F"><dt style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 600; font-size: 18px; margin-bottom: 6px">The right sound for each moment</dt><dd style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Hear every source for a moment and see which is clearest. Your choice goes on A1/A2; the camera sound stays in the sequence, switched off.</dd></div>
        <div style="padding: 18px 0; border-bottom: 1px solid #2A2B2F"><dt style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 600; font-size: 18px; margin-bottom: 6px">Premiere Pro, Final Cut Pro or DaVinci Resolve</dt><dd style="margin: 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Premiere gets a native project in one click. For Final Cut Pro and DaVinci Resolve, the same sequences are exported as one FCPXML file: File → Import → XML in Final Cut, File → Import → Timeline in Resolve.</dd></div>
      </dl>
      <div style="flex: 1 1 420px; min-width: 0; display: flex; flex-direction: column; gap: 20px">
        <div role="img" aria-label="Premiere Pro project panel as SMA Sync delivers it: Full Day, Moments, Rough cuts and Highlights folders, and Media with a bin per camera" style="background: #1C1D20; border: 1px solid #2A2B2F; font-size: 13px">
          <div style="padding: 10px 16px; border-bottom: 1px solid #2A2B2F; color: #8E8E89; font-size: 12px; display: flex; justify-content: space-between"><span>Project: Saturday wedding.prproj</span><span>Premiere Pro</span></div>
          <div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 7px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12.5px; color: #C4C4BF">
            <span><span style="color: #FF6A00">▭</span>  Full Day <span style="color: #8E8E89">· 9:42:10 · 412 clips</span></span>
            <span><span style="color: #8E8E89">▾</span> Moments <span style="color: #8E8E89">· 5 sequences</span></span>
            <span style="padding-left: 22px"><span style="color: #FF6A00">▭</span>  01 Getting ready</span>
            <span style="padding-left: 22px"><span style="color: #FF6A00">▭</span>  02 Ceremony <span style="color: #8E8E89">· chosen sound</span></span>
            <span style="padding-left: 22px; color: #8E8E89">…</span>
            <span><span style="color: #8E8E89">▾</span> Rough cuts <span style="color: #8E8E89">· cut between cameras</span></span>
            <span style="padding-left: 22px"><span style="color: #FF6A00">▭</span>  02 Ceremony – rough cut <span style="color: #8E8E89">· 64 shots</span></span>
            <span><span style="color: #8E8E89">▾</span> Highlights</span>
            <span style="padding-left: 22px"><span style="color: #FF6A00">▭</span>  Highlight draft <span style="color: #8E8E89">· 3:00</span></span>
            <span><span style="color: #8E8E89">▾</span> Media <span style="color: #8E8E89">· a bin per camera</span></span>
            <span style="padding-left: 22px"><span style="color: #8E8E89">▹</span>  Camera A · Camera B · Drone · Phone · Recorder</span>
          </div>
        </div>
        <h3 style="margin: 8px 0 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: 22px; line-height: 1.25">A clean hand-over inside Premiere Pro</h3>
        <p style="margin: 0; font-size: 15px; line-height: 1.65; color: #A3A39E">The SMA Sync panel builds the project inside Premiere, so it opens as a native, organised project: sequences in folders, footage in a bin per camera, every clip linked to its media. Clips are stored once, so the extra sequences add no weight. The project sits in the job's footage folder under <span style="font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 13px; color: #ECECEA">SMA Sync\Project Files</span>, so the whole job moves as one folder.</p>
      </div>
    </div>
  </div>
</section>

<!-- ===================== After the hand-over: real screenshot + two text columns ===================== -->
<section style="border-bottom: 1px solid #2A2B2F">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px">
    <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">AFTER THE HAND-OVER</p>
    <h2 style="margin: 0 0 16px; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15; max-width: 50rem">SMA Sync doesn't stop at the export. It stays with your edit.</h2>
    <p style="margin: 0 0 36px; font-size: 17px; line-height: 1.6; color: #C4C4BF; max-width: 50rem">Most sync tools hand over a file and are done. SMA Sync keeps track of the timeline it sent, so it can see what has happened in Premiere Pro since, and help you keep the edit in sync.</p>
    <figure style="margin: 0 0 44px">
      <img src="/assets/img/sma-sync/check-premiere.png" alt="SMA Sync's Check Premiere view: the sent project, Sync Guard reporting everything in sync, and the editor's four changes listed as moved, cut into pieces and removed" style="display: block; width: 100%; height: auto; border: 1px solid #2A2B2F">
      <figcaption style="margin-top: 10px; font-size: 13px; color: #8E8E89">Check Premiere after an edit: four changes by the editor found and kept as the editor made them; Sync Guard confirms the rest is still in sync.</figcaption>
    </figure>
    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 40px 56px">
      <div style="display: flex; flex-direction: column; gap: 14px">
        <h3 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: 24px">Check Premiere</h3>
        <p style="margin: 0; font-size: 16px; line-height: 1.6; color: #C4C4BF">One click reads your Premiere project back and shows what has changed since it was sent: what you changed in the edit, and what changed in SMA Sync.</p>
        <ol style="list-style: decimal; margin: 0; padding: 0 0 0 20px; display: flex; flex-direction: column; gap: 10px; font-size: 15px; line-height: 1.6; color: #A3A39E">
          <li><strong style="color: #ECECEA">Look without touching.</strong> Checking only reads the project.</li>
          <li><strong style="color: #ECECEA">Your edits stay yours.</strong> Every difference is a proposal you tick or leave; moves, cuts and removals you made are kept.</li>
          <li><strong style="color: #ECECEA">Apply safely.</strong> Premiere saves first and a copy of the project is kept. Only ticked edits are made, each on its exact clip, and every clip is checked again afterwards.</li>
        </ol>
      </div>
      <div style="display: flex; flex-direction: column; gap: 14px">
        <h3 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: 24px">Sync Guard</h3>
        <p style="margin: 0; font-size: 16px; line-height: 1.6; color: #C4C4BF">A trim, a nudge or a ripple edit can knock a clip a few frames out of sync with its sound without anyone noticing until the review. Sync Guard notices.</p>
        <ol style="list-style: decimal; margin: 0; padding: 0 0 0 20px; display: flex; flex-direction: column; gap: 10px; font-size: 15px; line-height: 1.6; color: #A3A39E">
          <li><strong style="color: #ECECEA">Finds slipped clips</strong> by comparing where SMA Sync placed them with where they sit now.</li>
          <li><strong style="color: #ECECEA">Slips them back</strong>, each correction shown first and applied with the same safe steps.</li>
          <li><strong style="color: #ECECEA">Watches while you edit</strong>, if you turn it on: a look every 10 minutes while Premiere Pro is open.</li>
        </ol>
      </div>
    </div>
  </div>
</section>

<!-- ===================== The interface ===================== -->
<section style="border-bottom: 1px solid #2A2B2F; background: #18191B">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px">
    <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">THE INTERFACE</p>
    <h2 style="margin: 0 0 16px; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15; max-width: 48rem">A professional workspace that's a pleasure to use.</h2>
    <p style="margin: 0 0 36px; font-size: 17px; line-height: 1.6; color: #C4C4BF; max-width: 48rem">Dark and calm like an edit suite, with nothing that isn't about the job. Every step says what it's doing, and every result says how sure it is.</p>

    <figure style="margin: 0 0 40px">
      <video src="/assets/video/sma-sync-tour.mp4" poster="/assets/img/sma-sync/sma-sync-tour-poster.jpg" autoplay muted loop playsinline preload="metadata" width="1920" height="1080" aria-label="A 26-second silent tour of SMA Sync made from real screenshots: the timeline with every camera and recorder lined up by sound, the sound choice for a moment, and Check Premiere after an edit" style="display: block; width: 100%; height: auto; border: 1px solid #2A2B2F; box-shadow: 0 30px 80px rgba(0,0,0,0.45); background: #141517"></video>
      <script>(function(){var v=document.currentScript.previousElementSibling;if(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches){v.removeAttribute('autoplay');v.pause();v.controls=true;}})();</script>
      <figcaption style="margin-top: 10px; font-size: 13px; color: #8E8E89">A short tour of SMA Sync, made from real screenshots: a 4-hour shoot lined up by sound (green clips synced by sound, amber ones placed by their clock and flagged for a look), the sound choice for a moment, and Check Premiere after an edit.</figcaption>
    </figure>

    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 28px 40px">
      <div><strong style="display: block; font-size: 16px; margin-bottom: 6px">One row per device</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Cameras and recorders each get their own track, named after the device.</span></div>
      <div><strong style="display: block; font-size: 16px; margin-bottom: 6px">The day in moments</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Jump straight to the ceremony or the speeches, and search what was said.</span></div>
      <div><strong style="display: block; font-size: 16px; margin-bottom: 6px">Live progress</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Copying, proving and syncing each show their progress as they happen.</span></div>
      <div><strong style="display: block; font-size: 16px; margin-bottom: 6px">Plain answers</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Every flagged clip says why, in plain words, and what to check. No error codes.</span></div>
    </div>
  </div>
</section>

<!-- ===================== Why it matters ===================== -->
<section style="border-bottom: 1px solid #2A2B2F">
  <div style="max-width: 1200px; margin: 0 auto; padding: 72px 24px">
    <ul style="margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 32px 40px">
      <li style="border-left: 2px solid #FF6A00; padding-left: 18px"><strong style="display: block; font-family: Sora, Inter, system-ui, sans-serif; font-size: 20px; margin-bottom: 6px">Start editing sooner</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Synchronization happens during the copy, not after it.</span></li>
      <li style="border-left: 2px solid #FF6A00; padding-left: 18px"><strong style="display: block; font-family: Sora, Inter, system-ui, sans-serif; font-size: 20px; margin-bottom: 6px">Fewer manual fixes</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Footage is matched across all cameras and recorders, and doubtful clips are flagged.</span></li>
      <li style="border-left: 2px solid #FF6A00; padding-left: 18px"><strong style="display: block; font-family: Sora, Inter, system-ui, sans-serif; font-size: 20px; margin-bottom: 6px">Safer media</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">Verified copies, an optional backup, and nothing on the card is ever changed.</span></li>
      <li style="border-left: 2px solid #FF6A00; padding-left: 18px"><strong style="display: block; font-family: Sora, Inter, system-ui, sans-serif; font-size: 20px; margin-bottom: 6px">Your files stay yours</strong><span style="font-size: 15px; line-height: 1.6; color: #A3A39E">SMA Sync never deletes or locks your footage or projects.</span></li>
    </ul>
  </div>
</section>

<!-- ===================== Requirements + Early Access ===================== -->
<section id="early-access" style="border-bottom: 1px solid #2A2B2F; background: #18191B">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px; display: flex; flex-wrap: wrap; gap: 56px">
    <div style="flex: 1 1 440px; min-width: 0">
      <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">SYSTEM REQUIREMENTS</p>
      <h2 style="margin: 0 0 28px; font-family: Sora, Inter, system-ui, sans-serif; font-size: 28px">What you need</h2>
      <dl style="margin: 0; border-top: 1px solid #2A2B2F">
        <div style="display: flex; flex-wrap: wrap; gap: 4px 24px; padding: 16px 0; border-bottom: 1px solid #2A2B2F"><dt style="flex: 0 0 150px; color: #8E8E89; font-size: 14px">System</dt><dd style="margin: 0; flex: 1 1 220px; font-size: 15px; line-height: 1.55">Windows 10 or Windows 11, 64-bit. No administrator rights needed to install.</dd></div>
        <div style="display: flex; flex-wrap: wrap; gap: 4px 24px; padding: 16px 0; border-bottom: 1px solid #2A2B2F"><dt style="flex: 0 0 150px; color: #8E8E89; font-size: 14px">Editing software</dt><dd style="margin: 0; flex: 1 1 220px; font-size: 15px; line-height: 1.55">Premiere Pro (tested with Premiere Pro 2026; versions from 2020 onward should work, tell us if yours doesn't). Or Final Cut Pro or DaVinci Resolve, through FCPXML.</dd></div>
        <div style="display: flex; flex-wrap: wrap; gap: 4px 24px; padding: 16px 0; border-bottom: 1px solid #2A2B2F"><dt style="flex: 0 0 150px; color: #8E8E89; font-size: 14px">Computer</dt><dd style="margin: 0; flex: 1 1 220px; font-size: 15px; line-height: 1.55">If it runs Premiere Pro comfortably, it runs SMA Sync. A graphics card with Vulkan support speeds up speech search, but isn't required.</dd></div>
        <div style="display: flex; flex-wrap: wrap; gap: 4px 24px; padding: 16px 0; border-bottom: 1px solid #2A2B2F"><dt style="flex: 0 0 150px; color: #8E8E89; font-size: 14px">Disk space</dt><dd style="margin: 0; flex: 1 1 220px; font-size: 15px; line-height: 1.55">About 550 MB for SMA Sync, plus room for your footage.</dd></div>
        <div style="display: flex; flex-wrap: wrap; gap: 4px 24px; padding: 16px 0; border-bottom: 1px solid #2A2B2F"><dt style="flex: 0 0 150px; color: #8E8E89; font-size: 14px">Internet</dt><dd style="margin: 0; flex: 1 1 220px; font-size: 15px; line-height: 1.55">Once, to activate. After that, SMA Sync works offline.</dd></div>
      </dl>
    </div>
    <div style="flex: 1 1 440px; min-width: 0; display: flex; flex-direction: column; gap: 20px; border-top: 3px solid #FF6A00; padding-top: 24px">
      <p style="margin: 0; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">EARLY ACCESS</p>
      <h2 style="margin: 0; font-family: Sora, Inter, system-ui, sans-serif; font-size: 28px; line-height: 1.2">SMA Sync is in private Early Access testing.</h2>
      <ul style="list-style: disc; margin: 0; padding: 0 0 0 20px; display: flex; flex-direction: column; gap: 10px; font-size: 15px; line-height: 1.55; color: #C4C4BF">
        <li><strong style="color: #ECECEA">Invitation-only.</strong> Each tester receives a personal licence key and a personal download link by email.</li>
        <li><strong style="color: #ECECEA">30 days of full use,</strong> counted from the day you activate, not the day you're invited.</li>
        <li><strong style="color: #ECECEA">One computer per licence.</strong> Moving to a new computer can be arranged.</li>
        <li><strong style="color: #ECECEA">Your feedback</strong> shapes the first public release.</li>
      </ul>
      <img src="/assets/img/sma-sync/about-licence.png" alt="SMA Sync's About and licence window: Early Access licence active, activation and expiry dates, days remaining, activated on this computer, version 1.0.0 Early Access build 78" style="display: block; width: 100%; max-width: 420px; height: auto; border: 1px solid #2A2B2F">
      <p style="margin: 0; font-size: 13px; color: #8E8E89">Your licence, its dates and days remaining are always under About &amp; licence.</p>
      <div style="display: flex; flex-wrap: wrap; gap: 12px; align-items: center">
        <a href="/contact/?service=products" style="background: #FF6A00; color: #141517; font-weight: 600; font-size: 15px; padding: 14px 22px; text-decoration: none">Ask about Early Access</a>
      </div>
    </div>
  </div>
</section>

<!-- ===================== Install and activate (invited testers) ===================== -->
<section style="border-bottom: 1px solid #2A2B2F">
  <div style="max-width: 1200px; margin: 0 auto; padding: 80px 24px">
    <p style="margin: 0 0 12px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; letter-spacing: 0.12em; color: #FF8A3D">FOR INVITED TESTERS</p>
    <h2 style="margin: 0 0 12px; font-family: Sora, Inter, system-ui, sans-serif; font-size: clamp(1.8rem, 3vw, 2.5rem); line-height: 1.15">Installing and activating</h2>
    <p style="margin: 0 0 40px; font-size: 16px; color: #A3A39E; max-width: 44rem">Everything you need is in your invitation email. This page has no download.</p>
    <div style="display: flex; flex-wrap: wrap; gap: 48px; align-items: flex-start">
      <ol style="flex: 1 1 440px; min-width: 0; margin: 0; padding: 0; list-style: none; border-top: 1px solid #2A2B2F">
        <li style="display: flex; gap: 20px; padding: 20px 0; border-bottom: 1px solid #2A2B2F"><span style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: 22px; color: #FF6A00; flex: none; width: 24px">1</span><div><strong style="font-size: 16px">Open your personal link</strong><p style="margin: 6px 0 0; font-size: 15px; line-height: 1.6; color: #A3A39E">The download link in your invitation email works for 7 days.</p></div></li>
        <li style="display: flex; gap: 20px; padding: 20px 0; border-bottom: 1px solid #2A2B2F"><span style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: 22px; color: #FF6A00; flex: none; width: 24px">2</span><div style="min-width: 0"><strong style="font-size: 16px">Check the file</strong><p style="margin: 6px 0 10px; font-size: 15px; line-height: 1.6; color: #A3A39E">In PowerShell, the result must match the SHA-256 in your email:</p><pre style="margin: 0; background: #101113; border: 1px solid #2A2B2F; padding: 12px 14px; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 13px; color: #ECECEA; overflow-x: auto; white-space: pre">Get-FileHash "&lt;installer&gt;.exe" -Algorithm SHA256</pre></div></li>
        <li style="display: flex; gap: 20px; padding: 20px 0; border-bottom: 1px solid #2A2B2F"><span style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: 22px; color: #FF6A00; flex: none; width: 24px">3</span><div><strong style="font-size: 16px">Run the installer</strong><p style="margin: 6px 0 0; font-size: 15px; line-height: 1.6; color: #A3A39E">It installs just for you, with the Premiere Pro panel if Premiere is found, in under a minute. Early Access builds aren't code-signed yet, so Windows may show SmartScreen: choose More info, then Run anyway.</p></div></li>
        <li style="display: flex; gap: 20px; padding: 20px 0; border-bottom: 1px solid #2A2B2F"><span style="font-family: Sora, Inter, system-ui, sans-serif; font-weight: 700; font-size: 22px; color: #FF6A00; flex: none; width: 24px">4</span><div><strong style="font-size: 16px">Activate</strong><p style="margin: 6px 0 0; font-size: 15px; line-height: 1.6; color: #A3A39E">Open SMA Sync, enter your licence key and choose Activate. Your 30 days start then.</p></div></li>
      </ol>
      <div style="flex: 1 1 420px; min-width: 0; display: flex; flex-direction: column; gap: 16px">
        <img src="/assets/img/sma-sync/installer-done.png" alt="The SMA Sync installer's finish screen: SMA Sync 1.0.0 Early Access, FFmpeg media tools, speech model and Premiere Pro helper installed, with an Open SMA Sync button" style="display: block; width: 100%; height: auto; border: 1px solid #2A2B2F">
        <img src="/assets/img/sma-sync/activate.png" alt="The Activate SMA Sync window, with a box for the licence key" style="display: block; width: 100%; max-width: 480px; height: auto; border: 1px solid #2A2B2F">
      </div>
    </div>
  </div>
</section>

<!-- ===================== Support ===================== -->
<section id="contact">
  <div style="max-width: 1200px; margin: 0 auto; padding: 72px 24px; display: flex; flex-wrap: wrap; gap: 24px 48px; align-items: center; justify-content: space-between">
    <div style="flex: 1 1 420px; min-width: 0">
      <h2 style="margin: 0 0 10px; font-family: Sora, Inter, system-ui, sans-serif; font-size: 28px">Support</h2>
      <p style="margin: 0; font-size: 16px; line-height: 1.6; color: #C4C4BF">Early Access testers: reply to your invitation email. Everyone else: get in touch through our contact page.</p>
    </div>
    <a href="/contact/?service=products" style="background: #FF6A00; color: #141517; font-weight: 600; font-size: 15px; padding: 14px 22px; text-decoration: none">Contact Synergy Concepts Hub</a>
  </div>
</section>
</div>'''
SMA_SYNC_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Products", "/products/"), ("SMA Sync", "/downloads/sma-sync/")),
    {
        "@type": "SoftwareApplication",
        "@id": f"{SITE}/downloads/sma-sync/#app",
        "name": "SMA Sync",
        "applicationCategory": "MultimediaApplication",
        "operatingSystem": "Windows 10, Windows 11",
        "url": f"{SITE}/downloads/sma-sync/",
        "description": "Synchronizes multicamera footage and separate sound while cards copy, and hands an organised project to Premiere Pro, Final Cut Pro or DaVinci Resolve. Private Early Access.",
        "creator": ORG_REF,
    },
)
page("/downloads/sma-sync/", "SMA Sync: Multicamera Sync for Premiere Pro | Synergy Concepts Hub",
     "SMA Sync synchronizes multicamera footage and separate sound while your cards copy, then hands an organised project to Premiere Pro, Final Cut Pro or DaVinci Resolve. Private Early Access for Windows.",
     SMA_SYNC_BODY, "/downloads/sma-sync/", schema=SMA_SYNC_LD, biz="sch",
     og_img=(f"{IMG}sma-sync/timeline.jpg", 2559, 976, "SMA Sync's timeline: two cameras and two recorder tracks lined up by sound"))

# ---------- WORK ----------
TECHW = [  # name, type, description, cats, link
    ("QuickCredit", "Business system", "Enterprise lending platform with mobile money, credit scoring and real-time analytics.", "technology", "https://quickcreditclientportal.netlify.app/home"),
    ("Solverscreations", "Business system", "Creative booking and client workflow platform.", "technology", "https://bookings-solverscreations.com/"),
    ("Afrisites Tours &amp; Travel", "Website and booking platform", "Digital tourism booking infrastructure across East Africa.", "technology websites", "https://afri-sites.vercel.app/"),
    ("Octagon Africa", "Website", "Corporate digital presence and enterprise web infrastructure.", "websites", "https://www.octagonafrica.com/"),
    ("Elgon Bottling Company", "Business system", "Enterprise brand systems for manufacturing operations.", "technology", "https://elgon-bottling.vercel.app/"),
    ("Diani Art Gallery", "Website", "Gallery branding and cultural showcase.", "websites", "https://diani-art-gallery-prod.vercel.app/"),
    ("Davy Cinematography", "Video", "Cinematic production and premium visual storytelling.", "video", "https://davycinematography.com/"),
]
tech_rows = ""
for name, kind, desc, cats, link in TECHW:
    tech_rows += f'<a class="row row--kind" data-cat="{cats}" href="{link}" target="_blank" rel="noopener"><span class="n">{kind}</span><span class="t">{name}</span><span class="d">{desc}</span><span class="a" aria-hidden="true">&#8599;</span></a>'

def work_block(category, title, business, page_href, cta_key, limit=6):
    """A short, curated block per creative category on the Work page (sets count once)."""
    its, seen, picked = items(category), set(), []
    for it in its:
        key = it.get("set") or it["id"]
        if key in seen:
            continue
        seen.add(key)
        picked.append(it)
        if len(picked) == limit:
            break
    if not picked:
        return ""
    keep = {it.get("set") or it["id"] for it in picked}
    sel = [it for it in its if (it.get("set") or it["id"]) in keep]
    return f'''<div class="wblock" data-cat="creative {category}" id="{category}">
<div class="wblock-head"><h2 class="wsub">{title} &middot; {business}</h2><p class="wlinks"><a class="link" href="{page_href}">All {title.lower()} &rarr;</a>{cta_link(cta_key)}</p></div>
{gallery(sel, "c3", "work-" + category)}</div>'''

_work_creative = work_block("photography", "Photography", "Synergy Capture Films", "/capture-films/photography/", "photography") + \
                 work_block("design", "Design", "Synergy Creative Hub", "/creative-hub/design/", "design")

_FILTERS = [("all", "All"), ("photography", "Photography"), ("design", "Design"),
            ("technology", "Technology"), ("websites", "Websites"), ("video", "Video")]
import re
_cats_present = {c for m in re.findall(r'data-cat="([^"]+)"', _work_creative + tech_rows) for c in m.split()}
filter_btns = "".join(
    f'<button data-filter="{k}" aria-pressed="{"true" if k == "all" else "false"}">{label}</button>'
    for k, label in _FILTERS if k == "all" or k in _cats_present)

work_body = f'''
<section class="page-head"><div class="wrap"><p class="eyebrow">Work</p>
<h1>Selected photography, design, systems and websites.</h1>
<p class="lede">Work across the Synergy businesses: photography by Synergy Capture Films, design by Synergy Creative Hub, and systems and websites by Synergy Concepts Hub, for businesses in Uganda and across East Africa.</p></div></section>
<section class="sec dark"><div class="wrap">
<div class="filters" role="group" aria-label="Filter work">{filter_btns}</div>
<div data-group id="creative">{_work_creative}</div>
<div data-group id="technology" style="margin-top:72px"><h2 class="wsub">Technology and websites &middot; Synergy Concepts Hub</h2><div class="rows" id="websites">{tech_rows}</div></div>
</div></section>
{cta_band("Want to see something specific?")}
'''
WORK_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Work", "/work/")),
    {
        "@type": "CollectionPage",
        "@id": f"{SITE}/work/#collection",
        "name": "Selected Work: Photography, Design, Business Systems and Websites",
        "url": f"{SITE}/work/",
        "description": "Selected commercial photography, graphic design, business systems and websites by Synergy Concepts Hub in Kampala, Uganda.",
        "about": ORG_REF,
    },
)
page("/work/", "Selected Work: Photography, Design & Systems | Synergy Uganda",
     "Selected commercial photography, brand identity, company profiles, business systems and websites delivered by Synergy Concepts Hub in Uganda.",
     work_body, "/work/", schema=WORK_LD, og_img=og_from_item("matsen-01"))

# ---------- CASE STUDIES (only when the case and all its pages are approved) ----------
CASE_URLS = []
for _c in _MANIFEST.get("cases", []):
    if case_for_set(_c["set"]) is not _c:
        continue
    _pages = [x for x in ITEMS if x.get("set") == _c["set"]]
    if not _pages:
        continue
    def _fact(label, val):
        if val:
            return f'<div><dt>{label}</dt><dd>{esc(val)}</dd></div>'
        return f'<div><dt>{label}</dt><dd><span class="pend">To be supplied</span></dd></div>' if PREVIEW else ""
    _facts = _fact("Client", _c.get("client")) + _fact("Brief", _c.get("brief")) + _fact("Our role", _c.get("role")) + _fact("Deliverables", _c.get("deliverables"))
    _pend = '<span class="pend">Pending case study</span>' if _c["status"] != "approved" else ""
    _body = f'''
<section class="page-head"><div class="wrap"><p class="eyebrow"><a href="/work/" style="text-decoration:none">Work</a> &nbsp;/&nbsp; Case study {_pend}</p>
<h1>{esc(_c["title"])}</h1></div></section>
<section class="sec"><div class="wrap">
<dl class="facts">{_facts}</dl>
<div class="gal gal--c2">{"".join(figure(x, "case", GAL_SIZES["c2"]) for x in _pages)}</div>
</div></section>
{cta_band("Need something similar?", CTA["design"][0], CTA["design"][1])}
'''
    _url = f'/work/{_c["slug"]}/'
    _case_ld = json_ld(
        breadcrumb_ld(("Home", "/"), ("Work", "/work/"), (_c["title"], _url)),
    )
    page(_url, f'{_c["title"]} | Synergy Concepts Hub', f'Case study: {_c["title"]}.', _body, "/work/", schema=_case_ld)
    CASE_URLS.append(_url)

# ---------- ABOUT ----------
about_body = f'''
<section class="page-head"><div class="wrap"><p class="eyebrow">About</p>
<h1>About Synergy Concepts Hub in Kampala, Uganda.</h1>
<p class="lede">Synergy Concepts Hub is a Kampala-based technology and business creative company building software systems, websites, photography, design and digital products for growing organisations.</p></div></section>
<section class="sec"><div class="wrap">
{sec_head("", "Structure", "One parent company, four Synergy businesses.")}
<div class="rows">
<a class="row" href="/technology/"><span class="n">01</span><span class="t">Synergy Concepts Hub</span><span class="d">The parent company, and the home of our business technology and proprietary software products such as QuickCredit and SMA Sync.</span><span class="a" aria-hidden="true">&rarr;</span></a>
<a class="row" href="/capture-films/"><span class="n">02</span><span class="t">Synergy Capture Films</span><span class="d">Our photography and video business: corporate portraits, studio sessions, product photography, weddings and ceremonies, and business video.</span><span class="a" aria-hidden="true">&rarr;</span></a>
<a class="row" href="/creative-hub/"><span class="n">03</span><span class="t">Synergy Creative Hub</span><span class="d">Our design and creative production business: logos, brand identity, company profiles, promotional design, social media content and campaigns.</span><span class="a" aria-hidden="true">&rarr;</span></a>
<a class="row" href="/academy/"><span class="n">04</span><span class="t">Synergy Multimedia Academy</span><span class="d">Our education business, offering practical courses, holiday programs and multimedia training. Admissions run on the Academy&rsquo;s own website.</span><span class="a" aria-hidden="true">&rarr;</span></a>
</div></div></section>
<section class="sec stone"><div class="wrap">
{sec_head("", "How we work", "Understand, build, support.")}
<ol class="steps">
<li><h3>Understand</h3><p>We start by understanding the business, the operational or creative need, and what needs to change.</p></li>
<li><h3>Build</h3><p>We design, photograph and build practical software, websites and visual work around that need.</p></li>
<li><h3>Support</h3><p>We stay involved where ongoing maintenance, managed hosting or recurring creative production is required.</p></li>
</ol>
<!-- PLACEHOLDER: founder or team introduction and company story. Add only information supplied by Synergy. -->
</div></section>
{cta_band()}
'''
ABOUT_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("About", "/about/")),
    {
        "@type": "AboutPage",
        "@id": f"{SITE}/about/#webpage",
        "name": "About Synergy Concepts Hub",
        "url": f"{SITE}/about/",
        "mainEntity": ORG_ENTITY,
    },
)
page("/about/", "About Synergy Concepts Hub | Technology & Creative, Uganda",
     "Synergy Concepts Hub is a Kampala-based technology and creative company operating Synergy Capture Films, Synergy Creative Hub and Synergy Multimedia Academy.",
     about_body, "/about/", schema=ABOUT_LD)

# ---------- CONTACT ----------
contact_body = f'''
<section class="page-head"><div class="wrap"><p class="eyebrow">Contact</p>
<h1>Contact Synergy Concepts Hub to start a project.</h1>
<p class="lede">Tell us what you need across business software, websites, photography, video, graphic design or social media content. Choose the service and we pass it to the right Synergy business. A short description is enough and we reply within 24 hours.</p></div></section>
{contact_block("").replace('<section class="sec  ', '<section class="sec ')}
'''
# the contact page reuses the block without its own heading
contact_body = contact_body.replace(sec_head("", "Contact", "Start a project.", "Tell us what you need. A short description is enough. We reply within 24 hours."), "")
CONTACT_LD = json_ld(
    breadcrumb_ld(("Home", "/"), ("Contact", "/contact/")),
    {
        "@type": "ContactPage",
        "@id": f"{SITE}/contact/#webpage",
        "name": "Contact Synergy Concepts Hub",
        "url": f"{SITE}/contact/",
        "mainEntity": ORG_REF,
    },
)
page("/contact/", "Contact Synergy Concepts Hub | Start a Project in Kampala",
     "Contact Synergy Concepts Hub in Kampala, Uganda by form, phone (+256 706 739 311), WhatsApp or email to start a technology or creative project.",
     contact_body, "/contact/", schema=CONTACT_LD)

# ---------- 404 (top-level 404.html so Cloudflare Pages returns a real 404, not the homepage) ----------
not_found_body = '''
<section class="page-head"><div class="wrap"><p class="eyebrow">404</p>
<h1>Page not found.</h1>
<p class="lede">The page you are looking for does not exist or has moved.</p>
<div class="actions" style="margin-top:32px"><a class="btn" href="/">Back to the homepage</a></div></div></section>
'''
page("/404", "Page not found | Synergy Concepts Hub",
     "The page you are looking for does not exist or has moved.",
     not_found_body, "", out_file="404.html")

# ---------- sitemap, robots, redirects ----------
urls = ["/", "/technology/", "/products/", "/downloads/sma-sync/",
        "/capture-films/", "/capture-films/events/", "/capture-films/weddings/", "/capture-films/diaspora/", "/capture-films/photography/", "/capture-films/videography/", QUOTE,
        "/creative-hub/", "/creative-hub/design/", "/creative-hub/social-media-content/", BRIEF,
        "/academy/", "/work/"] + CASE_URLS + ["/about/", "/contact/"]
_smap_lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
for u in urls:
    _lmod = PAGE_LASTMOD.get(u) or SOURCE_LASTMOD
    _smap_lines.append(f"  <url><loc>{SITE}{u}</loc><lastmod>{_lmod}</lastmod></url>")
_smap_lines.append("</urlset>\n")
_smap_out = "\n".join(_smap_lines)
_smap_path = os.path.join(ROOT, "sitemap.xml")
if not (os.path.exists(_smap_path) and open(_smap_path, encoding="utf8").read() == _smap_out):
    with open(_smap_path, "w", encoding="utf8", newline="\n") as f:
        f.write(_smap_out)
_robots_out = "User-agent: *\nDisallow: /\n" if PREVIEW else f"User-agent: *\nAllow: /\n\nSitemap: {SITE}/sitemap.xml\n"
_robots_path = os.path.join(ROOT, "robots.txt")
if not (os.path.exists(_robots_path) and open(_robots_path, encoding="utf8").read() == _robots_out):
    with open(_robots_path, "w", encoding="utf8", newline="\n") as f:
        f.write(_robots_out)
# Permanent redirects for pages that moved into a business section (Oct 2026). Each old URL goes straight
# to its final page (no chains). Both the trailing-slash and bare forms are listed.
REDIRECTS = [
    ("/social-media-management.html", "/creative-hub/social-media-content/"),
    ("/social-media-management", "/creative-hub/social-media-content/"),
    ("/creative/photography/", "/capture-films/photography/"),
    ("/creative/photography", "/capture-films/photography/"),
    ("/creative/design/", "/creative-hub/design/"),
    ("/creative/design", "/creative-hub/design/"),
    ("/creative/social-media-content/", "/creative-hub/social-media-content/"),
    ("/creative/social-media-content", "/creative-hub/social-media-content/"),
    ("/creative/", "/creative-hub/"),
    ("/creative", "/creative-hub/"),
]
assert not ({src for src, _ in REDIRECTS} & set(urls)), "a redirect source is also a live page"
assert all(dst in urls for _, dst in REDIRECTS), "a redirect points at a page that is not built"
_redir_out = "".join(f"{src} {dst} 301\n" for src, dst in REDIRECTS)
_redir_path = os.path.join(ROOT, "_redirects")
if not (os.path.exists(_redir_path) and open(_redir_path, encoding="utf8").read() == _redir_out):
    with open(_redir_path, "w", encoding="utf8", newline="\n") as f:
        f.write(_redir_out)
if PREVIEW:
    # The preview is a self-contained copy: shared assets plus the pending images build_images.py put here.
    shutil.copytree(os.path.join(SRC, "assets"), os.path.join(ROOT, "assets"), dirs_exist_ok=True)

_counts = {}
for it in ITEMS:
    _counts[it["status"]] = _counts.get(it["status"], 0) + 1
print("built", len(urls), "pages", "(REVIEW PREVIEW in _review/preview/)" if PREVIEW else "(public site)")
if PREVIEW:
    print("Open _review/preview/index.html directly, or run: python preview.py  (http://localhost:8000/)")
print("portfolio items shown:", ", ".join(f"{k} {v}" for k, v in sorted(_counts.items())) or "none")
print("Content flags: selected clients", "shown" if SHOW_SELECTED_CLIENTS else "HIDDEN")
