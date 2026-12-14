/* hb-note-code.js  (সংস্করণ ২৪ — সাধারণ চ্যাট অর্ডার থেকে আলাদা)
   HoneyBeeNote সংযোগ কোড — নতুন, আলাদা ফাইল। POS-এর আগের কোডে কিছু বদলায় না।
   নিয়ম:
   • কাস্টমার লিস্ট থেকে নাম+নাম্বার সেভ থাকা কাস্টমার বেছে এক ক্লিকে কোড তৈরি + WhatsApp খোলে
   • এক নাম্বারে একটাই চালু কোড (আগের কোড থাকলে সেটাই আবার পাঠায়)
   • একই কাস্টমার অন্য নাম্বার দিলে, পুরনো নাম্বারের কোড নিজে থেকে বন্ধ হয়
   • POS খোলা থাকলে প্রতি ৩০ সেকেন্ডে কাস্টমারের মোট বাকি (POS-এর নিজের getCustomerTotalDue দিয়ে)
     কোডের রেকর্ডে লিখে রাখে, যাতে HoneyBeeNote সেটা দেখাতে পারে
   • একই সাথে কাস্টমারের প্রোডাক্ট রিটার্ন আর পেমেন্ট (বাকি জমা) হিস্টরিও লিখে রাখে
   • "জমা নিন" ফর্মে 🏷️ ছাড় (ডিসকাউন্ট)-এর ঘর + "এই কাস্টমার থেকে মোট লাভ" দেখায়; ছাড় দিলে বাকি মালগুলোর দাম কমে
     (তাই লাভ-ক্ষতির সব রিপোর্টে ছাড় আপনাআপনি ধরা পড়ে, নগদ/ব্যাংকের হিসাবে হাত পড়ে না)
   • কোন কোন মাল বাকিতে আছে (দাম / দেওয়া / বাকি) তার তালিকাও লিখে রাখে
   • "HoneyBeeNote অর্ডার" কার্ড (মুদি লিস্টের নিচে): কাস্টমারের অর্ডারে দোকানদার নিজে দাম বসান,
     "কুইক সেল" চাপলে নাম/নাম্বার/মাল/দাম বসে কুইক সেল খোলে। কাস্টমার কোনো দাম দেখে না
   • POS-এর পুরো প্রোডাক্ট তালিকার শুধু নাম (দাম/স্টক/কেনা দাম ছাড়া, গোপন মাল বাদে) noteCatalog-এ রাখে,
     যাতে কাস্টমার HoneyBeeNote-এ মাল খুঁজে অর্ডার দিতে পারে */
