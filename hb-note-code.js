/* hb-note-code.js
   HoneyBeeNote সংযোগ কোড — নতুন, আলাদা ফাইল। POS-এর আগের কোডে কিছু বদলায় না।
   সেটিং (SALES INVOICE সেটিং) মডালে একটা বাটন যোগ করে। */
(function () {
  'use strict';

  var ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 অক্ষর, গোলমেলে অক্ষর (0,O,1,I) বাদ
  var BTN = 'width:100%;padding:11px;border-radius:10px;border:1px solid #e3cf9f;background:#c9a23c;color:#2b1d05;font-weight:700;font-size:15px;cursor:pointer;margin:0 0 8px;';
  var BTN_LIGHT = 'width:100%;padding:11px;border-radius:10px;border:1px solid #e3cf9f;background:#fff7e6;color:#5b3f12;font-weight:600;font-size:15px;cursor:pointer;margin:0;';

  function genCode() {
    var a = new Uint8Array(16);
    crypto.getRandomValues(a);
    var s = '';
    for (var i = 0; i < 16; i++) s += ALPHA[a[i] % 32]; // 256 % 32 == 0, তাই পক্ষপাত নেই
    return s;
  }
  function pretty(c) { return c.replace(/(.{4})(?=.)/g, '$1-'); }
  function el(tag, css, txt) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (txt != null) e.textContent = txt;
    return e;
  }
  function session() {
    try { return typeof getSession === 'function' ? getSession() : null; } catch (e) { return null; }
  }
  function shopName() {
    var t = document.getElementById('shopTitle');
    return (t && t.textContent.trim()) || '';
  }
  function stamp() {
    try { return firebase.firestore.FieldValue.serverTimestamp(); } catch (e) { return new Date(); }
  }

  function openPanel() {
    var s = session();
    var ov = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;');
    var box = el('div', 'background:#fffaf0;color:#3b2a0b;max-width:380px;width:100%;border-radius:16px;padding:18px;max-height:90vh;overflow:auto;text-align:left;');
    box.appendChild(el('h3', 'margin:0 0 6px;', '📝 HoneyBeeNote কোড'));
    box.appendChild(el('p', 'margin:0 0 12px;font-size:13px;color:#6b5a3a;', 'এই কোড HoneyBeeNote-এর "Add New Shop"-এ দিলে ওই অ্যাপে আপনার দোকানের পণ্য দেখা যাবে। কোড কাউকে না দেখানোই ভালো।'));

    var msg = el('p', 'margin:8px 0;font-size:13px;min-height:18px;color:#8a2c2c;');
    var shown = el('div', 'display:none;margin:0 0 12px;padding:12px;border-radius:10px;background:#fff;border:2px dashed #c9a23c;text-align:center;');
    var codeTxt = el('div', 'font-family:monospace;font-size:19px;font-weight:700;letter-spacing:1px;word-break:break-all;margin:0 0 8px;');
    var copyBtn = el('button', BTN_LIGHT, '📋 কপি করুন');
    copyBtn.type = 'button';
    shown.appendChild(codeTxt);
    shown.appendChild(copyBtn);

    var gen = el('button', BTN, '➕ নতুন কোড তৈরি করুন');
    gen.type = 'button';
    var listTitle = el('p', 'margin:14px 0 6px;font-size:13px;font-weight:700;', 'আগের কোডগুলো');
    var list = el('div', '');
    var close = el('button', BTN_LIGHT, 'বন্ধ করুন');
    close.type = 'button';

    box.appendChild(gen);
    box.appendChild(msg);
    box.appendChild(shown);
    box.appendChild(listTitle);
    box.appendChild(list);
    box.appendChild(el('div', 'height:10px;'));
    box.appendChild(close);
    ov.appendChild(box);
    document.body.appendChild(ov);

    function shut() { if (ov.parentNode) ov.parentNode.removeChild(ov); }
    close.addEventListener('click', shut);
    ov.addEventListener('click', function (e) { if (e.target === ov) shut(); });

    if (!s || !s.shopId || typeof db === 'undefined') {
      msg.textContent = 'দোকানের তথ্য পাওয়া যায়নি। আগে লগইন আছে কিনা দেখুন।';
      gen.disabled = true;
      return;
    }

    copyBtn.addEventListener('click', function () {
      var c = codeTxt.textContent;
      try {
        navigator.clipboard.writeText(c).then(function () { copyBtn.textContent = '✓ কপি হয়েছে'; });
      } catch (e) { copyBtn.textContent = 'কোডটা চেপে ধরে কপি করুন'; }
    });

    function loadList() {
      list.textContent = '';
      db.collection('noteLinks').where('shopId', '==', s.shopId).get().then(function (qs) {
        var rows = [];
        qs.forEach(function (d) { rows.push({ id: d.id, d: d.data() }); });
        rows.sort(function (a, b) {
          var x = a.d.createdAt && a.d.createdAt.toMillis ? a.d.createdAt.toMillis() : 0;
          var y = b.d.createdAt && b.d.createdAt.toMillis ? b.d.createdAt.toMillis() : 0;
          return y - x;
        });
        if (!rows.length) { list.appendChild(el('p', 'font-size:13px;color:#8b7f6c;margin:0;', 'এখনো কোনো কোড নেই।')); return; }
        rows.forEach(function (r) {
          var row = el('div', 'display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid #eadfc4;');
          var info = el('div', 'flex:1;min-width:0;');
          info.appendChild(el('div', 'font-family:monospace;font-size:13px;word-break:break-all;', pretty(r.id)));
          info.appendChild(el('div', 'font-size:12px;color:' + (r.d.active ? '#1d6b3a' : '#8a2c2c') + ';', r.d.active ? 'চালু' : 'বন্ধ'));
          row.appendChild(info);
          if (r.d.active) {
            var off = el('button', 'padding:6px 10px;border-radius:8px;border:0;background:#eadfc4;color:#3b2a0b;font-size:13px;cursor:pointer;', 'বন্ধ করুন');
            off.type = 'button';
            var armed = false;
            off.addEventListener('click', function () {
              if (!armed) {
                armed = true; off.textContent = 'নিশ্চিত?'; off.style.background = '#c62828'; off.style.color = '#fff';
                setTimeout(function () { armed = false; off.textContent = 'বন্ধ করুন'; off.style.background = '#eadfc4'; off.style.color = '#3b2a0b'; }, 3000);
                return;
              }
              db.collection('noteLinks').doc(r.id).update({ active: false }).then(loadList).catch(function () {
                msg.textContent = 'কোডটা বন্ধ করা যায়নি।';
              });
            });
            row.appendChild(off);
          }
          list.appendChild(row);
        });
      }).catch(function () {
        list.appendChild(el('p', 'font-size:13px;color:#8a2c2c;margin:0;', 'তালিকা আনা যায়নি। (Firestore rules যোগ হয়েছে কিনা দেখুন।)'));
      });
    }

    gen.addEventListener('click', function () {
      msg.textContent = '';
      gen.disabled = true;
      var code = genCode();
      db.collection('noteLinks').doc(code).set({
        shopId: s.shopId,
        shopName: shopName(),
        active: true,
        createdAt: stamp()
      }).then(function () {
        codeTxt.textContent = pretty(code);
        copyBtn.textContent = '📋 কপি করুন';
        shown.style.display = 'block';
        gen.disabled = false;
        loadList();
      }).catch(function () {
        msg.textContent = 'কোড তৈরি হয়নি। শুধু দোকানের মালিক (admin) তৈরি করতে পারেন, আর Firestore rules যোগ থাকতে হবে।';
        gen.disabled = false;
      });
    });

    loadList();
  }

  function inject() {
    if (document.getElementById('hbNoteCodeBtn')) return;
    var closeBtn = document.getElementById('shopSettingsCloseBtn');
    if (!closeBtn || !closeBtn.parentNode) return;
    var b = document.createElement('button');
    b.id = 'hbNoteCodeBtn';
    b.type = 'button';
    b.className = 'btn';
    b.style.cssText = 'width:100%; margin-bottom:8px; background:#eaf4ee; color:#1d4d33; border:1px solid #b9d8c4;';
    b.textContent = '📝 HoneyBeeNote কোড';
    b.addEventListener('click', openPanel);
    closeBtn.parentNode.insertBefore(b, closeBtn);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject);
  else inject();
})();
