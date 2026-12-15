/* 🚗 "I Am Waiting On Road" — "আমি যাচ্ছি" চাপলে যাত্রী ওই চালকের নামে লক হয়, বাকিদের পিন সরে যায়।
   পাঁচ মিনিটে Pick Up না হলে লক নিজে ছেড়ে যায়। প্রথম ২০ সেকেন্ড শুধু কাছের ২ জন নিতে পারে (সার্ভার ঠিক করে দেয়)। */
(function () {
  var MS = 5 * 60 * 1000, LABEL = { cng: 'CNG', easy_bike: 'ইজিবাইক', sedan: 'কার', bike: 'বাইক', hiace: 'বাস', microbus: 'বাস' };
  function ms(t) { return t && t.toMillis ? t.toMillis() : null; }
  function say(m) { try { if (typeof toast === 'function') return toast(m); } catch (e) {} alert(m); }
  function ref(p) { return db.collection('passenger_waiting_queue').doc(p.id); }
  var H = window.hbClaim = {
    active: function (p) { if (!p.claimed_by) return false; var at = ms(p.claimed_at); return at === null || Date.now() - at < MS; },
    state: function (p, uid) {
      if (H.active(p)) return p.claimed_by === uid ? 'mine' : 'other';
      var eu = ms(p.exclusive_until), ex = p.exclusive_for || [];
      if (eu && eu > Date.now() && ex.length && ex.indexOf(uid) < 0) return 'locked';
      return 'open';
    },
    who: function (d) {
      d = d || {};
      var v = d.vehicle && d.vehicle.type ? d.vehicle.type : (typeof d.vehicleType === 'string' ? d.vehicleType : (typeof d.vehicle === 'string' ? d.vehicle : ''));
      return { name: String(d.name || d.fullName || 'ড্রাইভার').slice(0, 60), vehicle: String(LABEL[v] || v || '').slice(0, 30) };
    },
    claim: function (p, uid, who) {
      return ref(p).update({ claimed_by: uid, claimed_name: who.name, claimed_vehicle: who.vehicle, claimed_at: firebase.firestore.FieldValue.serverTimestamp() })
        .then(function () { say('✅ আপনি যাচ্ছেন — পৌঁছে Pick Up চাপুন'); })
        .catch(function () { say('অন্য কেউ আগে নিয়ে নিয়েছেন বা এখনো আপনার সময় হয়নি।'); });
    },
    release: function (p, uid) {
      return ref(p).update({ claimed_by: null, claimed_name: null, claimed_vehicle: null, claimed_at: null })
        .then(function () { say('যাত্রীকে ছেড়ে দিয়েছেন'); }).catch(function () { say('ছাড়া যায়নি, আবার চেষ্টা করুন।'); });
    },
    /* পপ-আপের জন্য: DOM node ফেরত দেয়। state === 'mine' হলে ডাকার জায়গা নিজের Pick Up বাটন যোগ করবে। */
    ui: function (p, uid, who) {
      var node = document.createElement('div'), st = H.state(p, uid);
      function btn(txt, bg, fn) {
        var b = document.createElement('button'); b.type = 'button'; b.textContent = txt;
        b.style.cssText = 'display:block;width:100%;margin:4px 0;padding:10px;border:0;border-radius:10px;font-weight:800;color:#fff;background:' + bg;
        b.onclick = fn; node.appendChild(b); return b;
      }
      function open() { node.textContent = ''; var b = btn('🚗 আমি যাচ্ছি', '#16a34a', function () { b.disabled = true; H.claim(p, uid, who); }); }
      if (st === 'open') open();
      else if (st === 'locked') {
        node.textContent = '⏳ কাছের চালকদের আগে সুযোগ — একটু অপেক্ষা করুন';
        node.style.cssText = 'font-size:12px;color:#92400e;margin:4px 0';
        setTimeout(function () { if (H.state(p, uid) === 'open') { node.style.cssText = ''; open(); } }, Math.max(500, ms(p.exclusive_until) - Date.now() + 300));
      } else if (st === 'mine') {
        var t = document.createElement('div'); t.textContent = '✅ আপনি যাচ্ছেন'; t.style.cssText = 'font-size:12px;color:#166534;font-weight:700;margin:4px 0'; node.appendChild(t);
        btn('↩️ ছেড়ে দিন', '#64748b', function () { H.release(p, uid); });
      }
      return { state: st, node: node };
    },
    /* তালিকার জন্য: প্রথম বাটনের HTML (লিস্টে ক্লিক ধরে global listener) */
    html: function (p, uid, pickAttr, cls, label, style) {
      var st = H.state(p, uid), id = String(p.id).replace(/[^\w-]/g, '');
      var base = 'flex:1;padding:10px;border:none;border-radius:10px;font-weight:800;';
      if (st === 'mine') return '<button type="button" class="' + cls + '" ' + pickAttr + '="' + id + '" style="' + (style || '') + '">' + label + '</button>'
        + '<button type="button" data-hbrelease="' + id + '" style="' + base + 'background:#64748b;color:#fff;">↩️ ছেড়ে দিন</button>';
      if (st === 'locked') return '<span style="flex:1;font-size:12px;color:#fbbf24;align-self:center;">⏳ কাছের চালকদের আগে সুযোগ…</span>';
      return '<button type="button" data-hbclaim="' + id + '" style="' + base + 'background:#16a34a;color:#fff;">🚗 আমি যাচ্ছি</button>';
    },
    init: function (o) { H.ctx = o; }
  };
  document.addEventListener('click', function (e) {
    var c = e.target.closest && e.target.closest('[data-hbclaim],[data-hbrelease]');
    if (!c || !H.ctx) return;
    var id = c.dataset.hbclaim || c.dataset.hbrelease, p = H.ctx.find(id);
    if (!p) return;
    c.disabled = true;
    if (c.dataset.hbclaim) H.claim(p, H.ctx.uid(), H.who(H.ctx.driver())); else H.release(p, H.ctx.uid());
  });
})();
