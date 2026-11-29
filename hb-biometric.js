/* =====================================================================
   🔒 hb-biometric.js — Android অ্যাপে (Capacitor) ফিঙ্গারপ্রিন্ট লক
   ---------------------------------------------------------------------
   ব্রাউজারে/Chrome-এ এই ফাইল কিছুই করে না (প্রথম লাইনেই বেরিয়ে যায়)।
   শুধু Honey Bee Android অ্যাপের ভেতরে চলে।
   • প্রোফাইলের "🔒 ফিঙ্গারপ্রিন্ট লক" সুইচ চালু করলে — অ্যাপ খুলতেই, আর পেছনে
     (ব্যাকগ্রাউন্ডে) ৩০ সেকেন্ডের বেশি থাকার পর ফিরলে — আঙুল চাইবে।
   • আঙুল না মিললে ফোনের PIN/প্যাটার্ন দিয়েও খোলা যায় (allowDeviceCredential)।
   • এটা অ্যাপে ঢোকার আগের একটা লক; Google লগইন/Firebase সেশন আগের মতোই থাকে।
   • আঙুলের কোনো তথ্য সার্ভারে যায় না — যাচাই করে ফোনের নিজের নিরাপত্তা-ব্যবস্থা।
   ===================================================================== */
(function () {
  var C = window.Capacitor;
  if (!C || typeof C.isNativePlatform !== "function" || !C.isNativePlatform()) return;
  if (window.__hbBio) return;
  window.__hbBio = true;
  function plug() { return C.Plugins && C.Plugins.NativeBiometric; }
  var B = plug();

  var KEY = "hb-bio-lock";
  var AWAY_MS = 30000;                  // এতক্ষণের বেশি পেছনে থাকলে আবার লক
  var hiddenAt = 0, busy = false, unlockedAt = 0;
  function enabled() { try { return localStorage.getItem(KEY) === "1"; } catch (e) { return false; } }
  function setEnabled(v) { try { localStorage.setItem(KEY, v ? "1" : "0"); } catch (e) {} }

  /* ---- লক পর্দা ---- */
  function overlay() {
    var el = document.getElementById("hbBioLock");
    if (el) return el;
    el = document.createElement("div"); el.id = "hbBioLock";
    el.style.cssText = "position:fixed;inset:0;z-index:2147483646;display:none;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:linear-gradient(160deg,#1a1206,#3d2405);color:#fff8e8;font-family:inherit;text-align:center;padding:24px";
    el.innerHTML = '<div style="font-size:64px">🐝</div>' +
      '<div style="font-size:19px;font-weight:800">অ্যাপ লক করা আছে</div>' +
      '<div style="font-size:13px;color:rgba(255,248,232,.65);max-width:260px;line-height:1.6">খুলতে আপনার ফিঙ্গারপ্রিন্ট দিন</div>' +
      '<button id="hbBioBtn" style="margin-top:8px;padding:14px 26px;border:0;border-radius:14px;font-weight:800;font-size:15px;background:linear-gradient(135deg,#ffd166,#ffb703);color:#1a1206;font-family:inherit">👆 ফিঙ্গারপ্রিন্ট দিয়ে খুলুন</button>' +
      '<div id="hbBioMsg" style="font-size:12px;color:#fca5a5;min-height:16px"></div>';
    (document.body || document.documentElement).appendChild(el);
    el.querySelector("#hbBioBtn").addEventListener("click", function () { ask(); });
    return el;
  }
  function showLock() { var el = overlay(); el.style.display = "flex"; }
  function hideLock() { var el = document.getElementById("hbBioLock"); if (el) el.style.display = "none"; }
  function lockVisible() { var el = document.getElementById("hbBioLock"); return !!(el && el.style.display !== "none"); }

  /* ---- আঙুল চাওয়া ---- */
  function ask() {
    B = plug(); if (!B) return Promise.resolve(false);
    if (busy) return Promise.resolve(false);
    busy = true;
    var msg = document.getElementById("hbBioMsg"); if (msg) msg.textContent = "";
    return B.verifyIdentity({
      reason: "Honey Bee Bazar খুলতে যাচাই করুন",
      title: "Honey Bee Bazar",
      subtitle: "ফিঙ্গারপ্রিন্ট বা ফোনের PIN দিন",
      useFallback: true,
      maxAttempts: 5
    }).then(function () {
      busy = false; unlockedAt = Date.now(); hideLock(); return true;
    }).catch(function () {
      busy = false;
      var m = document.getElementById("hbBioMsg");
      if (m) m.textContent = "যাচাই হয়নি — আবার চেষ্টা করুন";
      return false;
    });
  }

  function lockNow() {
    if (!enabled() || !plug()) return;
    showLock(); ask();
  }

  /* ---- কখন লক হবে ---- */
  // ১) অ্যাপ নতুন করে খুললে
  function boot() { if (enabled()) lockNow(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
  // ২) পেছনে গিয়ে ৩০ সেকেন্ডের বেশি পর ফিরলে
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { if (!busy) hiddenAt = Date.now(); return; }
    if (busy || lockVisible() || !enabled()) return;
    if (Date.now() - unlockedAt < 2500) return;          // আঙুলের প্রম্পট বন্ধ হওয়ার ঝলক এড়াতে
    if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) lockNow();
  });

  /* ---- প্রোফাইলের সুইচ ---- */
  function note(host, txt) {
    host.innerHTML = '<div style="margin-top:10px;padding:10px 12px;background:rgba(255,255,255,0.05);border-radius:10px;font-size:12px;color:rgba(255,248,232,.7);line-height:1.6">🔒 ফিঙ্গারপ্রিন্ট লক — ' + txt + '</div>';
  }
  window.hbBioRenderRow = function (host) {
    if (!host) return;
    B = plug();
    if (!B) { note(host, "এই অ্যাপ-সংস্করণে ফিঙ্গারপ্রিন্ট নেই। GitHub থেকে নতুন APK বানিয়ে বসান।<br><small style=\"opacity:.6\">প্লাগইন: " + Object.keys(C.Plugins || {}).join(", ") + "</small>"); return; }
    B.isAvailable({ useFallback: true }).then(function (r) {
      if (!r || !r.isAvailable) {
        host.innerHTML = '<div style="margin-top:10px;padding:10px 12px;background:rgba(255,255,255,0.05);border-radius:10px;font-size:12px;color:rgba(255,248,232,.6)">🔒 ফিঙ্গারপ্রিন্ট লক — আগে ফোনের সেটিংসে ফিঙ্গারপ্রিন্ট বা স্ক্রিন লক সেট করুন।</div>';
        return;
      }
      function draw() {
        var on = enabled();
        host.innerHTML = '<button type="button" id="hbBioToggle" style="margin-top:10px;width:100%;display:flex;align-items:center;gap:10px;padding:11px 12px;border-radius:10px;border:1px solid rgba(255,209,102,.25);background:rgba(255,255,255,0.05);color:inherit;font-family:inherit;cursor:pointer;text-align:left">' +
          '<span style="font-size:20px">🔒</span><span style="flex:1"><b style="font-size:13px">ফিঙ্গারপ্রিন্ট লক</b><span style="display:block;font-size:10.5px;color:rgba(255,248,232,.6);margin-top:2px">অ্যাপ খুলতে আঙুল লাগবে</span></span>' +
          '<span style="width:42px;height:24px;border-radius:12px;position:relative;background:' + (on ? '#2fbf71' : 'rgba(255,255,255,.2)') + '"><i style="position:absolute;top:3px;' + (on ? 'right:3px' : 'left:3px') + ';width:18px;height:18px;border-radius:50%;background:#fff"></i></span></button>';
        host.querySelector("#hbBioToggle").addEventListener("click", function () {
          if (enabled()) {                                   // বন্ধ করতে আগে নিজেকে প্রমাণ করতে হবে
            ask().then(function (ok) { if (ok) { setEnabled(false); draw(); } });
          } else {                                           // চালুর আগে একবার পরীক্ষা
            ask().then(function (ok) { if (ok) { setEnabled(true); draw(); } });
          }
        });
      }
      draw();
    }).catch(function (e) { note(host, "ফোনের নিরাপত্তা যাচাই চালু করা যায়নি (" + ((e && (e.code || e.message)) || "ত্রুটি") + ")।"); });
  };
})();