(function () {
  'use strict';

  var APP_URL = 'https://honeybeepos.github.io/honeybeenote/';
  var ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 অক্ষর, গোলমেলে অক্ষর (0,O,1,I) বাদ
  var BTN = 'width:100%;padding:11px;border-radius:10px;border:1px solid #e3cf9f;background:#fff7e6;color:#5b3f12;font-weight:600;font-size:15px;cursor:pointer;margin:0;';
  var SEND = 'padding:8px 12px;border-radius:10px;border:0;background:#25a244;color:#fff;font-weight:700;font-size:14px;cursor:pointer;white-space:nowrap;';

  /* 🔙 ফোনের Back চাপলে খোলা পপআপ বন্ধ হয় (hb-back.js-এর hbBackHook-এ জুড়ে)।
     পাতা পরে নিজে hbBackHook বসালেও আমরা আগে সামলাই, না পারলে তার হুকে ছেড়ে দিই। */
  var backStack = [];
  function pushBack(fn) { backStack.push(fn); }
  function popBack(fn) { backStack = backStack.filter(function (x) { return x !== fn; }); }
  (function () {
    var inner = window.hbBackHook, busy = false;
    function hook() {
      if (backStack.length) { var f = backStack.pop(); try { f(); } catch (e) {} return true; }
      if (busy || typeof inner !== 'function') return false;
      busy = true; // নিজেকে নিজে ডাকার চক্র ঠেকাই
      try { return !!inner.apply(this, arguments); } catch (e) { return false; } finally { busy = false; }
    }
    try { Object.defineProperty(window, 'hbBackHook', { configurable: true, get: function () { return hook; }, set: function (f) { inner = f; } }); }
    catch (e) { window.hbBackHook = hook; }
  })();

  function genCode() {
    var a = new Uint8Array(16);
    crypto.getRandomValues(a);
    var s = '';
    for (var i = 0; i < 16; i++) s += ALPHA[a[i] % 32]; // 256 % 32 == 0, তাই পক্ষপাত নেই
    return s;
  }
  function pretty(c) { return c.replace(/(.{4})(?=.)/g, '$1-'); }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function digits(p) { return String(p || '').replace(/\D/g, ''); }
  function sameName(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(); }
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
  function customers() {
    try { return (typeof shopCustomers !== 'undefined' && Array.isArray(shopCustomers)) ? shopCustomers : null; } catch (e) { return null; }
  }
  function stamp() {
    try { return firebase.firestore.FieldValue.serverTimestamp(); } catch (e) { return new Date(); }
  }
  function waUrl(ph, code) {
    var sn = shopName();
    var text = 'HoneyBeeNote-এ ' + (sn ? '"' + sn + '" ' : '') + 'দোকান যুক্ত করার গোপন কোড:\n\n' +
      pretty(code) + '\n\nঅ্যাপ: ' + APP_URL + '\n\nকোডটা অন্য কাউকে দেবেন না।';
    return 'https://wa.me/' + ph + '?text=' + encodeURIComponent(text);
  }

  /* ---------- 📒 মালের নামের তালিকা (দাম/স্টক ছাড়া) → noteCatalog/{shopId} ---------- */
  var cat = { off: false, busy: false, last: 0 };
  function hash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return String(h); }
  function syncCatalog(force) {
    if (cat.off || cat.busy) return;
    if (!force && Date.now() - cat.last < 120000) return; // সর্বোচ্চ ২ মিনিটে একবার দেখি
    var s = session();
    if (!s || !s.shopId || typeof db === 'undefined' || typeof bccLoadProducts !== 'function') return;
    cat.last = Date.now();
    var names = [];
    try {
      var seen = {};
      bccLoadProducts().forEach(function (p) {
        if (!p || p.isPrivate) return; // গোপন মাল কখনো না
        var n = String(p.name || '').trim().slice(0, 80), k = n.toLowerCase();
        if (n && !seen[k]) { seen[k] = 1; names.push(n); }
      });
      names.sort(function (a, b) { return a.localeCompare(b); });
      names = names.slice(0, 8000);
    } catch (e) { return; }
    var json = JSON.stringify(names), sig = hash(json), key = 'hb-note-cat-' + s.shopId;
    try { if (localStorage.getItem(key) === sig) return; } catch (e) {} // বদলায়নি — লিখি না
    cat.busy = true;
    db.collection('noteCatalog').doc(s.shopId).set({ namesJson: json, count: names.length, updatedAt: stamp() }).then(function () {
      try { localStorage.setItem(key, sig); } catch (e) {}
    }).catch(function (e) {
      if (e && e.code === 'permission-denied') cat.off = true; // admin না হলে চুপচাপ বন্ধ
    }).then(function () { cat.busy = false; });
  }

  /* ---------- 🐝 HoneyBeeNote অর্ডার ---------- */
  var ord = { list: [], unsub: null, shop: null, off: false, render: null };
  function ms(x) { return x && x.toMillis ? x.toMillis() : (x instanceof Date ? x.getTime() : (typeof x === 'string' ? (Date.parse(x) || 0) : 0)); }
  function catalogMatch(text) {
    try {
      var tx = String(text || '').trim().toLowerCase();
      return (typeof bccLoadProducts === 'function' ? bccLoadProducts() : []).filter(function (p) { return String(p.name || '').trim().toLowerCase() === tx; })[0] || null;
    } catch (e) { return null; }
  }
  /* 🔔 কাস্টমারের "Ring shop" → ৩০ সেকেন্ড রিংটোন, বন্ধ করার বাটনসহ */
  var ring = { ctx: null, timer: null, stopAt: null, box: null };
  function ringCtx() {
    try {
      if (!ring.ctx) ring.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ring.ctx.state === 'suspended') ring.ctx.resume();
    } catch (e) {}
    return ring.ctx;
  }
  document.addEventListener('pointerdown', ringCtx); // ব্রাউজার একবার ট্যাপ না করলে শব্দ বাজাতে দেয় না
  function beep() {
    var c = ringCtx();
    if (c) [0, 0.25, 0.5].forEach(function (t) {
      var o = c.createOscillator(), g = c.createGain(), at = c.currentTime + t;
      o.type = 'square'; o.frequency.value = 1200; g.gain.value = 0.5;
      o.connect(g); g.connect(c.destination); o.start(at); o.stop(at + 0.18);
    });
    try { if (navigator.vibrate) navigator.vibrate([400, 200, 400]); } catch (e) {}
  }
  function stopRing() {
    clearInterval(ring.timer); clearTimeout(ring.stopAt);
    if (ring.box) ring.box.remove();
    ring.box = ring.timer = null;
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
  }
  function startRing(msg) {
    stopRing();
    var box = document.createElement('div'), t = document.createElement('div'), b = document.createElement('button');
    box.style.cssText = 'position:fixed;left:12px;right:12px;top:60px;z-index:2147483647;background:#b45309;color:#fff;border-radius:14px;padding:16px;text-align:center;font-weight:700';
    t.textContent = msg; b.type = 'button'; b.textContent = '🔕 রিং বন্ধ করে অর্ডার দেখুন';
    b.style.cssText = 'margin-top:12px;width:100%;padding:12px;border:0;border-radius:10px;font-weight:700';
    b.onclick = function () { stopRing(); openOrders(); };
    box.appendChild(t); box.appendChild(b); document.body.appendChild(box); ring.box = box;
    beep(); ring.timer = setInterval(beep, 1500); ring.stopAt = setTimeout(function () { clearInterval(ring.timer); }, 30000);
  }
  /* 📞 কাস্টমারের অডিও কল (WebRTC) — ধরলে কথা বলা যায় */
  var cl = null, ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }] };
  function incomingCall(id, name) {
    var ref = db.collection('noteOrders').doc(id).collection('call').doc('now');
    ref.get().then(function (snap) {
      var d = snap.data();
      if (cl || !d || d.state !== 'ringing' || Date.now() - new Date(d.at).getTime() > 60000) return;
      var c = cl = { ref: ref, d: d };
      c.box = el('div', 'position:fixed;inset:0;z-index:2147483647;background:#10181d;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:24px;text-align:center;font-size:20px;font-weight:700;');
      var t = el('div', '', '📞 ' + name + ' কল করছেন'), au = el('audio', ''), yes, no;
      au.autoplay = true;
      function button(txt, bg, fn) {
        var b = el('button', 'width:220px;padding:16px;border:0;border-radius:999px;color:#fff;font-size:18px;font-weight:700;background:' + bg, txt);
        b.type = 'button'; b.onclick = fn; return b;
      }
      function quiet() { clearInterval(c.tone); try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {} }
      function end(tell) {
        if (cl !== c) return;
        cl = null; quiet(); clearTimeout(c.miss); if (c.off) c.off();
        if (c.mic) c.mic.getTracks().forEach(function (x) { x.stop(); });
        if (c.pc) c.pc.close();
        c.box.remove();
        if (tell) ref.update({ state: 'ended' }).catch(function () {});
      }
      function answer() {
        quiet(); clearTimeout(c.miss); yes.remove(); no.textContent = 'কল কাটুন'; t.textContent = 'সংযোগ হচ্ছে…';
        navigator.mediaDevices.getUserMedia({ audio: true }).then(function (mic) {
          if (cl !== c) { mic.getTracks().forEach(function (x) { x.stop(); }); return; }
          c.mic = mic;
          var pc = c.pc = new RTCPeerConnection(ICE);
          mic.getTracks().forEach(function (x) { pc.addTrack(x, mic); });
          pc.ontrack = function (e) { au.srcObject = e.streams[0]; au.play().catch(function () {}); };
          pc.onconnectionstatechange = function () {
            if (pc.connectionState === 'connected') t.textContent = '🟢 ' + name + ' — কথা বলুন';
            if (pc.connectionState === 'failed') { end(true); alertOrder('কল সংযোগ হয়নি। Wi-Fi বা চ্যাটে চেষ্টা করুন।'); }
          };
          return pc.setRemoteDescription({ type: 'offer', sdp: d.offer })
            .then(function () { return pc.createAnswer(); })
            .then(function (a) { return pc.setLocalDescription(a); })
            .then(function () {
              return new Promise(function (ok) {
                if (pc.iceGatheringState === 'complete') return ok();
                setTimeout(ok, 3000);
                pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete') ok(); });
              });
            })
            .then(function () { if (cl === c) return ref.update({ answer: pc.localDescription.sdp, state: 'answered' }); });
        }).catch(function () { end(true); alertOrder('কল ধরা যায়নি। মাইকের অনুমতি দিন।'); });
      }
      yes = button('✅ ধরুন', '#16a34a', answer);
      no = button('❌ কাটুন', '#c62828', function () { end(true); });
      [t, au, yes, no].forEach(function (n) { c.box.appendChild(n); });
      document.body.appendChild(c.box);
      beep(); c.tone = setInterval(beep, 1500);
      c.miss = setTimeout(function () { end(false); }, 60000);
      c.off = ref.onSnapshot(function (s) { var v = s.data(); if (!v || v.cid !== d.cid || v.state === 'ended') end(false); });
    }).catch(function () {});
  }
  function newMessage(id, x) {
    var plain = '💬 নতুন মেসেজ: ' + (x.customerName || 'কাস্টমার') + ' — ' + (x.text || '');
    db.collection('noteOrders').doc(id).collection('msgs').orderBy('at', 'desc').limit(1).get().then(function (q) {
      var m = q.docs[0] && q.docs[0].data();
      if (m && m.from === 'c' && String(m.text || '').indexOf('📞') === 0) incomingCall(id, x.customerName || 'কাস্টমার');
      else if (m && m.from === 'c' && String(m.text || '').indexOf('🔔') === 0 && !x.seenAt) startRing('🔔 ' + (x.customerName || 'কাস্টমার') + ' ডাকছেন — ' + (x.text || ''));
      else alertOrder(plain);
    }).catch(function () { alertOrder(plain); });
  }
  /* ⏰ দাম পাঠানোর পর কাস্টমার চুপ থাকলে মনে করানো — ১০ মিনিটে একবার */
  function remindCustomer(o, b) {
    if (Date.now() - ms(o.remindAt) < 600000) { alertOrder('একটু আগে পাঠানো হয়েছে, ১০ মিনিট পরে আবার দিন।'); return; }
    b.disabled = true;
    var text = '⏰ দাম পাঠানো হয়েছে' + (o.priceText ? ' (' + o.priceText + ')' : '') + '। দেখে "রাজি" বা "বাতিল" করুন।';
    var ref = db.collection('noteOrders').doc(o.id);
    ref.collection('msgs').add({ from: 's', text: text.slice(0, 500), at: new Date() }).then(function () {
      return ref.update({ smAt: new Date(), remindAt: new Date(), updatedAt: stamp() });
    }).then(function () { o.remindAt = new Date(); b.textContent = '✓ মনে করানো হয়েছে'; })
      .catch(function () { b.disabled = false; alertOrder('পাঠানো হয়নি। আবার চেষ্টা করুন।'); });
  }
  /* 👀 নতুন অর্ডারের কার্ড পর্দায় এলে "দেখেছে" লেখা হয় — এরপর কাস্টমার আর রিং দিতে পারে না */
  function watchSeen(card, o) {
    if (o.status !== 'new' || o.seenAt || isChatOnly(o) || !window.IntersectionObserver) return;
    var io = new IntersectionObserver(function (es) {
      if (document.hidden || !es.some(function (e) { return e.isIntersecting; })) return;
      io.disconnect();
      db.collection('noteOrders').doc(o.id).update({ seenAt: new Date() }).catch(function () {});
    });
    io.observe(card);
  }
  /* 🗨️ অর্ডার কার্ডের ওপরে কাস্টমার কী বলছে (শেষ ৩টা) — চাপলে পুরো চ্যাট খোলে */
  var said = {};
  function customerSays(o) {
    var box = el('div', 'background:#fff7e6;border:1px solid #e3cf9f;border-radius:10px;padding:8px 10px;margin:4px 0 8px;cursor:pointer;word-break:break-word;');
    function show(list) {
      box.textContent = '';
      list.forEach(function (t) { box.appendChild(el('div', 'font-size:16px;font-weight:700;line-height:1.4;', t)); });
      var hint = el('div', 'font-size:12px;color:#8b7f6c;', (chatUnread(o) ? '🔴 ' : '') + '💬 ' + (list.length ? 'উত্তর দিতে চাপুন' : 'চ্যাট করুন'));
      if (chatUnread(o)) { // না-দেখা পর্যন্ত নড়তে ও জ্বলতে থাকে
        hint.className = 'hb-say-new';
        hint.style.cssText = 'display:inline-block;margin-top:4px;padding:6px 12px;border-radius:999px;background:#c62828;color:#fff;font-size:13px;font-weight:700;';
      }
      box.appendChild(hint);
    }
    var key = ms(o.cmAt), c = said[o.id];
    show(c ? c.list : []);
    if (key && (!c || c.key !== key)) db.collection('noteOrders').doc(o.id).collection('msgs').orderBy('at', 'desc').limit(20).get().then(function (q) {
      var list = q.docs.map(function (d) { return d.data(); }).filter(function (m) { return m.from === 'c' && !m.del; }).slice(0, 3).reverse().map(function (m) {
        var t = String(m.text || '');
        return m.audio ? '🎤 ভয়েস মেসেজ' : t.indexOf('🔔') === 0 ? '🔔 কাস্টমার রিং দিয়েছেন' : t;
      });
      said[o.id] = { key: key, list: list }; show(list);
    }).catch(function () {});
    if (!document.getElementById('hbSayCss')) {
      var css = el('style', '', '@keyframes hbSay{0%,100%{transform:scale(1);box-shadow:0 0 0 0 rgba(198,40,40,.7)}50%{transform:scale(1.07);box-shadow:0 0 0 8px rgba(198,40,40,0)}}.hb-say-new{animation:hbSay 1.1s ease-in-out infinite}');
      css.id = 'hbSayCss'; document.head.appendChild(css);
    }
    box.addEventListener('click', function () { openChat(o); show(said[o.id] ? said[o.id].list : []); });
    return box;
  }
  function updateBadge() {
    var b = document.getElementById('hbNoteOrdBadge');
    if (!b) return;
    var n = ord.list.filter(function (o) { return (o.status === 'new' || o.status === 'accepted') && !isChatOnly(o); }).length;
    if (n > 0) { b.textContent = n > 99 ? '99+' : String(n); b.style.display = 'flex'; b.style.alignItems = 'center'; b.style.justifyContent = 'center'; }
    else b.style.display = 'none';
  }
  function alertOrder(msg) {
    try { if (navigator.vibrate) navigator.vibrate([300, 150, 300]); } catch (e) {}
    try { if (typeof toast === 'function') toast(msg); } catch (e) {}
  }
  /* 🔔 নোটিফিকেশনে চাপলে সরাসরি "HoneyBeeNote অর্ডার" পাতা:
     • অ্যাপ বন্ধ ছিল → ঠিকানায় ?open=noteorders থাকে
     • অ্যাপ খোলা ছিল (ব্রাউজার) → সার্ভিস ওয়ার্কার বার্তা পাঠায় (hbPushOpen) */
  function openFromPush() {
    var tries = 0;
    (function go() {
      if (session() && typeof db !== 'undefined') { startOrders(); openOrders(); return; }
      if (++tries < 40) setTimeout(go, 500); // লগইন শেষ হওয়া পর্যন্ত অপেক্ষা (সর্বোচ্চ ২০ সেকেন্ড)
    })();
  }
  try {
    if (new URLSearchParams(location.search).get('open') === 'noteorders') {
      history.replaceState(null, '', location.pathname);
      setTimeout(openFromPush, 800);
    }
  } catch (e) {}
  try {
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', function (ev) {
      var d = ev && ev.data && ev.data.hbPushOpen;
      if (d && d.type === 'hb-note-order') openFromPush();
    });
  } catch (e) {}
  var CHATTXT = '💬 Chat with shop'; /* অর্ডার ছাড়া সাধারণ চ্যাটের লুকানো রেকর্ড */
  function isChatOnly(o) { return o && o.text === CHATTXT; }
  function startOrders() {
    var s = session();
    if (ord.off || !s || !s.shopId || typeof db === 'undefined') return;
    if (ord.unsub && ord.shop === s.shopId) return;
    if (ord.unsub) { try { ord.unsub(); } catch (e) {} ord.unsub = null; }
    ord.shop = s.shopId; ord.seen = false;
    ord.unsub = db.collection('noteOrders').where('shopId', '==', s.shopId).onSnapshot(function (qs) {
      var a = [];
      qs.forEach(function (d) { var x = d.data(); x.id = d.id; a.push(x); });
      var cut = Date.now() - 30 * 86400000; // ৩০ দিনের বেশি পুরনো অর্ডার লুকাই (সার্ভার রাতে সত্যিই মুছে দেয়)
      a = a.filter(function (x) { var m = ms(x.createdAt); return !m || m >= cut; });
      a.sort(function (x, y) { return ms(y.createdAt) - ms(x.createdAt); });
      ord.list = a;
      var oldSt = ord.st || {}, oldCm = ord.cm || {};
      if (ord.seen && qs.docChanges) { // অ্যাপ খোলা থাকলে: ভাইব্রেশন + বার্তা (প্রথম লোডে নয়)
        qs.docChanges().forEach(function (ch) {
          var x = ch.doc.data();
          if (ch.type === 'added' && x.status === 'new' && x.text !== CHATTXT) alertOrder('🐝 নতুন অর্ডার: ' + (x.customerName || 'কাস্টমার') + ' — ' + (x.text || ''));
          else if (ch.type === 'modified' && x.status === 'accepted' && x.ack && oldSt[ch.doc.id] !== 'accepted') alertOrder('✅ কাস্টমার রাজি: ' + (x.customerName || '') + ' — ' + (x.text || '') + ' (কুইক সেল করুন)');
          else if (ch.type === 'modified' && x.status === 'cancelled' && x.ack && oldSt[ch.doc.id] !== 'cancelled') alertOrder('🚫 কাস্টমার বাতিল করেছেন: ' + (x.customerName || '') + ' — ' + (x.text || ''));
          else if (ch.type === 'modified' && ms(x.cmAt) > (oldCm[ch.doc.id] || 0)) newMessage(ch.doc.id, x);
        });
      }
      if (!ord.seen) a.forEach(function (x) { if (Date.now() - ms(x.cmAt) < 60000) incomingCall(x.id, x.customerName || 'কাস্টমার'); }); // পুশ থেকে অ্যাপ খুললে
      ord.st = {}; ord.cm = {};
      a.forEach(function (x) { ord.st[x.id] = x.status; ord.cm[x.id] = ms(x.cmAt); });
      ord.seen = true;
      updateBadge();
      if (ord.render) ord.render();
      dueState.codes = null; syncDues(true); // কাস্টমারের অ্যাপে অবস্থা/সংখ্যা দ্রুত পৌঁছাতে
    }, function (e) {
      ord.unsub = null;
      if (e && e.code === 'permission-denied') ord.off = true;
    });
  }
  function setOrder(id, data) {
    data.updatedAt = stamp();
    return db.collection('noteOrders').doc(id).update(data);
  }
  /* কুইক সেলে নাম + নাম্বার + মাল + দাম + ধরন "বাকি" বসিয়ে দেয়। কিছু ফাঁকা বা মুছে গেলে বারবার আবার বসায়।
     অর্ডার "সফল" হয় না এখানে — হয় যখন দোকানদার "⚡ সম্পূর্ণ হিসাব যোগ করুন" চেপে সেল সত্যিই সেভ করেন (checkSale) */
  function goQuick(o, price) {
    var tx = String(o.text || '').trim(), qty = Number(o.qty) || 1, navDone = false, tries = 0;
    function custOk() {
      try { return typeof qsCustPicker !== 'undefined' && !!(qsCustPicker.getSelected && qsCustPicker.getSelected()); } catch (e) { return false; }
    }
    function fillOnce(force) {
      var it = document.getElementById('qsItem'), q = document.getElementById('qsQty'), p = document.getElementById('qsPrice'), c = document.getElementById('qsCost');
      if (!navDone) {
        var tab = document.querySelector('.tab-btn[data-tab="add"]'); if (tab) tab.click();
        var chip = document.querySelector('#customerModeGroup .status-chip[data-m="quick"]'); if (chip) chip.click();
        navDone = true;
      }
      var tg = document.querySelector('#qsTypeGroup .status-chip[data-s="বাকি"]'); // ধরন: বাকি
      if (tg && !(tg.classList && tg.classList.contains('active')) && (force || !document.querySelector('#qsTypeGroup .status-chip.active'))) tg.click();
      try { if (!custOk() && typeof qsCustPicker !== 'undefined') qsCustPicker.setSelected({ name: o.customerName || '', phone: o.phone || '' }); } catch (e) {}
      // প্রথমবার জোর করে বসাই; পরের চেষ্টায় শুধু ফাঁকা/মুছে গেলে — যাতে দোকানদার কিছু বদলালে আমি উল্টে না দিই
      if (it && (force ? String(it.value).trim() !== tx : String(it.value).trim() === '')) {
        it.value = tx; try { delete it.dataset.productId; } catch (e) {}
        var m = catalogMatch(tx);
        if (m) {
          it.dataset.productId = m.id;
          if (c) c.value = m.buy || '';
          ['bccToggleWeightUI', 'bccToggleSerialUI', 'bccToggleVariantUI'].forEach(function (fn) {
            try { if (typeof window[fn] === 'function') window[fn]('qsQty', m); } catch (e) {}
          });
        }
      }
      if (q && (force ? Number(q.value) !== qty : (String(q.value) === '' || Number(q.value) === 0))) q.value = qty;
      if (p && (force ? Number(p.value) !== Number(price) : (String(p.value) === '' || Number(p.value) === 0))) p.value = price;
      try { updateTotalPreview('qsQty', 'qsPrice', 'qsTotalPreview'); } catch (e) {}
    }
    function filled() {
      var it = document.getElementById('qsItem'), p = document.getElementById('qsPrice');
      return !!(it && String(it.value).trim() !== '' && p && Number(p.value) > 0 && custOk());
    }
    var stable = 0;
    function loop() {
      fillOnce(tries === 0); tries++;
      if (filled()) { stable++; if (stable === 1) { var it = document.getElementById('qsItem'); if (it && it.scrollIntoView) it.scrollIntoView({ block: 'center' }); } if (stable >= 3) return; }
      else stable = 0;
      if (tries < 10) { setTimeout(loop, 400); return; }
      if (!filled()) {
        var msg = 'অটো বসেনি — নিজে লিখুন: ' + (o.customerName || '') + ' · ' + tx + ' × ' + qty + ' · দাম ' + price;
        try { if (typeof toast === 'function') toast(msg); else alert(msg); } catch (e) {}
      }
    }
    ['program-bizmgmt', 'program-orders', 'program-monitor', 'program-ops'].forEach(function (id) {
      var e = document.getElementById(id);
      if (e && e.style.display !== 'none' && e.style.display !== '' && typeof closeMiniProgram === 'function') closeMiniProgram(id);
    });
    setTimeout(loop, 40);
  }

  /* ফর্দের সব মাল POS-এর কুইক সেলের "➕ আইটেমটি তালিকায় যোগ করুন"-এ একটা একটা করে বসায়।
     শেষে দোকানদার "জমা দিয়েছে" লিখে সেভ করেন। */
  function goMulti(o, items) {
    var navDone = false, i = 0, tries = 0;
    function addBtn() {
      var bs = document.querySelectorAll('button');
      for (var k = 0; k < bs.length; k++) if (/আইটেমটি\s*তালিকায়\s*যোগ/.test(bs[k].textContent || '')) return bs[k];
      return null;
    }
    function ev(e) { try { e.dispatchEvent(new Event('input', { bubbles: true })); } catch (x) {} }
    function say(m) { try { if (typeof toast === 'function') toast(m); else alert(m); } catch (e) {} }
    function custOk() { try { return typeof qsCustPicker !== 'undefined' && !!(qsCustPicker.getSelected && qsCustPicker.getSelected()); } catch (e) { return false; } }
    function step() {
      var it = document.getElementById('qsItem'), q = document.getElementById('qsQty'), p = document.getElementById('qsPrice'), c = document.getElementById('qsCost');
      if (!navDone) {
        var tab = document.querySelector('.tab-btn[data-tab="add"]'); if (tab) tab.click();
        var chip = document.querySelector('#customerModeGroup .status-chip[data-m="quick"]'); if (chip) chip.click();
        navDone = true; setTimeout(step, 600); return;
      }
      var tg = document.querySelector('#qsTypeGroup .status-chip[data-s="বাকি"]');
      if (tg && !(tg.classList && tg.classList.contains('active'))) tg.click();
      try { if (!custOk() && typeof qsCustPicker !== 'undefined') qsCustPicker.setSelected({ name: o.customerName || '', phone: o.phone || '' }); } catch (e) {}
      if (i >= items.length) {
        try { if (it && it.scrollIntoView) it.scrollIntoView({ block: 'start' }); } catch (e) {}
        say('✅ ' + items.length + 'টি মাল তালিকায় যোগ হয়েছে — "জমা দিয়েছে" লিখে সেভ করুন');
        return;
      }
      if (!it || !p || !q) { if (++tries < 10) { setTimeout(step, 400); return; } say('কুইক সেল ফর্ম পাওয়া যায়নি — নিজে যোগ করুন'); return; }
      it.value = items[i].text; try { delete it.dataset.productId; } catch (e) {}
      if (c) { c.value = ''; ev(c); }
      var nm = items[i].text, noPrice = !(Number(items[i].price) > 0);
      q.value = 1; p.value = noPrice ? '' : items[i].price; ev(it); ev(q); ev(p);
      try { updateTotalPreview('qsQty', 'qsPrice', 'qsTotalPreview'); } catch (e) {}
      /* ফর্ম খালি/বদলে গেলে বুঝি মালটা যোগ হয়েছে → পরেরটা */
      function added() { var x = document.getElementById('qsItem'); return !x || String(x.value).trim() !== nm; }
      function waitManual(msg) { /* দোকানদার নিজে "যোগ করুন" চাপলে নিজেই পরের মালে যাবে */
        say(msg); try { (noPrice ? p : it).focus(); } catch (e) {}
        var waited = 0;
        (function w() {
          if (added()) { i++; setTimeout(step, 300); return; }
          if ((waited += 600) > 600000) { say('অপেক্ষা শেষ — বাকি মাল নিজে যোগ করুন'); return; }
          setTimeout(w, 600);
        })();
      }
      if (noPrice) { waitManual('✍️ ' + (i + 1) + '/' + items.length + ' — "' + nm + '": দাম লিখে "➕ আইটেমটি তালিকায় যোগ করুন" চাপুন'); return; }
      var b = addBtn();
      if (!b) { waitManual('"' + nm + '" — "➕ আইটেমটি তালিকায় যোগ করুন" চাপুন (' + (i + 1) + '/' + items.length + ')'); return; }
      b.click();
      var chk = 0;
      (function after() { /* যোগ হতে সময় লাগলে ২.৫ সেকেন্ড পর্যন্ত দেখি */
        if (added()) { i++; setTimeout(step, 300); return; }
        if ((chk += 300) < 2500) { setTimeout(after, 300); return; }
        waitManual('"' + nm + '" নিজে যোগ হয়নি — ফর্ম দেখে "➕ আইটেমটি তালিকায় যোগ করুন" চাপুন (' + (i + 1) + '/' + items.length + ')');
      })();
    }
    ['program-bizmgmt', 'program-orders', 'program-monitor', 'program-ops'].forEach(function (id) {
      var e = document.getElementById(id);
      if (e && e.style.display !== 'none' && e.style.display !== '' && typeof closeMiniProgram === 'function') closeMiniProgram(id);
    });
    setTimeout(step, 40);
  }

  /* কোন অর্ডারের সেল চলছে — মনে রাখি, আর সেল সত্যিই সেভ হলে অর্ডার "সফল" করি */
  function saveSale(x) { try { if (x) localStorage.setItem('hb-note-sale', JSON.stringify(x)); else localStorage.removeItem('hb-note-sale'); } catch (e) {} }
  function loadSale() {
    try { var r = JSON.parse(localStorage.getItem('hb-note-sale') || 'null'); if (r && Date.now() - r.since < 6 * 3600000) return r; } catch (e) {}
    return null;
  }
  ord.sale = loadSale();
  /* বিক্রির মালের নাম অর্ডারের মালের সাথে মেলে কিনা (বড়-ছোট হাতের অক্ষর আর বাড়তি ফাঁকা ধরি না) */
  function sameItem(sold, ordered) {
    var norm = function (v) { return String(v || '').toLowerCase().replace(/\s+/g, ' ').trim(); };
    var a = norm(sold), b = norm(ordered);
    if (!b) return true; // আপডেটের আগে শুরু হওয়া সেল
    return !!a && (a.indexOf(b) >= 0 || (a.length >= 3 && b.indexOf(a) >= 0));
  }
  /* ---- ফর্দ (একাধিক মাল) ---- */
  var UNL = { kg: 'কেজি', g: 'গ্রাম', pcs: 'পিস', ctn: 'কার্টন', dz: 'ডজন', l: 'লিটার' };
  function itemsOf(o) { try { var a = JSON.parse(o.itemsJson || 'null'); return Array.isArray(a) && a.length ? a : null; } catch (e) { return null; } }
  function lineAmt(i) { return r2(Number(i.r) || 0); } // প্রতি লাইনে দোকানদারের বসানো মোট দাম
  function checkSale() {
    var x = ord.sale;
    if (!x) return;
    if (Date.now() - x.since > 6 * 3600000) { ord.sale = null; saveSale(null); return; }
    var a = (typeof retailEntries !== 'undefined' && Array.isArray(retailEntries)) ? retailEntries : [];
    var hit = false, found = {};
    for (var i = 0; i < a.length && i < 60 && !hit; i++) {
      var e = a[i], tm = Date.parse(e.date) || 0;
      if (tm && tm < x.since - 5000) continue;
      if (e.item === 'Deposit Received' || e.status === 'ফেরত') continue;
      var same = x.phone ? digits(e.phone) === x.phone : sameName(e.name, x.name);
      if (same && Number(e.price) > 0) {
        if (x.multi) { // তালিকার সব মাল খাতায় এসেছে কিনা
          x.multi.forEach(function (nm, k) { if (sameItem(e.item, nm)) found[k] = true; });
          if (x.multi.every(function (nm, k) { return found[k]; })) hit = true;
        } else if (sameItem(e.item, x.item)) hit = true;
      }
    }
    if (hit) {
      ord.sale = null; saveSale(null);
      if (x.list) { // ফর্দের একটা মাল বিক্রি হলো; সব হলে অর্ডার "সফল"
        var dn = (x.done || []).concat([x.idx]);
        var all = (x.need || []).every(function (k) { return dn.indexOf(k) >= 0; });
        setOrder(x.id, all ? { status: 'done', sold: dn } : { sold: dn }).catch(function () {});
      } else setOrder(x.id, { status: 'done' }).catch(function () {});
    }
  }

  /* ---- 💬 অর্ডারের চ্যাট ---- */
  var chatSeen = {};
  try { chatSeen = JSON.parse(localStorage.getItem('hb-note-chatseen') || '{}') || {}; } catch (e) {}
  function chatUnread(o) { return ms(o.cmAt) > (chatSeen[o.id] || 0); }
  function markSeen(id) {
    var cur = ord.list.filter(function (x) { return x.id === id; })[0];
    chatSeen[id] = Math.max(chatSeen[id] || 0, cur ? ms(cur.cmAt) : 0);
    try { localStorage.setItem('hb-note-chatseen', JSON.stringify(chatSeen)); } catch (e) {}
  }
  var curAud = null, curBtn = null;
  function stopAud() { if (curAud) { try { curAud.pause(); } catch (e) {} curAud = null; } if (curBtn) { curBtn.textContent = '▶'; curBtn = null; } }
  function togglePlay(url, btn) {
    if (curBtn === btn) { stopAud(); return; }
    stopAud(); var au = new Audio(url); curAud = au; curBtn = btn; btn.textContent = '⏸';
    au.onended = function () { if (curAud === au) stopAud(); }; au.play().catch(function () { stopAud(); });
  }
  function holdPress(node, fn) { // চেপে ধরলে (প্রায় ০.৬৫ সেকেন্ড) fn চলে
    var t = null, x0 = 0, y0 = 0, fired = false;
    function c() { if (t) { clearTimeout(t); t = null; } }
    node.style.userSelect = 'none'; node.style.webkitUserSelect = 'none'; node.style.webkitTouchCallout = 'none';
    node.addEventListener('pointerdown', function (e) { fired = false; x0 = e.clientX || 0; y0 = e.clientY || 0; c(); t = setTimeout(function () { t = null; fired = true; try { if (navigator.vibrate) navigator.vibrate(40); } catch (x) {} fn(); }, 650); });
    node.addEventListener('pointermove', function (e) { if (t && (Math.abs((e.clientX || 0) - x0) > 10 || Math.abs((e.clientY || 0) - y0) > 10)) c(); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { node.addEventListener(ev, c); });
    node.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    node.addEventListener('click', function (e) { if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
  }
  function mmss(n) { n = Math.max(0, Math.round(n || 0)); return Math.floor(n / 60) + ':' + ('0' + (n % 60)).slice(-2); }

  function openChat(o) {
    var ov = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100001;display:flex;align-items:center;justify-content:center;padding:16px;');
    var box = el('div', 'background:#fffaf0;color:#3b2a0b;max-width:420px;width:100%;border-radius:16px;padding:16px;max-height:92vh;display:flex;flex-direction:column;gap:8px;text-align:left;');
    box.appendChild(el('h3', 'margin:0;', '💬 ' + (o.customerName || 'কাস্টমার')));
    box.appendChild(el('div', 'font-size:13px;color:#6b5a3a;max-height:40px;overflow:hidden;', o.text || ''));
    var msgs = el('div', 'flex:1;min-height:160px;max-height:45vh;overflow:auto;display:flex;flex-direction:column;gap:6px;padding:4px 0;');
    var hint = el('div', 'font-size:12px;color:#8b7f6c;', 'নিজের মেসেজ চেপে ধরলে ডিলিট করা যাবে।');
    var err = el('div', 'font-size:12px;color:#8a2c2c;min-height:14px;');
    var chips = el('div', 'display:flex;gap:6px;flex-wrap:wrap;');
    var rec = el('div', 'display:none;align-items:center;gap:8px;padding:8px 10px;border:1px solid #e3cf9f;border-radius:10px;background:#fff;');
    var recT = el('span', 'flex:1;color:#c62828;font-weight:700;', '● 0:00');
    var recX = el('button', SOFT_CHAT + 'flex:none;padding:6px 12px;', '✕'); recX.type = 'button';
    var recOk = el('button', 'padding:8px 12px;border:0;border-radius:10px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer;', 'ভয়েস পাঠান'); recOk.type = 'button';
    rec.appendChild(recT); rec.appendChild(recX); rec.appendChild(recOk);
    var row = el('div', 'display:flex;gap:8px;');
    var inp = el('input', 'flex:1;min-width:0;box-sizing:border-box;padding:10px;border:1px solid #e3cf9f;border-radius:10px;font-size:16px;');
    inp.type = 'text'; inp.maxLength = 500; inp.placeholder = 'মেসেজ লিখুন';
    var mic = el('button', SOFT_CHAT + 'flex:none;font-size:18px;padding:8px 14px;', '🎤'); mic.type = 'button'; mic.setAttribute('aria-label', 'ভয়েস রেকর্ড');
    row.appendChild(inp); row.appendChild(mic);
    var acts = el('div', 'display:flex;gap:8px;');
    var close = el('button', SOFT_CHAT, 'বন্ধ করুন'); close.type = 'button';
    var send = el('button', 'flex:2;padding:10px;border:0;border-radius:10px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer;', 'পাঠান'); send.type = 'button';
    acts.appendChild(close); acts.appendChild(send);
    ['✅ জি আছে', '❌ নেই', '⏳ একটু অপেক্ষা করুন', '🙏 শেষ দাম'].forEach(function (t) {
      var c = el('button', 'padding:6px 10px;border:1px solid #e3cf9f;border-radius:16px;background:#fff7e6;font-size:13px;cursor:pointer;', t); c.type = 'button';
      c.addEventListener('click', function () { inp.value = t.indexOf('🙏') === 0 ? 'দুঃখিত, এটাই শেষ দাম। 🙏' : t.replace(/^\S+\s/, ''); inp.focus(); }); chips.appendChild(c);
    });
    [msgs, hint, err, chips, rec, row, acts].forEach(function (n) { box.appendChild(n); });
    ov.appendChild(box); document.body.appendChild(ov);

    var unsub = null, mr = null, chunks = [], recStart = 0, recTimer = null, recCancelled = false;
    function cancelRec() { recCancelled = true; if (mr && mr.state !== 'inactive') { try { mr.stop(); } catch (e) {} } clearInterval(recTimer); rec.style.display = 'none'; }
    function shut() {
      popBack(shut); cancelRec(); stopAud();
      if (unsub) { try { unsub(); } catch (e) {} unsub = null; }
      if (ov.parentNode) ov.parentNode.removeChild(ov); markSeen(o.id); if (ord.render) ord.render(); updateBadge();
    }
    pushBack(shut);
    close.addEventListener('click', shut);
    ov.addEventListener('click', function (e) { if (e.target === ov) shut(); });

    var coll = db.collection('noteOrders').doc(o.id).collection('msgs');
    unsub = coll.orderBy('at').onSnapshot(function (qs) {
      stopAud(); msgs.textContent = '';
      var n = 0;
      qs.forEach(function (d) {
        var m = d.data(), mine = m.from === 's', b; n++;
        var css = 'max-width:80%;padding:8px 12px;border-radius:14px;overflow-wrap:anywhere;align-self:' + (mine ? 'flex-end' : 'flex-start') + ';background:' + (mine ? '#d9f2df' : '#fff') + ';border:1px solid #eadfc4;';
        if (m.del) b = el('div', css + 'opacity:.6;font-style:italic;font-size:14px;', '🚫 মেসেজ মোছা হয়েছে');
        else if (m.audio) {
          b = el('div', css); var vr = el('div', 'display:flex;align-items:center;gap:8px;');
          var pb = el('button', 'flex:none;border:0;border-radius:50%;width:36px;height:36px;background:rgba(0,0,0,.12);cursor:pointer;', '▶'); pb.type = 'button';
          pb.addEventListener('click', function () { togglePlay(m.audio, pb); });
          vr.appendChild(pb); vr.appendChild(el('span', '', 'ভয়েস · ' + mmss(m.audioSec))); b.appendChild(vr);
        } else b = el('div', css, m.text || '');
        var t = ms(m.at); if (t) b.appendChild(el('div', 'font-size:11px;color:#8b7f6c;margin-top:2px;', new Date(t).toLocaleTimeString('bn-BD', { hour: 'numeric', minute: '2-digit' })));
        if (mine && !m.del) holdPress(b, function () {
          b.textContent = ''; b.style.background = '#fdecec';
          b.appendChild(el('div', 'font-weight:700;color:#8a2c2c;margin-bottom:6px;', 'এই মেসেজ ডিলিট করবেন?'));
          var r = el('div', 'display:flex;gap:8px;');
          var y = el('button', 'flex:1;padding:8px;border:0;border-radius:10px;background:#c62828;color:#fff;font-weight:700;cursor:pointer;', 'ডিলিট'); y.type = 'button';
          var no = el('button', SOFT_CHAT + 'padding:8px;', 'থাক'); no.type = 'button';
          y.addEventListener('click', function () { y.disabled = true; d.ref.update({ del: true, text: '', audio: '' }).catch(function () { err.textContent = 'ডিলিট হয়নি।'; }); });
          no.addEventListener('click', function () { b.style.background = '#d9f2df'; b.textContent = m.text || (m.audio ? '🎤 ভয়েস' : ''); });
          r.appendChild(y); r.appendChild(no); b.appendChild(r);
        });
        msgs.appendChild(b);
      });
      if (!n) msgs.appendChild(el('div', 'color:#8b7f6c;font-size:13px;text-align:center;margin:auto;', 'এখনো কোনো মেসেজ নেই।'));
      msgs.scrollTop = msgs.scrollHeight; markSeen(o.id);
    }, function () { err.textContent = 'চ্যাট খোলেনি। Firestore rules নতুনটা deploy করুন।'; });

    function post(data, done) {
      data.from = 's'; data.at = new Date();
      coll.add(data).then(function () {
        if (done) done();
        return db.collection('noteOrders').doc(o.id).update({ smAt: new Date(), updatedAt: stamp() });
      }).catch(function () { err.textContent = 'পাঠানো হয়নি। আবার চেষ্টা করুন।'; if (done) done(1); });
    }
    function doSend() {
      var t = inp.value.trim(); if (!t) return;
      send.disabled = true; err.textContent = '';
      post({ text: t.slice(0, 500) }, function (bad) { send.disabled = false; if (!bad) { inp.value = ''; inp.focus(); } });
    }
    send.addEventListener('click', doSend);
    inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSend(); });

    mic.addEventListener('click', function () {
      err.textContent = '';
      if (mr && mr.state === 'recording') return;
      if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder)) { err.textContent = 'এই ব্রাউজারে ভয়েস রেকর্ড চলে না।'; return; }
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (st) {
        var mt = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].filter(function (t) { return MediaRecorder.isTypeSupported(t); })[0];
        var op = { audioBitsPerSecond: 16000 }; if (mt) op.mimeType = mt;
        mr = new MediaRecorder(st, op); chunks = []; recCancelled = false;
        mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
        mr.onstop = function () {
          st.getTracks().forEach(function (t) { t.stop(); }); clearInterval(recTimer); rec.style.display = 'none';
          if (recCancelled || !chunks.length) return;
          var sec = Math.round((Date.now() - recStart) / 1000), blob = new Blob(chunks, { type: (mr && mr.mimeType) || mt || 'audio/webm' }), fr = new FileReader();
          fr.onload = function () {
            var url = String(fr.result);
            if (url.length > 390000) { err.textContent = 'ভয়েস অনেক লম্বা — ৯০ সেকেন্ডের মধ্যে রাখুন।'; return; }
            post({ text: '', audio: url, audioSec: sec });
          };
          fr.readAsDataURL(blob);
        };
        mr.start(); recStart = Date.now(); rec.style.display = 'flex'; recT.textContent = '● 0:00';
        recTimer = setInterval(function () { var n = (Date.now() - recStart) / 1000; recT.textContent = '● ' + mmss(n); if (n >= 90 && mr.state === 'recording') mr.stop(); }, 500);
      }).catch(function () { err.textContent = 'মাইক্রোফোনের অনুমতি দিন।'; });
    });
    recX.addEventListener('click', cancelRec);
    recOk.addEventListener('click', function () { if (mr && mr.state !== 'inactive') mr.stop(); });
  }
  var SOFT_CHAT = 'flex:1;padding:10px;border:1px solid #e3cf9f;border-radius:10px;background:#fff7e6;color:#5b3f12;font-weight:600;cursor:pointer;';

  /* কাস্টমার দোকানে এলে দোকানদার নিজে তার নামে ফর্দ লিখে দেয় — কাস্টমারের অ্যাপে অর্ডার হয়ে দেখায় */
  function writeForCustomer() {
    var s = session(); if (!s || !s.shopId || typeof db === 'undefined') return;
    var ov = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100002;display:flex;align-items:center;justify-content:center;padding:16px;');
    var box = el('div', 'background:#fffaf0;color:#3b2a0b;max-width:420px;width:100%;border-radius:16px;padding:16px;max-height:92vh;overflow:auto;text-align:left;display:flex;flex-direction:column;gap:8px;');
    box.appendChild(el('h3', 'margin:0;', '✍️ কাস্টমারের ফর্দ লিখুন'));
    box.appendChild(el('div', 'font-size:12px;color:#6b5a3a;', 'শুধু অ্যাপের সাথে যুক্ত কাস্টমার দেখাবে। প্রতি লাইনে একটা মাল লিখুন।'));
    var sel = el('select', 'width:100%;box-sizing:border-box;padding:10px;border:1px solid #e3cf9f;border-radius:10px;font-size:16px;background:#fff;color:#3b2a0b;');
    sel.appendChild(new Option('কাস্টমার লোড হচ্ছে…', ''));
    var ta = el('textarea', 'width:100%;box-sizing:border-box;min-height:140px;padding:10px;border:1px solid #e3cf9f;border-radius:10px;font-size:16px;font-family:inherit;line-height:1.7;color:#3b2a0b;background:#fff;');
    ta.placeholder = 'আটা ৫ কেজি\nময়দা ২ কেজি\nচিনি ১ কেজি';
    var err = el('div', 'font-size:12px;color:#8a2c2c;min-height:14px;');
    var row = el('div', 'display:flex;gap:8px;');
    var no = el('button', SOFT_CHAT, 'বাতিল'); no.type = 'button';
    var ok = el('button', 'flex:2;padding:10px;border:0;border-radius:10px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer;', 'অর্ডার যোগ করুন'); ok.type = 'button';
    row.appendChild(no); row.appendChild(ok);
    [sel, ta, err, row].forEach(function (n) { box.appendChild(n); });
    ov.appendChild(box); document.body.appendChild(ov);
    function shut() { popBack(shut); if (ov.parentNode) ov.parentNode.removeChild(ov); }
    pushBack(shut); no.addEventListener('click', shut);
    var recs = {};
    db.collection('noteLinks').where('shopId', '==', s.shopId).get().then(function (qs) {
      var rows = []; qs.forEach(function (d) { var v = d.data(); if (v.active === true) { recs[d.id] = v; rows.push({ id: d.id, v: v }); } });
      rows.sort(function (a, b) { return String(a.v.customerName || '').localeCompare(String(b.v.customerName || '')); });
      sel.textContent = '';
      sel.appendChild(new Option(rows.length ? '— কাস্টমার বেছে নিন —' : 'কোনো যুক্ত কাস্টমার নেই', ''));
      rows.forEach(function (r) { sel.appendChild(new Option((r.v.customerName || 'কাস্টমার') + (r.v.phone ? ' · ' + r.v.phone : ''), r.id)); });
    }).catch(function () { sel.textContent = ''; sel.appendChild(new Option('লোড হয়নি', '')); });
    ok.addEventListener('click', function () {
      var code = sel.value, r = recs[code];
      var lines = ta.value.split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
      if (!r) { err.textContent = 'কাস্টমার বেছে নিন।'; return; }
      if (!lines.length) { err.textContent = 'অন্তত একটা মাল লিখুন।'; return; }
      var items = lines.slice(0, 40).map(function (n) { return { n: n.slice(0, 100) }; });
      var json = JSON.stringify(items);
      if (json.length > 7900) { err.textContent = 'ফর্দ অনেক লম্বা — কিছু মাল কমান।'; return; }
      ok.disabled = true; err.textContent = '';
      db.collection('noteOrders').add({
        code: code, shopId: s.shopId, customerName: r.customerName || '', phone: r.phone || '',
        text: lines.join(', ').slice(0, 200), qty: 1, status: 'new', createdAt: new Date(), itemsJson: json
      }).then(function () { shut(); try { if (typeof toast === 'function') toast('✅ ' + (r.customerName || 'কাস্টমার') + '-এর ফর্দ যোগ হয়েছে'); } catch (e) {} })
        .catch(function () { ok.disabled = false; err.textContent = 'যোগ হয়নি। আবার চেষ্টা করুন।'; });
    });
  }

  /* 💬 ইনবক্স — কে কে মেসেজ করেছে, নতুনগুলো ওপরে */
  function openInbox() {
    var ov = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100001;display:flex;align-items:center;justify-content:center;padding:16px;');
    var box = el('div', 'background:#fffaf0;color:#3b2a0b;max-width:420px;width:100%;border-radius:16px;padding:16px;max-height:92vh;overflow:auto;text-align:left;');
    box.appendChild(el('h3', 'margin:0 0 8px;', '💬 মেসেজ'));
    var list = el('div', '');
    var close = el('button', BTN, 'বন্ধ করুন'); close.type = 'button';
    box.appendChild(list); box.appendChild(el('div', 'height:10px;')); box.appendChild(close);
    ov.appendChild(box); document.body.appendChild(ov);
    var timer = null;
    function shut() { popBack(shut); if (timer) clearInterval(timer); if (ov.parentNode) ov.parentNode.removeChild(ov); }
    pushBack(shut); close.addEventListener('click', shut);
    ov.addEventListener('click', function (e) { if (e.target === ov) shut(); });
    function draw() {
      var rows = ord.list.filter(function (o) { return ms(o.cmAt) || ms(o.smAt); });
      rows.sort(function (a, b) {
        var ua = chatUnread(a) ? 1 : 0, ub = chatUnread(b) ? 1 : 0;
        return (ub - ua) || (Math.max(ms(b.cmAt), ms(b.smAt)) - Math.max(ms(a.cmAt), ms(a.smAt)));
      });
      list.textContent = '';
      if (!rows.length) { list.appendChild(el('p', 'font-size:13px;color:#8b7f6c;margin:8px 0;', 'এখনো কোনো মেসেজ নেই।')); return; }
      rows.forEach(function (o) {
        var un = chatUnread(o), its = itemsOf(o);
        var r = el('button', 'display:block;width:100%;text-align:left;border:1px solid ' + (un ? '#e5484d' : '#e3cf9f') + ';border-radius:12px;padding:10px 12px;margin:0 0 8px;background:' + (un ? '#fff1f0' : '#fffdf5') + ';color:#3b2a0b;cursor:pointer;'); r.type = 'button';
        var h = el('div', 'display:flex;gap:8px;align-items:center;');
        h.appendChild(el('b', 'flex:1;min-width:0;white-space:normal;word-break:break-word;line-height:1.3;', (un ? '🔴 ' : '') + '👤 ' + (o.customerName || 'কাস্টমার') + (o.phone ? ' · ' + o.phone : '')));
        var t = Math.max(ms(o.cmAt), ms(o.smAt));
        h.appendChild(el('span', 'font-size:12px;color:#8b7f6c;', t ? new Date(t).toLocaleString('bn-BD', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''));
        r.appendChild(h);
        r.appendChild(el('div', 'font-size:13px;color:#6b5a3a;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', its ? its.map(function (x) { return x.n; }).join(', ') : (o.text || '')));
        if (un) r.appendChild(el('div', 'font-size:12px;font-weight:700;color:#c62828;margin-top:2px;', 'নতুন মেসেজ'));
        r.addEventListener('click', function () { openChat(o); });
        list.appendChild(r);
      });
    }
    draw(); timer = setInterval(draw, 1500);
  }
  function inboxUnread() { return ord.list.filter(chatUnread).length; }

  function openOrders() {
    if (ord.render) return; // আগে থেকেই খোলা
    var ov = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;');
    var box = el('div', 'background:#fffaf0;color:#3b2a0b;max-width:420px;width:100%;border-radius:16px;padding:16px;max-height:92vh;overflow:auto;text-align:left;');
    var hd = el('div', 'display:flex;align-items:center;gap:8px;margin:0 0 4px;');
    var inb = el('button', 'position:relative;flex:none;border:1px solid #e3cf9f;background:#fff7e6;border-radius:12px;width:44px;height:40px;font-size:20px;cursor:pointer;padding:0;', '💬'); inb.type = 'button'; inb.setAttribute('aria-label', 'মেসেজ');
    var inbDot = el('span', 'position:absolute;top:-6px;right:-6px;min-width:18px;height:18px;padding:0 4px;box-sizing:border-box;border-radius:9px;background:#e5484d;color:#fff;font-size:11px;font-weight:700;line-height:18px;text-align:center;display:none;');
    inb.appendChild(inbDot); inb.addEventListener('click', openInbox);
    hd.appendChild(inb);
    function inbSync() { var n = inboxUnread(); inbDot.textContent = n > 99 ? '99+' : String(n); inbDot.style.display = n ? 'block' : 'none'; }
    var addBtn = el('button', 'width:100%;padding:12px;border:0;border-radius:12px;background:#16a34a;color:#fff;font-weight:700;font-size:15px;cursor:pointer;margin:0 0 10px;', '✍️ কাস্টমারের হয়ে ফর্দ লিখুন'); addBtn.type = 'button';
    addBtn.addEventListener('click', function () { writeForCustomer(); });
    addBtn.style.margin = '0'; addBtn.style.flex = '1'; hd.style.margin = '0 0 10px';
    hd.insertBefore(addBtn, inb); box.appendChild(hd);
    var list = el('div', '');
    var close = el('button', BTN, 'বন্ধ করুন'); close.type = 'button';
    box.appendChild(list); box.appendChild(el('div', 'height:10px;')); box.appendChild(close);
    box.appendChild(el('div', 'text-align:center;font-size:11px;color:#b3a688;margin-top:6px;', 'সংস্করণ ২৪'));
    ov.appendChild(box); document.body.appendChild(ov);
    function shut() { popBack(shut); ord.render = null; if (ov.parentNode) ov.parentNode.removeChild(ov); }
    pushBack(shut);
    close.addEventListener('click', shut);
    ov.addEventListener('click', function (e) { if (e.target === ov) shut(); });

    var GREEN2 = 'flex:2;padding:10px;border:0;border-radius:10px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer;';
    var SOFT2 = 'flex:1;padding:10px;border:1px solid #e3cf9f;border-radius:10px;background:#fff7e6;color:#5b3f12;font-weight:600;cursor:pointer;';
    function renderListCard(card, o, its, st) {
      var accepted = st === 'accepted', sold = Array.isArray(o.sold) ? o.sold : [];
      var msg = el('div', 'font-size:12px;color:#8a2c2c;min-height:14px;margin-top:4px;');
      var totEl = el('div', 'font-weight:700;margin:8px 0;text-align:right;');
      function total() { var t = 0; its.forEach(function (i) { if (!i.na) t += lineAmt(i); }); return r2(t); }
      function recalc() { totEl.textContent = 'মোট: ' + fmtMoney(total()); }
      if (st !== 'new') card.appendChild(el('div', 'font-size:13px;font-weight:600;margin:0 0 4px;color:' + (accepted ? '#1d6b3a' : st === 'quoted' ? '#0b6b8a' : '#9a6b00') + ';',
        accepted ? '✅ কাস্টমার রাজি — একটা একটা মাল কুইক সেল করুন' : st === 'quoted' ? '💰 দাম পাঠানো হয়েছে — কাস্টমারের উত্তরের অপেক্ষা' : st === 'priced' ? '📝 নোটে রাখা — মাল রেডি হলে সেল করুন (কাস্টমারকে দাম পাঠানো হয়নি)' : '🟡 নতুন ফর্দ — প্রতি লাইনে দাম বসান, না থাকলে "নাই" টিক দিন'));
      its.forEach(function (i, idx) {
        var r = el('div', 'border-top:1px solid #eadfc4;padding:8px 0;');
        var top = el('div', 'display:flex;justify-content:space-between;gap:8px;font-weight:600;');
        top.appendChild(el('span', 'overflow-wrap:anywhere;', i.n + (i.u ? ' · ' + i.q + ' ' + (UNL[i.u] || i.u) : '')));
        r.appendChild(top);
        if (accepted) {
          top.appendChild(el('span', 'font-size:13px;color:' + (i.na ? '#8b7f6c' : sold.indexOf(idx) >= 0 ? '#1d6b3a' : '#3b2a0b') + ';', i.na ? 'নাই' : sold.indexOf(idx) >= 0 ? '✅ বিক্রি হয়েছে' : fmtMoney(lineAmt(i))));
          card.appendChild(r); return;
        }
        var ctl = el('div', 'display:flex;gap:8px;align-items:center;margin-top:6px;');
        var rate = el('input', 'width:120px;box-sizing:border-box;padding:8px;border:1px solid #e3cf9f;border-radius:10px;font-size:16px;');
        rate.type = 'number'; rate.inputMode = 'decimal'; rate.min = '0'; rate.placeholder = 'টাকা'; rate.value = i.r ? String(i.r) : '';
        var lab = el('label', 'display:flex;align-items:center;gap:4px;font-size:13px;');
        var na = document.createElement('input'); na.type = 'checkbox'; na.checked = !!i.na;
        lab.appendChild(na); lab.appendChild(document.createTextNode('নাই'));
        var amt = el('span', 'margin-left:auto;font-size:14px;font-weight:700;color:#1d6b3a;');
        function upd() { i.r = Number(rate.value) || 0; i.na = na.checked; rate.disabled = na.checked; amt.textContent = i.na ? '' : (i.r ? fmtMoney(lineAmt(i)) : ''); recalc(); }
        rate.addEventListener('input', upd); na.addEventListener('change', upd);
        ctl.appendChild(rate); ctl.appendChild(lab); ctl.appendChild(amt); r.appendChild(ctl); upd();
        card.appendChild(r);
      });
      var nt = el('input', 'width:100%;box-sizing:border-box;padding:9px;border:1px solid #e3cf9f;border-radius:10px;margin-top:8px;font-size:15px;');
      nt.type = 'text'; nt.maxLength = 200; nt.placeholder = 'গ্রাহককে নোট (ঐচ্ছিক)'; nt.value = o.shopNote || '';
      if (!accepted) { card.appendChild(nt); card.appendChild(totEl); } recalc();
      var row = el('div', 'display:flex;gap:6px;flex-wrap:wrap;');
      function btn(label, css, fn) { var b = el('button', css, label); b.type = 'button'; b.addEventListener('click', function () { fn(b); }); row.appendChild(b); return b; }
      function pack() { var p = { itemsJson: JSON.stringify(its), price: total() }; var n = nt.value.trim(); if (n) p.shopNote = n.slice(0, 200); return p; }
      if (accepted) {
        var need = []; its.forEach(function (i, k) { if (!i.na) need.push(k); });
        var next = -1; need.forEach(function (k) { if (next < 0 && sold.indexOf(k) < 0) next = k; });
        var combined = need.length > 1 && !sold.length;
        if (combined) btn('⚡ কুইক সেল — সব মাল তালিকায় (' + need.length + 'টি · ' + fmtMoney(total()) + ')', GREEN2, function (b) {
          var names = need.map(function (k) { return its[k].n; });
          b.disabled = true;
          ord.sale = { id: o.id, name: o.customerName || '', phone: digits(o.phone), multi: names, since: Date.now() };
          saveSale(ord.sale); shut();
          goMulti(o, need.map(function (k) { return { text: its[k].n, price: Number(its[k].r) }; }));
        });
        if (next >= 0) btn((combined ? 'একটা একটা করে: ' : '⚡ কুইক সেল: ') + its[next].n + ' (' + (sold.length + 1) + '/' + need.length + ')', combined ? SOFT2 : GREEN2, function (b) {
          var i = its[next], q = Number(i.q) || 1; if (i.u === 'g') q = q / 1000;
          if (!(Number(i.r) > 0)) { msg.textContent = 'রেট পাওয়া যায়নি।'; return; }
          b.disabled = true;
          ord.sale = { id: o.id, name: o.customerName || '', phone: digits(o.phone), item: i.n, since: Date.now(), list: true, idx: next, done: sold.slice(), need: need };
          saveSale(ord.sale); shut(); goQuick({ text: i.n, qty: q, customerName: o.customerName, phone: o.phone }, Number(i.r));
        });
        var sure = false;
        btn('✅ সফল', SOFT2, function (b) {
          if (!sure) { sure = true; b.textContent = 'নিশ্চিত?'; setTimeout(function () { sure = false; b.textContent = '✅ সফল'; }, 3000); return; }
          setOrder(o.id, { status: 'done' }).catch(function () { msg.textContent = 'সেভ হয়নি।'; });
        });
      } else {
        if (st === 'quoted') btn('⏰ কাস্টমারকে মনে করান', GREEN2, function (b) { remindCustomer(o, b); });
        btn(st === 'quoted' ? '📤 আবার পাঠান' : '📤 দাম পাঠান', GREEN2, function (b) {
          var live = its.filter(function (i) { return !i.na; });
          if (!live.length) { msg.textContent = 'সব মাল "নাই" হলে দাম পাঠানো যায় না — বাতিল করুন।'; return; }
          if (live.some(function (i) { return !(Number(i.r) > 0); })) { msg.textContent = 'প্রতিটা মালের রেট লিখুন, বা "নাই" টিক দিন।'; return; }
          b.disabled = true;
          var p = pack(); p.priceText = fmtMoney(p.price); p.status = 'quoted';
          setOrder(o.id, p).catch(function () { msg.textContent = 'পাঠানো হয়নি। আবার চেষ্টা করুন।'; b.disabled = false; });
        });
        btn('⚡ সরাসরি সেল (দাম না পাঠিয়ে)', SOFT2, function (b) {
          var live = its.filter(function (i) { return !i.na; });
          if (!live.length) { msg.textContent = 'সব মাল "নাই" হলে সেল করা যায় না — বাতিল করুন।'; return; }
          if (live.some(function (i) { return !(Number(i.r) > 0); })) { msg.textContent = 'প্রতিটা মালের রেট লিখুন, বা "নাই" টিক দিন।'; return; }
          b.disabled = true;
          var p = pack(); p.priceText = fmtMoney(p.price); p.status = 'accepted'; p.direct = true;
          setOrder(o.id, p).catch(function () { msg.textContent = 'হয়নি। আবার চেষ্টা করুন।'; b.disabled = false; });
        });
        if (st !== 'quoted') btn('📝 নোটে রাখুন', SOFT2, function () {
          var p = pack(); p.status = 'priced'; p.saved = true; /* মাল রেডি হলে নিচের "নোট" থেকে খুলে সেল */
          setOrder(o.id, p).then(function () { msg.style.color = '#1d6b3a'; msg.textContent = '✓ নোটে রাখা হয়েছে — নিচের "নোট" ড্রপডাউনে পাবেন'; }).catch(function () { msg.textContent = 'সেভ হয়নি।'; });
        });
      }
      var armed = false;
      btn('❌ বাতিল', 'flex:1;padding:10px;border:1px solid #e3cf9f;border-radius:10px;background:#fff;color:#8a2c2c;font-weight:600;cursor:pointer;', function (cn) {
        if (!armed) { armed = true; cn.textContent = 'নিশ্চিত?'; setTimeout(function () { armed = false; cn.textContent = '❌ বাতিল'; }, 3000); return; }
        setOrder(o.id, { status: 'cancelled' }).catch(function () { msg.textContent = 'বাতিল হয়নি।'; });
      });
      card.appendChild(row);
      /* শেয়ার: প্রিন্ট · WhatsApp · কাস্টমারের অ্যাপে (সেভ করার জন্য, দাম জানানো নয়) */
      var row2 = el('div', 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;');
      function btn2(label, fn) { var b = el('button', SOFT2 + 'padding:8px;font-size:13px;', label); b.type = 'button'; b.addEventListener('click', function () { fn(b); }); row2.appendChild(b); return b; }
      function shareLines() { var n = 0; return its.filter(function (i) { return !i.na; }).map(function (i) { n++; var a = lineAmt(i); return n + '. ' + i.n + (a > 0 ? ' — ' + fmtMoney(a) : ''); }); }
      function shareText() {
        var t = total(), L = ['*' + (shopName() || 'দোকান') + '*', '📝 ' + (o.customerName || 'কাস্টমার') + ' — ফর্দ', ''].concat(shareLines());
        if (t > 0) { L.push(''); L.push('মোট: ' + fmtMoney(t)); }
        return L.join('\n');
      }
      btn2('🖨 প্রিন্ট', function () {
        var h = '<html><head><meta charset="utf-8"><title>ফর্দ</title><style>body{font-family:sans-serif;padding:18px;color:#111}h2{margin:0 0 4px}small{color:#555}table{width:100%;border-collapse:collapse;margin-top:12px}td{padding:7px 4px;border-bottom:1px solid #ccc;font-size:16px}td:last-child{text-align:right;white-space:nowrap}tfoot td{font-weight:700;border:0}</style></head><body>';
        h += '<h2>' + esc(shopName() || 'দোকান') + '</h2><small>' + esc(o.customerName || '') + (o.phone ? ' · ' + esc(o.phone) : '') + ' · ' + new Date().toLocaleDateString('bn-BD') + '</small><table>';
        var n = 0; its.forEach(function (i) { if (i.na) return; n++; var a = lineAmt(i); h += '<tr><td>' + n + '. ' + esc(i.n) + '</td><td>' + (a > 0 ? esc(fmtMoney(a)) : '') + '</td></tr>'; });
        var t = total(); if (t > 0) h += '<tfoot><tr><td>মোট</td><td>' + esc(fmtMoney(t)) + '</td></tr></tfoot>';
        h += '</table></body></html>';
        var fr = document.createElement('iframe'); fr.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0;';
        document.body.appendChild(fr);
        try { fr.contentDocument.open(); fr.contentDocument.write(h); fr.contentDocument.close(); setTimeout(function () { try { fr.contentWindow.focus(); fr.contentWindow.print(); } catch (e) { msg.textContent = 'প্রিন্ট খোলেনি।'; } setTimeout(function () { if (fr.parentNode) fr.parentNode.removeChild(fr); }, 60000); }, 300); }
        catch (e) { msg.textContent = 'প্রিন্ট খোলেনি।'; }
      });
      btn2('💬 WhatsApp', function () {
        var ph = digits(o.phone), url = 'https://wa.me/' + ph + '?text=' + encodeURIComponent(shareText());
        try { window.open(url, '_blank'); } catch (e) { location.href = url; }
      });
      var shBtn = btn2(o.shared ? '📲 অ্যাপে পাঠানো ✓' : '📲 কাস্টমারের অ্যাপে', function (b) {
        b.disabled = true;
        setOrder(o.id, { shared: true }).then(function () { msg.style.color = '#1d6b3a'; msg.textContent = '✓ কাস্টমারের অ্যাপে গেছে — সে "Save as list" দিয়ে সেভ করে নিতে পারবে (দাম যাবে না)'; b.textContent = '📲 অ্যাপে পাঠানো ✓'; })
          .catch(function () { b.disabled = false; msg.textContent = 'পাঠানো হয়নি।'; });
      });
      card.appendChild(row2); card.appendChild(msg);
    }
    function render() {
      inbSync();
      var ae = document.activeElement;
      if (ae && ae.tagName === 'INPUT' && list.contains(ae)) return; // দাম টাইপ করার সময় আঁকা নতুন করে নয়
      list.textContent = '';
      if (!ord.list.length) { list.appendChild(el('p', 'font-size:13px;color:#8b7f6c;margin:8px 0;', 'এখনো কোনো অর্ডার আসেনি।')); return; }
      var olds = [], notes = []; /* সফল/বাতিল আর নোটে রাখা অর্ডার নিচে ড্রপডাউনে */
      ord.list.slice(0, 60).forEach(function (o) {
        if (isChatOnly(o)) return;
        var st = o.status, fin = st === 'done' || st === 'cancelled';
        if (st === 'priced' && o.saved && itemsOf(o)) { /* নোট — কাস্টমারের নামে ছোট সারি, চাপলে খোলে */
          var ni = itemsOf(o), open = ord.noteX === o.id, nw = ms(o.createdAt);
          var nr = el('button', 'display:block;width:100%;text-align:left;border:1px solid #e3cf9f;border-radius:12px;padding:10px 12px;margin:0 0 8px;background:' + (open ? '#fff3cf' : '#fffdf5') + ';color:#3b2a0b;cursor:pointer;'); nr.type = 'button';
          var h1 = el('div', 'display:flex;gap:8px;align-items:center;');
          h1.appendChild(el('b', 'flex:1;min-width:0;white-space:normal;word-break:break-word;line-height:1.3;font-size:15px;', '📝 ' + (o.customerName || 'কাস্টমার')));
          h1.appendChild(el('span', 'font-size:12px;color:#8b7f6c;', nw ? new Date(nw).toLocaleString('bn-BD', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''));
          h1.appendChild(el('span', 'font-size:12px;', open ? '▴' : '▾'));
          nr.appendChild(h1);
          nr.appendChild(el('div', 'font-size:13px;color:#6b5a3a;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', ni.map(function (x) { return x.n; }).join(', ')));
          nr.appendChild(el('div', 'font-size:13px;font-weight:700;color:#1d6b3a;margin-top:2px;', ni.length + 'টি মাল · ' + fmtMoney(Number(o.price) || 0)));
          nr.addEventListener('click', function () { ord.noteX = open ? null : o.id; render(); });
          notes.push(nr);
          if (!open) return;
        }
        var card = el('div', 'border:1px solid #eadfc4;border-radius:12px;padding:10px;margin:0 0 10px;background:' + (fin ? '#f6f0e0' : '#fff') + ';');
        watchSeen(card, o);
        var head = el('div', 'display:flex;gap:8px;align-items:center;margin:0 0 4px;');
        head.appendChild(el('b', 'flex:1;min-width:0;white-space:normal;word-break:break-word;line-height:1.3;', '👤 ' + (o.customerName || 'কাস্টমার')));
        card.appendChild(head);
        card.appendChild(customerSays(o));
        function note(txt, color) { card.appendChild(el('div', 'font-size:13px;font-weight:600;color:' + color + ';margin:0 0 6px;', txt)); }
        var its = itemsOf(o);
        if (!its || st === 'done' || st === 'cancelled') card.appendChild(el('div', 'font-size:16px;font-weight:700;margin:0 0 6px;', (o.text || '') + (Number(o.qty) > 1 ? ' × ' + o.qty : '')));
        if (its && st !== 'done' && st !== 'cancelled') { renderListCard(card, o, its, st); if (st === 'priced' && o.saved) notes.push(card); else list.appendChild(card); return; }
        if (st === 'done') { note('✅ সফল — বিক্রি হয়েছে' + (o.price ? ' (দাম ' + o.price + ')' : ''), '#1d6b3a'); olds.push(card); return; }
        if (st === 'cancelled') { note(o.ack ? '🚫 কাস্টমার বাতিল করেছে' : '🚫 বাতিল', '#8a2c2c'); olds.push(card); return; }
        var msg = el('div', 'font-size:12px;color:#8a2c2c;min-height:14px;margin-top:4px;');
        var row = el('div', 'display:flex;gap:6px;');
        var GREEN = 'flex:2;padding:10px;border:0;border-radius:10px;background:#16a34a;color:#fff;font-weight:700;cursor:pointer;';
        var SOFT = 'flex:1;padding:10px;border:1px solid #e3cf9f;border-radius:10px;background:#fff7e6;color:#5b3f12;font-weight:600;cursor:pointer;';
        function btn(label, css, fn) { var b = el('button', css, label); b.type = 'button'; b.addEventListener('click', function () { fn(b); }); row.appendChild(b); return b; }
        function cancelBtn() {
          var armed = false;
          btn('❌ বাতিল', 'flex:1;padding:10px;border:1px solid #e3cf9f;border-radius:10px;background:#fff;color:#8a2c2c;font-weight:600;cursor:pointer;', function (cn) {
            if (!armed) { armed = true; cn.textContent = 'নিশ্চিত?'; cn.style.background = '#c62828'; cn.style.color = '#fff';
              setTimeout(function () { armed = false; cn.textContent = '❌ বাতিল'; cn.style.background = '#fff'; cn.style.color = '#8a2c2c'; }, 3000); return; }
            setOrder(o.id, { status: 'cancelled' }).catch(function () { msg.textContent = 'বাতিল হয়নি।'; });
          });
        }
        if (st === 'accepted') { // কাস্টমার রাজি — এখন সেল করা যায়
          note('✅ কাস্টমার রাজি — দাম ' + (o.price || '') + ' (প্রতি পিস)', '#1d6b3a');
          btn('⚡ কুইক সেল', GREEN, function (qs) {
            var n = Number(o.price);
            if (!(n > 0)) { msg.textContent = 'দাম পাওয়া যায়নি।'; return; }
            qs.disabled = true;
            ord.sale = { id: o.id, name: o.customerName || '', phone: digits(o.phone), item: String(o.text || ''), since: Date.now() };
            saveSale(ord.sale);
            shut(); goQuick(o, n);
          });
          var sure = false; // মালের নাম বদলে বিক্রি করলে হাতে "সফল" করার বাটন
          btn('✅ সফল', SOFT, function (b) {
            if (!sure) { sure = true; b.textContent = 'নিশ্চিত?'; setTimeout(function () { sure = false; b.textContent = '✅ সফল'; }, 3000); return; }
            setOrder(o.id, { status: 'done' }).then(function () {
              if (ord.sale && ord.sale.id === o.id) { ord.sale = null; saveSale(null); }
            }).catch(function () { msg.textContent = 'সেভ হয়নি।'; });
          });
          cancelBtn();
        } else {
          if (st !== 'new') note(st === 'quoted' ? '💰 দাম পাঠানো হয়েছে (' + (o.price || '') + ') — কাস্টমারের উত্তরের অপেক্ষা' : st === 'priced' ? '⏳ পেন্ডিং — দাম সেভ করা আছে (কাস্টমারকে পাঠানো হয়নি)' : '🟡 নতুন অর্ডার', st === 'quoted' ? '#0b6b8a' : '#9a6b00');
          var guess = o.price != null ? o.price : ((catalogMatch(o.text) || {}).sell || '');
          var pr = el('input', 'width:100%;box-sizing:border-box;padding:9px;border:1px solid #e3cf9f;border-radius:10px;margin:0 0 8px;font-size:16px;');
          pr.type = 'number'; pr.inputMode = 'decimal'; pr.min = '0'; pr.placeholder = 'আপনার দাম (প্রতি পিস)'; pr.value = guess === '' ? '' : String(guess);
          card.appendChild(pr);
          var price = function () { var n = Number(pr.value); return n > 0 ? n : 0; };
          if (st === 'quoted') btn('⏰ কাস্টমারকে মনে করান', GREEN, function (b) { remindCustomer(o, b); });
          btn(st === 'quoted' ? '📤 আবার পাঠান' : '📤 দাম পাঠান', GREEN, function (b) {
            var n = price();
            if (!n) { msg.textContent = 'আগে দাম লিখুন।'; return; }
            b.disabled = true;
            setOrder(o.id, { price: n, priceText: fmtMoney(n), status: 'quoted' }).catch(function () { msg.textContent = 'পাঠানো হয়নি। আবার চেষ্টা করুন।'; b.disabled = false; });
          });
          btn('⚡ সরাসরি সেল', SOFT, function (b) {
            var n = price();
            if (!n) { msg.textContent = 'আগে দাম লিখুন।'; return; }
            b.disabled = true;
            setOrder(o.id, { price: n, priceText: fmtMoney(n), status: 'accepted', direct: true }).catch(function () { msg.textContent = 'হয়নি। আবার চেষ্টা করুন।'; b.disabled = false; });
          });
          if (st !== 'quoted') btn('💾 সেভ', SOFT, function () {
            var n = price();
            if (!n) { msg.textContent = 'আগে দাম লিখুন।'; return; }
            setOrder(o.id, { price: n, status: 'priced' }).then(function () { msg.style.color = '#1d6b3a'; msg.textContent = '✓ সেভ হয়েছে (কাস্টমারকে পাঠানো হয়নি)'; })
              .catch(function () { msg.textContent = 'সেভ হয়নি।'; });
          });
          cancelBtn();
          card.appendChild(row);
          card.appendChild(el('div', 'font-size:12px;color:#8b7f6c;margin-top:6px;', 'কাস্টমার রাজি হলে কুইক সেল চালু হবে।'));
          card.appendChild(msg);
          list.appendChild(card);
          return;
        }
        card.appendChild(row); card.appendChild(msg);
        list.appendChild(card);
      });
      if (notes.length) {
        var tn = el('button', 'width:100%;padding:10px;border:1px solid #e3cf9f;border-radius:12px;background:#fff3cf;color:#3b2a0b;font-weight:700;font-size:14px;cursor:pointer;margin:0 0 10px;', '📝 নোট — মাল রেডি হলে সেল (' + notes.length + ') ' + (ord.noteOpen ? '▴' : '▾')); tn.type = 'button';
        tn.addEventListener('click', function () { ord.noteOpen = !ord.noteOpen; render(); });
        list.appendChild(tn);
        if (ord.noteOpen) notes.forEach(function (c) { list.appendChild(c); });
      }
      if (olds.length) {
        var tg = el('button', 'width:100%;padding:10px;border:1px solid #e3cf9f;border-radius:12px;background:#fff7e6;color:#3b2a0b;font-weight:700;font-size:14px;cursor:pointer;margin:0 0 10px;', '📁 সফল / বাতিল অর্ডার (' + olds.length + ') ' + (ord.oldOpen ? '▴' : '▾')); tg.type = 'button';
        tg.addEventListener('click', function () { ord.oldOpen = !ord.oldOpen; render(); });
        list.appendChild(tg);
        if (ord.oldOpen) olds.forEach(function (c) { list.appendChild(c); });
      }
    }
    ord.render = render;
    render();
  }

  /* ---------- কাস্টমারের বাকি → কোডের রেকর্ডে ---------- */
  var dueState = { timer: null, codes: null, codesAt: 0, busy: false, off: false };
  function fmtMoney(n) {
    try { return typeof fmt === 'function' ? String(fmt(n)) : String(n); } catch (e) { return String(n); }
  }
  function pickCustomer(list, ph, name) {
    var m = list.filter(function (x) { return digits(x.phone) === ph; });
    if (!m.length) return null;
    for (var i = 0; i < m.length; i++) if (sameName(m[i].name, name)) return m[i];
    return m[0];
  }
  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function byDateDesc(a, b) { return String(b.date || '').localeCompare(String(a.date || '')); }
  /* কাস্টমারের সব তথ্য একটা ছোট প্যাকেটে — POS-এর নিজের মিলানোর নিয়মেই (নাম্বার থাকলে নাম্বার, নইলে নাম) */
  function snapshot(c, codeId) {
    var all = (typeof retailEntries !== 'undefined' && Array.isArray(retailEntries)) ? retailEntries : [];
    var es = all.filter(function (e) { return c.phone ? e.phone === c.phone : e.name === c.name; });
    var rets = es.filter(function (e) { return e.status === 'ফেরত'; }).sort(byDateDesc);
    var pays = es.filter(function (e) { return e.item === 'Deposit Received' && Number(e.depositAmount) > 0; }).sort(byDateDesc);
    var retTotal = rets.reduce(function (s, e) { return s + (Number(e.returnValue) || 0); }, 0);
    var payTotal = pays.reduce(function (s, e) { return s + (Number(e.depositAmount) || 0); }, 0);
    var mine = ord.list.filter(function (o) { return o.code === codeId; });
    var cnt = function (a) { return mine.filter(function (o) { return a.indexOf(o.status) >= 0 && !isChatOnly(o); }).length; };
    var due = r2(getCustomerTotalDue(c.name, c.phone));
    // POS-এর getCustomerTotalDue-এর হুবহু নিয়ম: প্রতিটা এন্ট্রির (দাম − দেওয়া) যদি ০-এর বেশি হয়
    var dues = es.filter(function (e) { return Math.max((Number(e.price) || 0) - (Number(e.paid) || 0), 0) > 0; }).sort(byDateDesc);
    return {
      due: due, dueText: fmtMoney(due),
      ordPending: cnt(['new', 'priced', 'quoted', 'accepted']), ordCancelled: cnt(['cancelled']), ordDone: cnt(['done']),
      ordersJson: JSON.stringify(mine.slice(0, 30).map(function (o) {
        var x = { id: o.id, t: String(o.text || '').slice(0, 100), q: Number(o.qty) || 1, d: new Date(ms(o.createdAt) || Date.now()).toISOString(), s: o.status === 'priced' ? 'new' : (o.status === 'accepted' && o.direct ? 'processing' : o.status) };
        // দাম কাস্টমার তখনই দেখে যখন দোকানদার "দাম পাঠান" চেপেছেন (quoted) — সেভ করা খসড়া (priced) কখনো যায় না
        if ((o.status === 'quoted' || o.status === 'accepted' || o.status === 'done') && Number(o.price) > 0) {
          x.p = fmtMoney(r2(o.price)); x.tt = fmtMoney(r2(Number(o.price) * (Number(o.qty) || 1)));
        }
        if (ms(o.smAt)) x.sm = ms(o.smAt);
        if (o.seenAt) x.sn = 1;
        if (o.shared) x.sh = 1;
        if (o.shopNote && o.status !== 'priced') x.nt = String(o.shopNote).slice(0, 200);
        var its = itemsOf(o);
        if (its) {
          var show = (o.status === 'quoted' || o.status === 'accepted' || o.status === 'done') && Number(o.price) > 0;
          x.it = its.map(function (i) {
            var y = { n: String(i.n || '').slice(0, 80), q: i.q, u: i.u };
            if (show) { if (i.na) y.na = 1; else { y.r = fmtMoney(r2(i.r)); y.t = fmtMoney(lineAmt(i)); } }
            return y;
          });
        }
        return x;
      })),
      dueCount: dues.length,
      dueJson: JSON.stringify(dues.slice(0, 50).map(function (e) {
        var pr = Number(e.price) || 0, pd = Number(e.paid) || 0;
        return { d: e.date || '', i: String(e.item || '').slice(0, 60), q: Number(e.qty) || 1,
                 p: fmtMoney(r2(pr)), a: fmtMoney(r2(pd)), r: fmtMoney(r2(Math.max(pr - pd, 0))) };
      })),
      retCount: rets.length, retText: fmtMoney(r2(retTotal)),
      payCount: pays.length, payText: fmtMoney(r2(payTotal)),
      returnsJson: JSON.stringify(rets.slice(0, 50).map(function (e) {
        return { d: e.date || '', i: String(e.item || '').slice(0, 60), q: Number(e.qty) || 1, t: fmtMoney(r2(e.returnValue)), c: e.cashBack === 'yes' ? 'cash' : 'credit' };
      })),
      paymentsJson: JSON.stringify(pays.slice(0, 50).map(function (e) {
        return { d: e.date || '', t: fmtMoney(r2(e.depositAmount)), m: String(e.paymentMethod || '').slice(0, 20) };
      }))
    };
  }
  function syncDues(force) {
    if (dueState.off || dueState.busy) return;
    var s = session();
    if (!s || !s.shopId || typeof db === 'undefined' || typeof getCustomerTotalDue !== 'function') return;
    var cs = customers();
    if (!cs) return;
    dueState.busy = true;
    var need = force || !dueState.codes || (Date.now() - dueState.codesAt > 300000);
    var p = need
      ? db.collection('noteLinks').where('shopId', '==', s.shopId).get().then(function (qs) {
          var a = [];
          qs.forEach(function (d) { a.push({ id: d.id, d: d.data() }); });
          dueState.codes = a; dueState.codesAt = Date.now();
        })
      : Promise.resolve();
    p.then(function () {
      var ops = [];
      dueState.codes.forEach(function (r) {
        if (!r.d.active || !r.d.phone) return;
        var c = pickCustomer(cs, r.d.phone, r.d.customerName);
        if (!c) return;
        var snap = snapshot(c, r.id);
        var last = r.d.dueAt && r.d.dueAt.toMillis ? r.d.dueAt.toMillis() : 0;
        var changed = Object.keys(snap).some(function (k) { return r.d[k] !== snap[k]; });
        // বদলালে, অথবা ১০ মিনিটের বেশি পুরনো হলে (যাতে "শেষ আপডেট" সময়টা সত্য থাকে) লিখি
        if (changed || Date.now() - last > 600000) ops.push({ r: r, snap: snap });
      });
      return Promise.all(ops.map(function (o) {
        var payload = {};
        Object.keys(o.snap).forEach(function (k) { payload[k] = o.snap[k]; });
        payload.dueAt = stamp();
        return db.collection('noteLinks').doc(o.r.id).update(payload).then(function () {
          var at = Date.now();
          Object.keys(o.snap).forEach(function (k) { o.r.d[k] = o.snap[k]; });
          o.r.d.dueAt = { toMillis: function () { return at; } };
        });
      }));
    }).catch(function (e) {
      if (e && e.code === 'permission-denied') dueState.off = true; // admin না হলে চুপচাপ বন্ধ
    }).then(function () { dueState.busy = false; });
  }
  /* ---------- POS-এর হিসাব বদলালেই সাথে সাথে পাঠাই ----------
     (আগে শুধু প্রতি ৩০ সেকেন্ডের ঘড়িতে ছিল। জমা নিয়েই অ্যাপ পেছনে গেলে ফোন ঘড়ি থামিয়ে দেয়, তাই আটকে থাকত) */
  var watch = { sig: null, pending: null, tries: 0 };
  function entriesSig() {
    var a = (typeof retailEntries !== 'undefined' && Array.isArray(retailEntries)) ? retailEntries : [];
    var sum = 0;
    for (var i = 0; i < a.length; i++) sum += (Number(a[i].paid) || 0) + (Number(a[i].depositAmount) || 0) + (Number(a[i].price) || 0);
    return a.length + ':' + (a[0] ? a[0].id : '') + ':' + sum;
  }
  function trySync() {
    watch.pending = null;
    if (dueState.busy && watch.tries < 8) { watch.tries++; watch.pending = setTimeout(trySync, 1000); return; }
    watch.tries = 0;
    syncDues(false);
  }
  function watchEntries() {
    if (document.hidden) return;
    checkSale();
    var sg = entriesSig();
    if (watch.sig === null) { watch.sig = sg; return; } // প্রথমবার শুধু মনে রাখি
    if (sg !== watch.sig) { watch.sig = sg; if (!watch.pending) watch.pending = setTimeout(trySync, 1500); }
  }
  function startDueSync() {
    if (dueState.timer) return;
    setTimeout(startOrders, 6000);
    setTimeout(function () { syncCatalog(true); }, 10000);
    setTimeout(function () { syncDues(true); }, 8000);
    setInterval(watchEntries, 3000);
    document.addEventListener('visibilitychange', function () { if (document.hidden) syncDues(false); }); // পেছনে যাওয়ার আগের মুহূর্তে একবার ঠেলে দিই
    dueState.timer = setInterval(function () { startOrders(); syncCatalog(false); if (!document.hidden) syncDues(false); }, 30000);
  }

  function openPanel() {
    var s = session();
    var ov = el('div', 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100000;display:flex;align-items:center;justify-content:center;padding:16px;');
    var box = el('div', 'background:#fffaf0;color:#3b2a0b;max-width:400px;width:100%;border-radius:16px;padding:18px;max-height:90vh;overflow:auto;text-align:left;');
    box.appendChild(el('h3', 'margin:0 0 6px;', '📝 HoneyBeeNote কোড'));
    box.appendChild(el('p', 'margin:0 0 10px;font-size:13px;color:#6b5a3a;', 'কাস্টমারের নামের পাশে বাটনে চাপুন। কোড তৈরি হয়ে সরাসরি তার WhatsApp-এ যাবে। WhatsApp না থাকলে WhatsApp নিজেই জানিয়ে দেবে, তখন অন্য নাম্বার নিয়ে লিস্টে ঠিক করে আবার চাপুন।'));

    var msg = el('p', 'margin:6px 0;font-size:13px;min-height:18px;color:#8a2c2c;');
    var result = el('div', 'display:none;margin:0 0 10px;padding:10px;border-radius:10px;background:#fff;border:2px dashed #c9a23c;text-align:center;');
    var search = el('input', 'width:100%;box-sizing:border-box;padding:9px 12px;border:1px solid #e3cf9f;border-radius:10px;background:#fff;margin:0 0 6px;font-size:15px;');
    search.type = 'search'; search.placeholder = '🔍 নাম বা নাম্বার দিয়ে খুঁজুন'; search.autocomplete = 'off';
    var custList = el('div', 'max-height:38vh;overflow:auto;border-top:1px solid #eadfc4;');
    var listTitle = el('p', 'margin:14px 0 6px;font-size:13px;font-weight:700;', 'তৈরি করা কোডগুলো (চেপে ধরলে ডিলিট)');
    var codeList = el('div', '');
    var close = el('button', BTN, 'বন্ধ করুন'); close.type = 'button';

    box.appendChild(search); box.appendChild(msg); box.appendChild(result); box.appendChild(custList);
    box.appendChild(listTitle); box.appendChild(codeList); box.appendChild(el('div', 'height:10px;')); box.appendChild(close);
    ov.appendChild(box); document.body.appendChild(ov);

    function shut() { popBack(shut); if (ov.parentNode) ov.parentNode.removeChild(ov); }
    pushBack(shut);
    close.addEventListener('click', shut);
    ov.addEventListener('click', function (e) { if (e.target === ov) shut(); });

    if (!s || !s.shopId || typeof db === 'undefined') {
      msg.textContent = 'দোকানের তথ্য পাওয়া যায়নি। আগে লগইন আছে কিনা দেখুন।';
      return;
    }

    var codes = []; // {id, d}

    function showResult(name, code, url) {
      result.textContent = '';
      result.style.display = 'block';
      result.appendChild(el('div', 'font-size:13px;margin:0 0 6px;', name + '-এর কোড'));
      result.appendChild(el('div', 'font-family:monospace;font-size:18px;font-weight:700;letter-spacing:1px;word-break:break-all;margin:0 0 8px;', pretty(code)));
      var a = el('a', 'display:block;padding:10px;border-radius:10px;background:#25a244;color:#fff;font-weight:700;text-decoration:none;margin:0 0 6px;', '📲 WhatsApp আবার খুলুন');
      a.href = url; a.target = '_blank'; a.rel = 'noopener';
      var cp = el('button', BTN, '📋 কোড কপি করুন'); cp.type = 'button';
      cp.addEventListener('click', function () {
        try { navigator.clipboard.writeText(pretty(code)).then(function () { cp.textContent = '✓ কপি হয়েছে'; }); }
        catch (e) { cp.textContent = 'কোডটা চেপে ধরে কপি করুন'; }
      });
      result.appendChild(a); result.appendChild(cp);
    }

    function activeFor(ph) {
      for (var i = 0; i < codes.length; i++) if (codes[i].d.active && codes[i].d.phone === ph) return codes[i];
      return null;
    }

    function sendTo(c, btn) {
      msg.textContent = '';
      var ph = digits(c.phone);
      if (ph.length < 8) { msg.textContent = 'নাম্বারটা ঠিক নেই। কাস্টমার লিস্টে নাম্বার ঠিক করে আবার চেষ্টা করুন।'; return; }
      btn.disabled = true;
      var ex = activeFor(ph);
      if (ex) { // এক নাম্বারে একটাই কোড — পুরনোটাই আবার পাঠাই
        var u0 = waUrl(ph, ex.id);
        window.open(u0, '_blank');
        showResult(c.name || ph, ex.id, u0);
        btn.disabled = false;
        return;
      }
      var code = genCode();
      var batch = db.batch();
      codes.forEach(function (r) { // একই কাস্টমারের পুরনো (অন্য নাম্বারের) কোড বন্ধ
        if (r.d.active && r.d.phone && r.d.phone !== ph && sameName(r.d.customerName, c.name)) {
          batch.update(db.collection('noteLinks').doc(r.id), { active: false });
        }
      });
      batch.set(db.collection('noteLinks').doc(code), {
        shopId: s.shopId, shopName: shopName(), active: true, createdAt: stamp(),
        customerName: String(c.name || ''), phone: ph
      });
      batch.commit().then(function () {
        var u = waUrl(ph, code);
        window.open(u, '_blank');
        showResult(c.name || ph, code, u);
        btn.disabled = false;
        loadCodes();
        dueState.codes = null; syncDues(true);
      }).catch(function () {
        msg.textContent = 'কোড তৈরি হয়নি। শুধু দোকানের মালিক (admin) তৈরি করতে পারেন, আর Firestore rules নতুনটা deploy থাকতে হবে।';
        btn.disabled = false;
      });
    }

    function renderCustomers() {
      custList.textContent = '';
      var all = customers();
      if (all === null) { custList.appendChild(el('p', 'font-size:13px;color:#8a2c2c;margin:8px 0;', 'কাস্টমার লিস্ট পাওয়া যায়নি।')); return; }
      var q = search.value.trim().toLowerCase();
      var list = all.filter(function (c) {
        return !q || String(c.name || '').toLowerCase().indexOf(q) >= 0 || String(c.phone || '').indexOf(q) >= 0;
      }).sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'bn'); });
      if (!list.length) { custList.appendChild(el('p', 'font-size:13px;color:#8b7f6c;margin:8px 0;', 'কাস্টমার পাওয়া যায়নি।')); return; }
      list.slice(0, 40).forEach(function (c) {
        var ph = digits(c.phone);
        var row = el('div', 'display:flex;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid #eadfc4;');
        var info = el('div', 'flex:1;min-width:0;');
        info.appendChild(el('div', 'font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', c.name || '(নাম নেই)'));
        info.appendChild(el('div', 'font-size:13px;color:#6b5a3a;', ph ? ph : 'নাম্বার নেই'));
        row.appendChild(info);
        if (ph) {
          var has = !!activeFor(ph);
          if (has) info.appendChild(el('div', 'font-size:12px;color:#1d6b3a;', 'কোড আছে ✅'));
          var b = el('button', SEND, has ? '📲 আবার পাঠান' : '📲 কোড পাঠান');
          b.type = 'button';
          b.addEventListener('click', function () { sendTo(c, b); });
          row.appendChild(b);
        }
        custList.appendChild(row);
      });
      if (list.length > 40) custList.appendChild(el('p', 'font-size:12px;color:#8b7f6c;margin:8px 0;', 'আরও আছে, নাম লিখে খুঁজুন।'));
    }

    /* কোডের সারি চেপে ধরলে (প্রায় ০.৭ সেকেন্ড) ডিলিটের অপশন আসে */
    function holdToDelete(row, r) {
      var timer = null, x0 = 0, y0 = 0;
      row.style.userSelect = 'none'; row.style.webkitUserSelect = 'none'; row.style.webkitTouchCallout = 'none';
      function cancel() { if (timer) { clearTimeout(timer); timer = null; } }
      row.addEventListener('pointerdown', function (e) {
        x0 = e.clientX || 0; y0 = e.clientY || 0; cancel();
        timer = setTimeout(function () { timer = null; confirmDelete(); }, 700);
      });
      row.addEventListener('pointermove', function (e) { if (timer && (Math.abs((e.clientX || 0) - x0) > 12 || Math.abs((e.clientY || 0) - y0) > 12)) cancel(); });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) { row.addEventListener(ev, cancel); });
      row.addEventListener('contextmenu', function (e) { e.preventDefault(); });
      function confirmDelete() {
        try { if (navigator.vibrate) navigator.vibrate(40); } catch (e) {}
        row.textContent = '';
        row.style.cssText += ';flex-direction:column;align-items:stretch;background:#fdecec;border-radius:10px;padding:10px;';
        row.appendChild(el('div', 'font-weight:700;color:#8a2c2c;', '🗑️ এই কোডটা ডিলিট করবেন?'));
        row.appendChild(el('div', 'font-family:monospace;font-size:12px;color:#6b5a3a;margin:2px 0;', pretty(r.id) + (r.d.customerName ? ' · ' + r.d.customerName : '')));
        row.appendChild(el('div', 'font-size:12px;color:#6b5a3a;margin:0 0 8px;', 'কাস্টমারের HoneyBeeNote থেকে এই দোকান সরে যাবে। পরে ওই কাস্টমারকে নতুন কোড বানিয়ে দিতে পারবেন।'));
        var acts = el('div', 'display:flex;gap:8px;');
        var del = el('button', 'flex:1;padding:10px;border:0;border-radius:10px;background:#c62828;color:#fff;font-weight:700;cursor:pointer;', 'ডিলিট'); del.type = 'button';
        var no = el('button', 'flex:1;padding:10px;border:1px solid #e3cf9f;border-radius:10px;background:#fff;color:#5b3f12;font-weight:600;cursor:pointer;', 'থাক'); no.type = 'button';
        acts.appendChild(del); acts.appendChild(no); row.appendChild(acts);
        no.addEventListener('click', renderCodes);
        del.addEventListener('click', function () {
          del.disabled = true;
          db.collection('noteLinks').doc(r.id).delete().then(function () {
            dueState.codes = null; msg.style.color = '#1d6b3a'; msg.textContent = '✓ কোড ডিলিট হয়েছে'; loadCodes();
          }).catch(function () { msg.style.color = '#8a2c2c'; msg.textContent = 'ডিলিট হয়নি। (শুধু দোকানের মালিক পারবেন)'; renderCodes(); });
        });
      }
    }

    function renderCodes() {
      codeList.textContent = '';
      if (!codes.length) { codeList.appendChild(el('p', 'font-size:13px;color:#8b7f6c;margin:0;', 'এখনো কোনো কোড নেই।')); return; }
      codes.forEach(function (r) {
        var row = el('div', 'display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid #eadfc4;');
        holdToDelete(row, r);
        var info = el('div', 'flex:1;min-width:0;');
        info.appendChild(el('div', 'font-weight:600;font-size:14px;', (r.d.customerName || 'নাম নেই') + (r.d.phone ? ' · ' + r.d.phone : '')));
        info.appendChild(el('div', 'font-family:monospace;font-size:12px;word-break:break-all;color:#6b5a3a;', pretty(r.id)));
        if (r.d.dueText) info.appendChild(el('div', 'font-size:12px;color:#6b5a3a;', 'বাকি: ' + r.d.dueText));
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
            db.collection('noteLinks').doc(r.id).update({ active: false }).then(loadCodes).catch(function () {
              msg.textContent = 'কোডটা বন্ধ করা যায়নি।';
            });
          });
          row.appendChild(off);
        }
        codeList.appendChild(row);
      });
    }

    function loadCodes() {
      db.collection('noteLinks').where('shopId', '==', s.shopId).get().then(function (qs) {
        var rows = [];
        qs.forEach(function (d) { rows.push({ id: d.id, d: d.data() }); });
        rows.sort(function (a, b) {
          var x = a.d.createdAt && a.d.createdAt.toMillis ? a.d.createdAt.toMillis() : 0;
          var y = b.d.createdAt && b.d.createdAt.toMillis ? b.d.createdAt.toMillis() : 0;
          return y - x;
        });
        codes = rows;
        renderCustomers();
        renderCodes();
      }).catch(function () {
        codeList.textContent = '';
        codeList.appendChild(el('p', 'font-size:13px;color:#8a2c2c;margin:0;', 'তালিকা আনা যায়নি। (Firestore rules যোগ হয়েছে কিনা দেখুন।)'));
      });
    }

    search.addEventListener('input', renderCustomers);
    renderCustomers();
    loadCodes();
  }

  /* ---------- 🏷️ বাকি জমা নেওয়ার সময় ছাড় (ডিসকাউন্ট) + এই কাস্টমার থেকে লাভ ----------
     হিসাবের নিয়ম: ছাড় = কাস্টমারের বাকি মালগুলোর দাম (price) কমে যায়, পুরনো বিক্রি আগে।
       • লাভ = দাম − কেনা দাম, তাই সব লাভ-ক্ষতির রিপোর্টে ছাড় নিজে থেকে বাদ যায়
       • নগদ/ব্যাংক (জমার পরিমাণ) অপরিবর্তিত — ছাড়ে কোনো টাকা আসে না
       • কোন এন্ট্রিতে কত ছাড় হলো তা এন্ট্রিতে (discount) আর জমার নোটে লেখা থাকে */
  function m2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function money(n) { try { return typeof fmt === 'function' ? fmt(n) : String(n); } catch (e) { return String(n); } }
  function depMode() { var f = document.getElementById('fieldsDeposit'); return !!(f && f.style.display !== 'none'); }
  function depCustomer() {
    try {
      var name = (document.getElementById('fName').value || '').trim();
      var cm = document.querySelector('#customerModeGroup .status-chip.active');
      var mode = cm && cm.dataset ? cm.dataset.m : 'old';
      var phone = mode === 'old' ? (document.getElementById('fPhone').value || '').trim() : getPhoneWithCode('fPhoneCC', 'fPhone');
      if (!name) return null;
      var mt = typeof findSmartMatchingCustomer === 'function' ? findSmartMatchingCustomer(phone || name) : null;
      if (mt) { name = mt.name; phone = mt.phone; }
      return { name: name, phone: phone || '' };
    } catch (e) { return null; }
  }
  function custEntries(c) {
    var a = (typeof retailEntries !== 'undefined' && Array.isArray(retailEntries)) ? retailEntries : [];
    return a.filter(function (e) { return c.phone ? e.phone === c.phone : e.name === c.name; });
  }
  function custProfit(c, sinceTs) { // POS-এর নিজের "মোট লাভ"-এর একই সূত্র: ফেরত বাদে সব এন্ট্রির (দাম − কেনা দাম); sinceTs দিলে শুধু তার পরের এন্ট্রি
    return m2(custEntries(c).reduce(function (s, e) {
      if (e.status === 'ফেরত') return s;
      if (sinceTs && !(new Date(e.date).getTime() > sinceTs)) return s;
      return s + ((Number(e.price) || 0) - (Number(e.cost) || 0));
    }, 0));
  }
  function lastDiscountTs(c) { // এই কাস্টমারকে শেষ কবে ছাড় দেওয়া হয়েছে (০ = কখনো না / পুরনো ডাটায় সময় লেখা নেই)
    return custEntries(c).reduce(function (mx, e) { var t = e.discountAt ? new Date(e.discountAt).getTime() : 0; return t > mx ? t : mx; }, 0);
  }
  function discNow() { var i = document.getElementById('hbDiscAmt'); return m2(Math.max(Number(i && i.value) || 0, 0)); }
  function depAmt() { var i = document.getElementById('dpAmount'); return m2(Math.max(Number(i && i.value) || 0, 0)); }
  function ckey(c) { return c ? (c.phone || '') + '|' + c.name : ''; }
  var discKey = '';

  function renderDiscInfo() {
    var box = document.getElementById('hbDiscInfo'), inp = document.getElementById('hbDiscAmt');
    if (!box || !depMode()) return;
    var c = depCustomer();
    if (ckey(c) !== discKey) { discKey = ckey(c); if (inp) inp.value = ''; } // কাস্টমার বদলালে আগের ছাড় মুছে যায়
    box.textContent = '';
    if (!c) { box.appendChild(el('div', 'color:#8b7f6c;font-size:13px;', 'আগে কাস্টমার বেছে নিন।')); return; }
    var due = m2(getCustomerTotalDue(c.name, c.phone)), lastDisc = lastDiscountTs(c), profit = custProfit(c, lastDisc), oldProfit = lastDisc ? m2(custProfit(c) - profit) : 0, dep = depAmt(), x = discNow();
    var mx = Math.max(m2(due - dep), 0), eff = Math.min(x, mx), left = Math.max(m2(due - dep - eff), 0), after = m2(profit - eff);
    function row(label, val, color) {
      var r = el('div', 'display:flex;justify-content:space-between;gap:8px;margin:2px 0;');
      r.appendChild(el('span', '', label)); r.appendChild(el('b', 'color:' + color + ';', val)); box.appendChild(r);
    }
    row(lastDisc ? '📈 শেষ ছাড়ের পর নতুন সেলের লাভ' : '📈 এই কাস্টমার থেকে মোট লাভ', money(profit), profit < 0 ? '#c62828' : '#16803c');
    if (lastDisc) row('🗂️ ছাড়ের আগের হিসাবের লাভ', money(oldProfit), '#8b7f6c');
    row('📋 এখনকার বাকি', money(due), '#c62828');
    if (x > 0) {
      row('🏷️ ছাড়', money(eff), '#9a6b00');
      row('নতুন বাকি থাকবে', money(left), left > 0 ? '#c62828' : '#16803c');
      row('ছাড়ের পর মোট লাভ', money(after), after < 0 ? '#c62828' : '#16803c');
      if (x > mx) box.appendChild(el('div', 'color:#c62828;font-size:13px;margin-top:4px;', '⚠️ ছাড় বাকির চেয়ে বেশি হতে পারে না — শুধু ' + money(mx) + ' কাটা হবে।'));
      if (after < 0) box.appendChild(el('div', 'color:#c62828;font-weight:700;font-size:13px;margin-top:4px;', '⚠️ এতে এই কাস্টমার থেকে লোকসান হবে!'));
    }
  }

  function applyDiscountIfAny(name, phone) {
    if (!depMode()) return;
    var x = discNow();
    if (!(x > 0)) return;
    var c = { name: name, phone: phone || '' };
    var left = Math.min(x, m2(getCustomerTotalDue(name, phone))); // বাকির বেশি কাটি না
    var list = custEntries(c).filter(function (e) { return Math.max((e.price || 0) - (e.paid || 0), 0) > 0; })
      .sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
    var cutTotal = 0;
    list.forEach(function (e) {
      if (left <= 0) return;
      var due = Math.max((e.price || 0) - (e.paid || 0), 0), cut = Math.min(due, left);
      if (cut <= 0) return;
      if (e.priceBeforeDiscount == null) e.priceBeforeDiscount = e.price;
      e.discount = m2((e.discount || 0) + cut);
      e.discountAt = new Date().toISOString();
      e.price = m2((e.price || 0) - cut);
      if (Number(e.qty) > 0) e.unitPrice = m2(e.price / Number(e.qty));
      left = m2(left - cut); cutTotal = m2(cutTotal + cut);
    });
    if (cutTotal > 0) {
      var fn = document.getElementById('fNote');
      if (fn) fn.value = (fn.value || '').trim() ? fn.value.trim() + ' · ছাড়: ' + cutTotal : 'ছাড়: ' + cutTotal;
      var inp = document.getElementById('hbDiscAmt'); if (inp) inp.value = '';
    }
  }

  function wrapDiscount() {
    if (window.__hbDiscWrapped) return;
    var origAlloc = window.allocateDuePayment, origModal = window.showMoneyCalcModal;
    if (typeof origAlloc !== 'function') return;
    window.__hbDiscWrapped = true;
    window.allocateDuePayment = function (name, phone, amount) {
      var rem = origAlloc.apply(this, arguments);
      try { applyDiscountIfAny(name, phone); } catch (e) { console.error('ছাড় বসেনি:', e); }
      return rem;
    };
    if (typeof origModal === 'function') {
      window.showMoneyCalcModal = function (opts) { // POS-এর নিজের "জমা নেওয়ার হিসাব" বাক্সেও ছাড় দেখাই
        try {
          var x = discNow();
          if (x > 0 && depMode() && opts && /জমা নেওয়ার হিসাব/.test(String(opts.title || ''))) {
            var c = depCustomer();
            var due = c ? m2(getCustomerTotalDue(c.name, c.phone)) : 0, dep = depAmt(), eff = Math.min(x, Math.max(m2(due - dep), 0));
            if (c && eff > 0) {
              var o2 = {}; Object.keys(opts).forEach(function (k) { o2[k] = opts[k]; });
              o2.summaryHtml = String(opts.summaryHtml || '') + '<br>🏷️ ছাড়: <b>' + money(eff) + '</b>';
              o2.computeResult = function () {
                var r = m2(due - dep - eff);
                return { text: r > 0 ? 'নতুন বাকি থাকবে: ' + money(r) : '✅ বাকি পুরোপুরি শোধ (ছাড়সহ)', warn: r > 0 };
              };
              opts = o2;
            }
          }
        } catch (e) {}
        return origModal.call(this, opts);
      };
    }
  }

  function injectDiscount() {
    var f = document.getElementById('fieldsDeposit');
    if (!f || document.getElementById('hbDiscAmt')) return;
    var row = document.createElement('div'); row.className = 'row';
    var box = document.createElement('div');
    var lab = document.createElement('label'); lab.textContent = '🏷️ ছাড় (ডিসকাউন্ট) — ঐচ্ছিক (৳)';
    var inp = document.createElement('input'); inp.id = 'hbDiscAmt'; inp.type = 'number'; inp.inputMode = 'numeric'; inp.min = '0'; inp.placeholder = '০';
    var info = el('div', 'margin-top:8px;padding:8px 10px;border-radius:10px;background:#fff7e6;color:#3b2a0b;font-size:14px;');
    info.id = 'hbDiscInfo';
    box.appendChild(lab); box.appendChild(inp); box.appendChild(info); row.appendChild(box); f.appendChild(row);
    inp.addEventListener('input', renderDiscInfo);
    var dp = document.getElementById('dpAmount'); if (dp) dp.addEventListener('input', renderDiscInfo);
    setInterval(function () { if (depMode()) renderDiscInfo(); }, 600);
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
  function injectOrdCard() {
    var gl = document.getElementById('bizGroceryListCard');
    if (!gl || !gl.parentNode || document.getElementById('hbNoteOrdCard')) return;
    var c = gl.cloneNode(true); // মুদি লিস্টের কার্ডের হুবহু ডিজাইন
    c.id = 'hbNoteOrdCard';
    var ic = c.querySelector('.bizIconBadge'); if (ic) { ic.textContent = '🐝'; ic.style.background = 'linear-gradient(135deg,#f59e0b,#facc15)'; }
    var ti = c.querySelector('.bizCardTitle'); if (ti) ti.textContent = 'HoneyBeeNote অর্ডার';
    var su = c.querySelector('.bizCardSub'); if (su) su.textContent = 'কাস্টমারের অর্ডার · দাম বসান · কুইক সেল';
    var bd = c.querySelector('#glNewBadge'); if (bd) { bd.id = 'hbNoteOrdBadge'; bd.style.display = 'none'; bd.textContent = ''; }
    gl.parentNode.insertBefore(c, gl.nextSibling);
    c.addEventListener('click', openOrders);
    updateBadge();
  }

  function injectAll() { inject(); injectOrdCard(); injectDiscount(); wrapDiscount(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', injectAll);
  else injectAll();
  startDueSync();
})();
