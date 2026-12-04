/* =====================================================================
   🔙 hb-back.js — ফোনের Back বোতামে অ্যাপ বন্ধ হবে না
   ---------------------------------------------------------------------
   আগে মূল পাতায় Back চাপলে অ্যাপ বন্ধ হয়ে যেত; আবার খুললে শুরু থেকে
   "যাচাই করা হচ্ছে…" — দেখতে লগআউটের মতো। এখন Back চাপলে অ্যাপ এখানেই
   থাকে আর ছোট লেখা দেখায়: বের হতে Home চাপুন (অ্যাপ পেছনে চালু থাকে,
   Recents থেকে টেনে সরালে তবেই বন্ধ)।
   পাতা নিজে কিছু বন্ধ করতে চাইলে (খোলা পপ-আপ, অন্য পাতা থেকে হোমে):
     window.hbBackHook = () => { …; return true; }   // true = সামলানো হয়েছে
   ===================================================================== */
(function(){
  if(window.__hbBackGuard) return; window.__hbBackGuard = true;
  const push = ()=>{ try{ history.pushState({ hbBackGuard: Date.now() }, "", location.href); }catch(e){} };
  let last = 0;
  let arm = 0;
  function isNative(){
    try{ const C = window.Capacitor; return !!(C && typeof C.isNativePlatform === "function" && C.isNativePlatform() && C.Plugins && C.Plugins.App && typeof C.Plugins.App.minimizeApp === "function"); }catch(e){ return false; }
  }
  function note(){
    const nat = isNative();
    // অ্যাপে: প্রথম Back-এ "আবার চাপুন", ২ সেকেন্ডের মধ্যে আবার চাপলে Home-এ লুকিয়ে যায় (বন্ধ হয় না)
    if(nat && Date.now() - arm < 2000){ arm = 0; try{ window.Capacitor.Plugins.App.minimizeApp(); return; }catch(e){} }
    arm = Date.now();
    const now = Date.now(); if(!nat && now - last < 1500) return; last = now;
    let d = document.getElementById("hbBackToast");
    if(!d){
      d = document.createElement("div"); d.id = "hbBackToast";
      d.style.cssText = "position:fixed;left:50%;bottom:28px;transform:translateX(-50%);background:rgba(20,14,4,.92);color:#ffd166;padding:11px 16px;border-radius:12px;font:600 13.5px 'Noto Sans Bengali',system-ui,sans-serif;z-index:2147483646;box-shadow:0 6px 20px rgba(0,0,0,.35);max-width:88vw;text-align:center;transition:opacity .3s;pointer-events:none;";
      document.body.appendChild(d);
    }
    d.textContent = nat ? "🐝 আবার Back চাপুন — অ্যাপ লুকিয়ে যাবে, পেছনে চালু থাকবে" : "🐝 বের হতে ফোনের Home বোতাম চাপুন — অ্যাপ পেছনে চালু থাকবে";
    d.style.opacity = "1"; clearTimeout(d.__t); d.__t = setTimeout(()=>{ d.style.opacity = "0"; }, 2600);
  }
  window.hbBackNote = note;
  function start(){
    push(); push(); // দুইটা বাফার — দ্রুত দুবার চাপলেও তলানিতে পৌঁছায় না
    // Chrome ছোঁয়া ছাড়া বসানো পাহারা Back-এ এড়িয়ে যায়। টাচ-ফোনে pointerdown "ছোঁয়া" গণ্য হয় না —
    // আসল ছোঁয়া গণ্য হয় আঙুল তোলার সময় (pointerup/touchend/click) বা কি-প্রেসে। তাই প্রথম আসল ছোঁয়ার
    // পরে আরেকটা পাহারা বসানো হয়, যেন তার পর থেকে Back সবসময় সুন্দরভাবে কাজ করে।
    // (একটাও ছোঁয়ার আগে Back চাপলে ব্রাউজারের নিজের নিয়মে বের হয়ে যেতে পারে — এটা কোড দিয়ে আটকানো যায় না।)
    window.addEventListener("pointerdown", push, { once: true, capture: true });
    const evs = ["pointerup", "touchend", "click", "keydown"];
    let armed = false;
    const arm = ()=>{ if(armed) return; armed = true; evs.forEach(e=> window.removeEventListener(e, arm, true)); push(); push(); };
    evs.forEach(e=> window.addEventListener(e, arm, { capture: true, passive: true }));
    window.addEventListener("popstate", ()=>{
      push();
      try{ if(typeof window.hbBackHook === "function" && window.hbBackHook()) return; }catch(e){}
      note();
    });
  }
  if(document.readyState === "complete") start(); else window.addEventListener("load", start);
})();
