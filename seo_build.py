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

CSS = """
*{box-sizing:border-box}
body{margin:0;background:#1a1206;color:#fff8e8;font-family:'Noto Sans Bengali',sans-serif;line-height:1.5}
main{max-width:720px;margin:auto;padding:16px 16px 96px}
a{color:#ffd166;text-decoration:none}
a:focus-visible{outline:2px solid #fff8e8;outline-offset:2px}
h1{font-size:24px;margin:8px 0 16px}
.grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}
.card{display:flex;flex-direction:column;background:#241705;border:1px solid rgba(255,209,102,.22);border-radius:14px;overflow:hidden}
.pic{display:block;aspect-ratio:1;background:#3d2405}
.pic img{width:100%;height:100%;object-fit:cover}
.info{padding:8px 10px 10px;display:flex;flex-direction:column;flex:1}
.name{color:#fff8e8;font-weight:700;overflow-wrap:anywhere}
.shop{font-size:13px;opacity:.6}
.price{color:#ffb703;font-size:20px;font-weight:700;margin:auto 0 8px}
.btn{display:block;text-align:center;background:#ffb703;color:#1a1206;font-weight:700;border-radius:10px;padding:10px}
.photo{display:block;width:100%;max-height:70vh;object-fit:contain;background:#241705;border-radius:14px}
.bar{position:fixed;left:0;right:0;bottom:0;padding:12px 16px;background:#1a1206;border-top:1px solid rgba(255,209,102,.22)}
.bar .btn{max-width:688px;margin:auto}
.back{display:block;text-align:center;padding:12px}
"""

def page(title, desc, url, body, head=""):
    t, d = escape(title), escape(desc)
    return f"""<!DOCTYPE html>
<html lang="bn"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{t}</title><meta name="description" content="{d}">
<link rel="canonical" href="{url}">
<meta property="og:title" content="{t}"><meta property="og:description" content="{d}">
<meta property="og:url" content="{url}">{head}
<meta name="theme-color" content="#1a1206">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+Bengali:wght@400;700&display=swap">
<style>{CSS}</style>
</head><body><main>{body}</main></body></html>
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
        pic = f'<img class="photo" src="{escape(img)}" alt="{escape(name)}">' if img else ""
        body = (f'{pic}<h1>{escape(name)}</h1><div class="shop">{escape(shop)}</div><div class="price">৳{price}</div>'
                f'<a class="back" href="/products/">সব প্রোডাক্ট</a>'
                f'<div class="bar"><a class="btn" href="{order}">🛒 অর্ডার করুন</a></div>')
        (out / fname).write_text(page(f"{name} — দাম ৳{price} | Honey Bee Bazar", desc, url, body, head), encoding="utf-8")
        urls.append(url)
        thumb = f'<img src="{escape(img)}" alt="{escape(name)}" loading="lazy">' if img else ""
        link = escape(quote(fname))
        links.append(f'<li class="card"><a class="pic" href="{link}">{thumb}</a><div class="info">'
                     f'<a class="name" href="{link}">{escape(name)}</a><div class="shop">{escape(shop)}</div>'
                     f'<div class="price">৳{price}</div><a class="btn" href="{order}">অর্ডার করুন</a></div></li>')
    (out / "index.html").write_text(page("সব প্রোডাক্ট | Honey Bee Bazar", "Honey Bee Bazar-এর সব প্রোডাক্ট ও দাম।",
        SITE + "/products/", f"<h1>সব প্রোডাক্ট</h1><ul class='grid'>{''.join(links)}</ul><div class='bar'><a class='btn' href='/honey-bee-bazar.html'>অ্যাপে যান</a></div>"), encoding="utf-8")
    xml = "".join(f"  <url><loc>{escape(u)}</loc></url>\n" for u in urls)
    (root / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + xml + "</urlset>\n", encoding="utf-8")
    return len(links)

if __name__ == "__main__":
    # আগে সব ডেটা আনা হয়; আনতে ব্যর্থ হলে পুরনো পাতা অক্ষত থাকে
    items = [(sid, str(s.get("shopName") or "Honey Bee দোকান"), pid, p)
             for sid, s in docs("shops") for pid, p in docs(f"shops/{quote(sid)}/publicStock")]
    if not items: raise SystemExit("কোনো প্রোডাক্ট পাওয়া যায়নি, কিছু বদলানো হলো না")
    print("পাতা তৈরি:", build(items))
