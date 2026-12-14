/* 📞 Honey Messenger অডিও কল (WebRTC)। Firestore শুধু সংযোগের তথ্য বহন করে: messengerCalls/{callId} */
(function () {
  var ICE = { iceServers: [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }] };
  var cur = null, unsubIn = null, actx = null;
  function me() { var u = firebase.auth().currentUser; return u && u.uid; }
  function fs() { return firebase.firestore(); }
  function audioCtx() {
    try {
      if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
    } catch (e) {}
    return actx;
  }
  document.addEventListener('pointerdown', audioCtx);
  function beep() {
    var c = audioCtx();
    if (c) [0, 0.25, 0.5].forEach(function (t) {
      var o = c.createOscillator(), g = c.createGain(), at = c.currentTime + t;
      o.frequency.value = 900; g.gain.value = 0.4; o.connect(g); g.connect(c.destination); o.start(at); o.stop(at + 0.18);
    });
    try { if (navigator.vibrate) navigator.vibrate([400, 200, 400]); } catch (e) {}
  }
  function el(tag, css, txt) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (txt) e.textContent = txt; return e; }
  function gathered(pc) {
    return new Promise(function (ok) {
      if (pc.iceGatheringState === 'complete') return ok();
      setTimeout(ok, 3000);
      pc.addEventListener('icegatheringstatechange', function () { if (pc.iceGatheringState === 'complete') ok(); });
    });
  }
  /* ওপরের ছোট বার — বাকি অ্যাপ ব্যবহার করা যায় */
  function makeBar(title) {
    var c = { box: el('div', 'position:fixed;left:8px;right:8px;top:calc(env(safe-area-inset-top, 0px) + 6px);z-index:2147483647;background:#10181d;color:#fff;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px;border-radius:14px;box-shadow:0 6px 20px rgba(0,0,0,.4);') };
    c.title = el('div', 'flex:0 0 100%;text-align:center;font-size:15px;font-weight:700;', title);
    c.audio = el('audio'); c.audio.autoplay = true;
    c.button = function (txt, bg, fn) {
      var b = el('button', 'flex:1;padding:10px;border:0;border-radius:999px;color:#fff;font-size:15px;font-weight:700;background:' + bg, txt);
      b.type = 'button'; b.onclick = fn; c.box.appendChild(b); return b;
    };
    c.box.appendChild(c.title); c.box.appendChild(c.audio); document.body.appendChild(c.box);
    return c;
  }
  function addLoud(c) {
    var b = c.button('🔊 লাউড', '#475569', function () {
      if (c.boost) { c.boost(); c.boost = null; c.audio.muted = false; b.style.background = '#475569'; return; }
      var ctx = audioCtx();
      if (!ctx || !c.audio.srcObject) return;
      var src = ctx.createMediaStreamSource(c.audio.srcObject), gain = ctx.createGain();
      gain.gain.value = 3; src.connect(gain); gain.connect(ctx.destination); c.audio.muted = true;
      c.boost = function () { src.disconnect(); gain.disconnect(); };
      b.style.background = '#2563eb';
    });
  }
  function end(c, tell, msg) {
    if (cur !== c) return;
    cur = null;
    clearInterval(c.tone); clearTimeout(c.miss); if (c.off) c.off(); if (c.boost) c.boost();
    try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
    if (c.mic) c.mic.getTracks().forEach(function (t) { t.stop(); });
    if (c.pc) c.pc.close();
    c.box.remove();
    if (tell && c.ref) c.ref.update({ state: 'ended' }).catch(function () {});
    if (msg) alert(msg);
  }
  function makePc(c, name) {
    var pc = c.pc = new RTCPeerConnection(ICE);
    c.mic.getTracks().forEach(function (t) { pc.addTrack(t, c.mic); });
    pc.ontrack = function (e) { c.audio.srcObject = e.streams[0]; c.audio.play().catch(function () {}); };
    pc.onconnectionstatechange = function () {
      if (pc.connectionState === 'connected') c.title.textContent = '🟢 ' + name + ' — কথা বলুন';
      if (pc.connectionState === 'failed') end(c, true, 'কল সংযোগ হয়নি। দুজনেই Wi-Fi-তে চেষ্টা করুন।');
    };
    return pc;
  }
  function getMic(c) {
    return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (mic) {
      if (cur !== c) { mic.getTracks().forEach(function (t) { t.stop(); }); throw new Error('closed'); }
      c.mic = mic;
    });
  }
  function supported() { return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.RTCPeerConnection); }

  function startCall() {
    var my = me(), other = hmCurrentOtherUid, chatId = hmCurrentChatId;
    if (!my || !other || !chatId || cur) return;
    if (!supported()) { alert('এই ফোনে কল করা যাচ্ছে না।'); return; }
    var name = document.getElementById('hmChatThreadName').textContent;
    var c = cur = makeBar('📞 ' + name + ' — রিং হচ্ছে…');
    c.button('❌ কাটুন', '#c62828', function () { end(c, true); });
    addLoud(c);
    var users = fs().collection('messengerUsers'), myName = 'কেউ একজন';
    Promise.all([users.doc(my).get(), users.doc(other).get()]).then(function (d) {
      var a = d[0].data() || {}, b = d[1].data() || {};
      if ((a.blockedUsers || []).indexOf(other) >= 0 || (b.blockedUsers || []).indexOf(my) >= 0) throw new Error('blocked');
      myName = String(a.fullName || a.username || myName).slice(0, 60);
      return getMic(c);
    }).then(function () {
      var pc = makePc(c, name);
      return pc.createOffer().then(function (o) { return pc.setLocalDescription(o); }).then(function () { return gathered(pc); });
    }).then(function () {
      if (cur !== c) return;
      var ref = fs().collection('messengerCalls').doc();
      return ref.set({ chatId: chatId, fromUid: my, toUid: other, fromName: myName, offer: c.pc.localDescription.sdp, state: 'ringing', createdAt: firebase.firestore.FieldValue.serverTimestamp() }).then(function () {
        c.ref = ref;
        if (cur !== c) { ref.update({ state: 'ended' }); return; }
        c.miss = setTimeout(function () { end(c, true, 'উত্তর দেননি।'); }, 60000);
        c.off = ref.onSnapshot(function (s) {
          var v = s.data();
          if (!v) return;
          if (v.state === 'ended') { end(c, false); return; }
          if (v.state === 'answered' && !c.answered) {
            c.answered = true; clearTimeout(c.miss); c.title.textContent = 'সংযোগ হচ্ছে…';
            c.pc.setRemoteDescription({ type: 'answer', sdp: v.answer }).catch(function () { end(c, true, 'কল সংযোগ হয়নি।'); });
          }
        });
      });
    }).catch(function (e) {
      end(c, true, e.message === 'blocked' ? 'ব্লক থাকার কারণে কল করা যাচ্ছে না।' : 'কল শুরু হয়নি। মাইকের অনুমতি আর ইন্টারনেট দেখুন।');
    });
  }

  function incoming(ref, v) {
    if (cur || !supported()) return;
    var c = cur = makeBar('📞 ' + v.fromName + ' কল করছেন');
    c.ref = ref;
    var yes = c.button('✅ ধরুন', '#16a34a', function () {
      clearInterval(c.tone); clearTimeout(c.miss); yes.remove(); addLoud(c);
      try { if (navigator.vibrate) navigator.vibrate(0); } catch (e) {}
      c.title.textContent = 'সংযোগ হচ্ছে…';
      getMic(c).then(function () {
        var pc = makePc(c, v.fromName);
        return pc.setRemoteDescription({ type: 'offer', sdp: v.offer })
          .then(function () { return pc.createAnswer(); })
          .then(function (a) { return pc.setLocalDescription(a); })
          .then(function () { return gathered(pc); })
          .then(function () { if (cur === c) return ref.update({ answer: pc.localDescription.sdp, state: 'answered' }); });
      }).catch(function () { end(c, true, 'কল ধরা যায়নি। মাইকের অনুমতি দিন।'); });
    });
    c.button('❌ কাটুন', '#c62828', function () { end(c, true); });
    beep(); c.tone = setInterval(beep, 1500);
    c.miss = setTimeout(function () { end(c, false); }, 60000);
    c.off = ref.onSnapshot(function (s) { var d = s.data(); if (!d || d.state === 'ended') end(c, false); });
  }

  firebase.auth().onAuthStateChanged(function (u) {
    if (unsubIn) { unsubIn(); unsubIn = null; }
    if (!u) return;
    unsubIn = fs().collection('messengerCalls').where('toUid', '==', u.uid).where('state', '==', 'ringing')
      .onSnapshot(function (q) {
        q.docChanges().forEach(function (ch) {
          var v = ch.doc.data(), at = v.createdAt && v.createdAt.toMillis();
          if (ch.type === 'added' && at && Date.now() - at < 60000) incoming(ch.doc.ref, v);
        });
      }, function (e) { console.warn('call listen failed:', e); });
  });

  var gear = document.getElementById('hmChatSettingsBtn');
  if (gear) {
    var btn = el('span', 'font-size:20px;cursor:pointer;padding:6px;flex-shrink:0;', '📞');
    btn.id = 'hmCallBtn'; btn.setAttribute('role', 'button'); btn.setAttribute('aria-label', 'অডিও কল');
    btn.addEventListener('click', startCall);
    gear.parentNode.insertBefore(btn, gear);
  }
})();
