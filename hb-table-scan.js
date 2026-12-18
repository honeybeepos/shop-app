/* hb-table-scan.js — টেবিলের QR স্ক্যান (রেস্টুরেন্ট পাতার উপরের বাটন)
   বাটন: #hdrRstQrBtn । স্ক্যান করা লিংকে restaurant/table/code (বা r/t/c) থাকলে সেই লিংকেই যায়।
   নিজের ডোমেইনের (honeybeebazar.com বা এই সাইট) লিংক ছাড়া কিছু খোলে না। */
(function(){
  if(window.__hbTableScan) return; window.__hbTableScan = true;
  var stream = null, raf = 0, ov = null, done = false;

  function okHost(h){ return h === location.hostname || /(^|\.)honeybeebazar\.com$/.test(h); }
  function parse(text){
    try{
      var u = new URL(String(text||"").trim(), location.href);
      if(!/^https?:$/.test(u.protocol) || !okHost(u.hostname)) return null;
      var p = u.searchParams;
      var r = p.get("restaurant") || p.get("r"), t = p.get("table") || p.get("t"), c = p.get("code") || p.get("c");
      var b = p.get("b");
      if(r && b && /bill\.html$/.test(u.pathname)) return u.toString();   // 🧾 রসিদের বিল QR
      return (r && t && c) ? u.toString() : null;
    }catch(e){ return null; }
  }
  function msg(t){ var m = document.getElementById("hbTsMsg"); if(m) m.textContent = t; }
  function stop(){
    done = true; if(raf) cancelAnimationFrame(raf); raf = 0;
    if(stream){ try{ stream.getTracks().forEach(function(x){ x.stop(); }); }catch(e){} stream = null; }
    if(ov){ ov.remove(); ov = null; }
  }
  function found(text){
    var url = parse(text);
    if(!url){ msg("এটা টেবিল/বিলের QR নয়। কার্ড বা রসিদের QR স্ক্যান করুন।"); return false; }
    stop(); location.href = url; return true;
  }
  function loadJsQR(){
    return new Promise(function(res, rej){
      if(window.jsQR) return res();
      var s = document.createElement("script");
      s.src = "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js";
      s.onload = function(){ window.jsQR ? res() : rej(); }; s.onerror = rej;
      document.head.appendChild(s);
    });
  }
  async function open(){
    if(ov) return; done = false;
    ov = document.createElement("div");
    ov.style.cssText = "position:fixed;inset:0;z-index:99999;background:#000;display:flex;flex-direction:column;";
    ov.innerHTML = '<video id="hbTsVid" playsinline muted style="flex:1;width:100%;object-fit:cover;"></video>'
      + '<div style="position:absolute;left:50%;top:42%;width:62vw;height:62vw;max-width:300px;max-height:300px;transform:translate(-50%,-50%);border:3px solid #ffd166;border-radius:18px;box-shadow:0 0 0 100vmax rgba(0,0,0,.45);"></div>'
      + '<div id="hbTsMsg" style="position:absolute;left:12px;right:12px;bottom:84px;text-align:center;color:#ffd166;font:700 14px sans-serif;">টেবিলের QR ফ্রেমের ভেতরে ধরুন</div>'
      + '<button id="hbTsClose" type="button" style="position:absolute;left:50%;bottom:24px;transform:translateX(-50%);padding:12px 30px;border-radius:24px;border:1.5px solid #ffd166;background:rgba(0,0,0,.6);color:#ffd166;font:800 15px sans-serif;">✕ বন্ধ করুন</button>';
    document.body.appendChild(ov);
    ov.querySelector("#hbTsClose").onclick = stop;
    var vid = ov.querySelector("#hbTsVid");
    try{
      if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw 0;
      stream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:{ ideal:"environment" } }, audio:false });
    }catch(e){ msg("ক্যামেরা খোলা যায়নি। ফোনের সেটিংসে ক্যামেরার অনুমতি দিন, অথবা ফোনের ক্যামেরা দিয়ে QR স্ক্যান করুন।"); return; }
    if(done){ stop(); return; }
    vid.srcObject = stream; try{ await vid.play(); }catch(e){}
    var det = null;
    if("BarcodeDetector" in window){ try{ det = new BarcodeDetector({ formats:["qr_code"] }); }catch(e){} }
    var cv = document.createElement("canvas"), cx = cv.getContext("2d", { willReadFrequently:true });
    if(!det){ try{ await loadJsQR(); }catch(e){ msg("স্ক্যানার চালু করা যায়নি। ফোনের ক্যামেরা দিয়ে QR স্ক্যান করুন।"); return; } }
    var busy = false, lastBad = 0;
    (function tick(){
      if(done) return;
      raf = requestAnimationFrame(tick);
      if(busy || vid.readyState < 2 || !vid.videoWidth) return;
      busy = true;
      var p;
      if(det){ p = det.detect(vid).then(function(r){ return r && r[0] ? r[0].rawValue : null; }).catch(function(){ return null; }); }
      else {
        var w = Math.min(640, vid.videoWidth), h = Math.round(w * vid.videoHeight / vid.videoWidth);
        cv.width = w; cv.height = h; cx.drawImage(vid, 0, 0, w, h);
        var d = cx.getImageData(0, 0, w, h), q = window.jsQR(d.data, w, h);
        p = Promise.resolve(q ? q.data : null);
      }
      p.then(function(v){
        busy = false; if(!v || done) return;
        if(Date.now() - lastBad < 2000) return;
        if(!found(v)) lastBad = Date.now();
      });
    })();
  }
  document.addEventListener("click", function(e){ if(e.target.closest && e.target.closest("#hdrRstQrBtn")) open(); });
  window.hbTableScanOpen = open;
})();
