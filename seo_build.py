"""প্রকাশিত প্রোডাক্ট থেকে SEO পাতা (products/) আর sitemap.xml বানায়।"""
import json, shutil, pathlib, urllib.request
from html import escape
from urllib.parse import quote, urlencode

SITE = "https://honeybeebazar.com"
API = "https://firestore.googleapis.com/v1/projects/honeybee-984dd/databases/(default)/documents/"
KEY = "AIzaSyD6qmuWkNUrskMIBHq8Z_AQ0N_WT1DL8Is"  # সাইটে আগে থেকেই থাকা পাবলিক key

def value(v):
    k, x = next(iter(v.items()))
    if k == "integerValue": return int(x)
    if k == "arrayValue": return [value(i) for i in x.get("values", [])]
    if k == "mapValue": return {a: value(b) for a, b in x.get("fields", {}).items()}
    return None if k == "nullValue" else x

def docs(path):
    token = ""
    while True:
        q = {"key": KEY, "pageSize": 300}
        if token: q["pageToken"] = token
        with urllib.request.urlopen(API + path + "?" + urlencode(q), timeout=60) as r:
            data = json.load(r)
        for d in data.get("documents", []):
            yield d["name"].split("/")[-1], {a: value(b) for a, b in d.get("fields", {}).items()}
        token = data.get("nextPageToken")
        if not token: return

def page(title, desc, url, body, head=""):
    t, d = escape(title), escape(desc)
    return f"""<!DOCTYPE html>
<html lang="bn"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{t}</title><meta name="description" content="{d}">
<link rel="canonical" href="{url}">
<meta property="og:title" content="{t}"><meta property="og:description" content="{d}">
<meta property="og:url" content="{url}">{head}
<style>body{{font-family:sans-serif;max-width:600px;margin:auto;padding:16px}}img{{max-width:100%}}</style>
</head><body>{body}</body></html>
"""

def build(items, root=pathlib.Path(".")):
    out = root / "products"
    shutil.rmtree(out, ignore_errors=True)  # সরানো প্রোডাক্টের পুরনো পাতা মুছে যায়
    out.mkdir()
    urls, links = [SITE + "/", SITE + "/products/"], []
    for sid, shop, pid, p in items:
        name = str(p.get("name") or "").strip()
        if not name or p.get("private"): continue
        price, offer = float(p.get("price") or 0), float(p.get("offerPrice") or 0)
        if 0 < offer < price: price = offer
        if price <= 0: continue
        price = int(price) if price.is_integer() else price
        fname = f"{sid}-{pid}.html"
        url = f"{SITE}/products/{quote(fname)}"
        desc = f"{name} — দাম ৳{price}, {shop}। Honey Bee Bazar থেকে অর্ডার করুন।"
        img = p.get("imageUrl") or ""
        if not img.startswith("https://"): img = ""
        stock = bool(p.get("variants")) or float(p.get("stockQty") or 0) > 0
        ld = {"@context": "https://schema.org", "@type": "Product", "name": name, "description": desc,
              "offers": {"@type": "Offer", "price": price, "priceCurrency": "BDT", "url": url,
                         "availability": "https://schema.org/" + ("InStock" if stock else "OutOfStock")}}
        if img: ld["image"] = img
        head = f'<script type="application/ld+json">{json.dumps(ld, ensure_ascii=False).replace("<", chr(92) + "u003c")}</script>'
        if img: head += f'<meta property="og:image" content="{escape(img)}">'
        order = escape("/?" + urlencode({"s": sid, "p": pid}))
        pic = f'<img src="{escape(img)}" alt="{escape(name)}">' if img else ""
        body = (f'{pic}<h1>{escape(name)}</h1><p>{escape(shop)}</p><h2>৳{price}</h2>'
                f'<p><a href="{order}">🛒 অর্ডার করুন</a></p><p><a href="/products/">সব প্রোডাক্ট</a></p>')
        (out / fname).write_text(page(f"{name} — দাম ৳{price} | Honey Bee Bazar", desc, url, body, head), encoding="utf-8")
        urls.append(url)
        links.append(f'<li><a href="{escape(quote(fname))}">{escape(name)}</a> — ৳{price}</li>')
    (out / "index.html").write_text(page("সব প্রোডাক্ট | Honey Bee Bazar", "Honey Bee Bazar-এর সব প্রোডাক্ট ও দাম।",
        SITE + "/products/", f"<h1>সব প্রোডাক্ট</h1><ul>{''.join(links)}</ul>"), encoding="utf-8")
    xml = "".join(f"  <url><loc>{escape(u)}</loc></url>\n" for u in urls)
    (root / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + xml + "</urlset>\n", encoding="utf-8")
    return len(links)

if __name__ == "__main__":
    # আগে সব ডেটা আনা হয়; আনতে ব্যর্থ হলে পুরনো পাতা অক্ষত থাকে
    items = [(sid, str(s.get("shopName") or "Honey Bee দোকান"), pid, p)
             for sid, s in docs("shops") for pid, p in docs(f"shops/{quote(sid)}/publicStock")]
    if not items: raise SystemExit("কোনো প্রোডাক্ট পাওয়া যায়নি, কিছু বদলানো হলো না")
    print("পাতা তৈরি:", build(items))
