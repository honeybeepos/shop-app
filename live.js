    const cfg = window.MOU_FIREBASE_CONFIG;
    function whenLoaded(fn) {
      if (document.readyState === 'complete') fn(); else window.addEventListener('load', fn);
    }
    if (cfg && cfg.apiKey) whenLoaded(startLive);

    async function startLive() {
      const B = 'https://www.gstatic.com/firebasejs/10.12.2/';
      const [appM, authM, fsM, fnM] = await Promise.all([
        import(B + 'firebase-app.js'), import(B + 'firebase-auth.js'),
        import(B + 'firebase-firestore.js'), import(B + 'firebase-functions.js')
      ]);
      const app = appM.initializeApp(cfg);
      const auth = authM.getAuth(app);
      const db = fsM.getFirestore(app);
      const fns = fnM.getFunctions(app, 'asia-south1');
      const call = (name) => fnM.httpsCallable(fns, name);
      const errMsg = (e) => (e && e.message) ? e.message.replace(/^.*?:\s*/, '') : 'সমস্যা হয়েছে, আবার চেষ্টা করুন';

      const overlay = document.getElementById('loginOverlay');
      const overlayHint = overlay.querySelector('p');
      overlayHint.textContent = 'লাইভ ডেমো: আসল বাজারের দাম, কিন্তু ব্যালেন্স শুধু ডেমো — কোনো আসল টাকা নেই।';
      const loginBtn = overlay.querySelector('button');

      // ব্রাউজার বন্ধ করলেও সেশন থাকবে
      await authM.setPersistence(auth, authM.browserLocalPersistence).catch(() => {});

      // সেশন যাচাই শেষ না হওয়া পর্যন্ত লগইন বোতাম বন্ধ রাখা
      const idleHint = overlayHint.textContent;
      loginBtn.disabled = true;
      overlayHint.textContent = 'অটো লগইন যাচাই হচ্ছে...';

      window.logout = async function () {
        await authM.signOut(auth);
        location.reload();
      };

      window.googleLoginDemo = async function () {
        // সেশন আছে কিন্তু সংযোগ ব্যর্থ হয়েছিল: পেজ রিলোড করে আবার চেষ্টা
        if (auth.currentUser) { location.reload(); return; }
        const provider = new authM.GoogleAuthProvider();
        try {
          await authM.signInWithPopup(auth, provider);
        } catch (e) {
          if (e && e.code === 'auth/popup-blocked') await authM.signInWithRedirect(auth, provider);
          else showBanner('লগইন হয়নি: ' + errMsg(e), 'loss');
        }
      };

      let started = false;
      authM.onAuthStateChanged(auth, async (user) => {
        if (!user) {
          loginBtn.disabled = false;
          overlayHint.textContent = idleHint;
          overlay.classList.remove('hidden');
          return;
        }
        if (started) return;
        started = true;
        loginBtn.disabled = true;
        overlayHint.textContent = 'লোড হচ্ছে... আসল বাজারের দাম আনা হচ্ছে';
        try {
          const prof = (await call('ensureProfile')()).data;
          appState.me = { code: prof.code, name: user.displayName || 'ইউজার', email: user.email };
          document.getElementById('myUserCode').textContent = prof.code;
          document.getElementById('myUserName').textContent = appState.me.name + ' • ' + (user.email || '');
          await connectData(user.uid);
          overlay.classList.add('hidden');
        } catch (e) {
          started = false; loginBtn.disabled = false;
          overlayHint.textContent = 'সংযোগ হয়নি: ' + errMsg(e);
        }
      });

      function connectData(uid) {
        const SYMS = ['BTCUSDT', 'ETHUSDT'];
        const latest = {};
        let swapped = false;
        return new Promise((resolve) => {
          function trySwap() {
            if (swapped || !SYMS.every(s => latest[s])) return;
            swapped = true;
            appState.assets = [
              { id: 'BTCUSDT', name: 'Bitcoin BTC/USDT', sub: 'বিটকয়েন • আসল মার্কেট (Binance)', icon: '₿', price: latest.BTCUSDT.price, decimals: 2, payout: 74, step: 18.5 },
              { id: 'ETHUSDT', name: 'Ethereum ETH/USDT', sub: 'ইথেরিয়াম • আসল মার্কেট (Binance)', icon: 'Ξ', price: latest.ETHUSDT.price, decimals: 2, payout: 74, step: 1.2 }
            ];
            const now = Date.now();
            appState.tickHistory = {};
            appState.assets.forEach(a => {
              const arr = [];
              for (let i = appState.maxTicks; i >= 0; i--) arr.push({ price: a.price, time: now - i * appState.tickIntervalMs });
              appState.tickHistory[a.id] = arr;
            });
            appState.selectedAssetId = 'BTCUSDT';
            appState.completedTrades = [];
            appState.activeTrades = [];
            appState.mode = 'DEMO';
            appState.live = true;
            appState.minTradeAmount = 1; appState.maxTradeAmount = 500; appState.maxOpenTrades = 5; // সার্ভারের ডিফল্ট সীমা
            selectAsset('BTCUSDT');
            renderAssetDropdown();
            renderCompletedHistory();
            installLiveOverrides();
            resolve();
          }
          SYMS.forEach(sym => {
            fsM.onSnapshot(fsM.doc(db, 'prices', sym), (snap) => {
              const d = snap.data();
              if (!d) return;
              latest[sym] = d;
              const a = appState.assets.find(x => x.id === sym);
              if (swapped && a) a.price = d.price;
              trySwap();
            });
          });
          fsM.onSnapshot(fsM.doc(db, 'settings', 'trading'), (snap) => {
            const c = snap.data();
            if (!c || !swapped) return;
            if (c.payoutPct) appState.assets.forEach(x => { x.payout = c.payoutPct; });
            if (c.minStake) appState.minTradeAmount = c.minStake / 100;
            if (c.maxStake) appState.maxTradeAmount = c.maxStake / 100;
            if (c.maxOpen) appState.maxOpenTrades = c.maxOpen;
            updatePayoutAndInvestmentUI();
          });
          const pq = fsM.query(fsM.collection(db, 'pointRequests'), fsM.where('uid', '==', uid), fsM.orderBy('createdAt', 'desc'), fsM.limit(8));
          fsM.onSnapshot(pq, (snap) => renderPointRequests(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
          fsM.onSnapshot(fsM.doc(db, 'wallets', uid), (snap) => {
            const d = snap.data();
            if (!d) return;
            appState.demoBalance = Math.round(((d.demo || 0))) / 100;
            appState.realBalance = appState.demoBalance; // এই পর্বে একটিই ওয়ালেট (ডেমো)
            updateBalanceUI();
          });

          const seenClosed = new Set();
          let firstTrades = true;
          const q = fsM.query(fsM.collection(db, 'trades'), fsM.where('uid', '==', uid), fsM.orderBy('createdAt', 'desc'), fsM.limit(30));
          fsM.onSnapshot(q, (snap) => {
            const open = [], done = [];
            snap.docs.forEach(docu => {
              const t = docu.data();
              const asset = appState.assets.find(a => a.id === t.symbol);
              const name = asset ? asset.name : t.symbol;
              const side = t.direction === 'UP' ? 'BUY' : 'SELL';
              const stake = t.stake / 100;
              if (t.status === 'open') {
                open.push({
                  id: docu.id.slice(0, 6).toUpperCase(), assetId: t.symbol, assetName: name, decimals: 2, side,
                  amount: stake, entryPrice: t.entryPrice, payout: t.payoutPct, openTime: t.entryTs,
                  expiryTime: t.closeAt.toMillis(), durationSec: Math.round((t.closeAt.toMillis() - t.entryTs) / 1000), mode: 'DEMO'
                });
              } else {
                const credit = (t.credit || 0) / 100;
                const d = new Date(t.closeTs || Date.now());
                const time = bdHM(d);
                done.push({
                  id: docu.id.slice(0, 6).toUpperCase(), assetName: name, side, amount: stake, entry: t.entryPrice,
                  exit: t.closePrice == null ? t.entryPrice : t.closePrice, payout: t.payoutPct, won: t.result === 'win',
                  profit: t.result === 'win' ? credit - stake : (t.result === 'loss' ? -stake : 0),
                  totalReturn: credit, time
                });
                if (!seenClosed.has(docu.id)) {
                  seenClosed.add(docu.id);
                  if (!firstTrades) {
                    if (t.result === 'win') showBanner('🎉 জয়! মোট রিটার্ন ' + formatBDTCompact(credit), 'win');
                    else if (t.result === 'draw') showBanner('ড্র! মূল ' + formatBDTCompact(stake) + ' ফেরত', 'info');
                    else if (t.result === 'void') showBanner('দামের তথ্য না থাকায় ট্রেড বাতিল, ' + formatBDTCompact(stake) + ' ফেরত', 'info');
                    else showBanner('ট্রেড ক্লোজ হয়েছে (-' + formatBDTCompact(stake) + ')', 'loss');
                  }
                }
              }
            });
            firstTrades = false;
            appState.activeTrades = open;
            appState.completedTrades = done;
            updateActiveTradesUI();
            renderCompletedHistory();
          });
        });
      }

      const fmtPts = (cents) => toBanglaDigits((cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })) + ' মৌ-ফোঁটা';
      const ST = { pending: ['অপেক্ষায়', 'text-eo-gold'], approved: ['অনুমোদিত', 'text-eo-green'], rejected: ['বাতিল', 'text-eo-red'], cancelled: ['প্রত্যাহার', 'text-slate-400'] };

      function renderPointRequests(list) {
        const el = document.getElementById('pointRequestList');
        if (!list.length) { el.innerHTML = ''; return; }
        el.innerHTML = '<div class="text-[10px] text-slate-400 pt-1">আমার অনুরোধ</div>' + list.map(r => {
          const st = ST[r.status] || [r.status, 'text-slate-400'];
          const kind = r.kind === 'topup' ? 'চাওয়া' : 'ফেরত';
          const cancel = r.status === 'pending' ? ' <button type="button" onclick="cancelPointRequest(\'' + r.id + '\')" class="underline text-slate-400">প্রত্যাহার</button>' : '';
          return '<div class="flex justify-between items-center text-[11px] text-slate-300 border-t border-eo-border pt-1"><span>' + r.adminCode + ' • ' + kind + ' ' + fmtPts(r.amount) + '</span><span class="' + st[1] + '">' + st[0] + cancel + '</span></div>';
        }).join('');
      }

      function installLiveOverrides() {
        const lbl = document.getElementById('drawerRealBal').previousElementSibling;
        if (lbl) lbl.textContent = 'ডেমো ব্যালেন্স';
        const origUpdate = window.updateBalanceUI;
        window.updateBalanceUI = function () {
          origUpdate();
          document.getElementById('drawerRealBal').textContent = formatBDT(appState.demoBalance);
        };
        updateBalanceUI();

        let busy = false;
        window.placeTrade = async function (side) {
          if (busy) return;
          busy = true;
          try {
            const asset = getActiveAsset();
            await call('placeTrade')({
              symbol: asset.id, direction: side === 'BUY' ? 'UP' : 'DOWN',
              stake: appState.currentInvestment, seconds: durationSteps[appState.durationIndex]
            });
          } catch (e) { showBanner(errMsg(e), 'loss'); }
          busy = false;
        };

        window.switchAccountMode = function () { showBanner('আসল অ্যাকাউন্ট এখন বন্ধ। এই পর্বে শুধু ডেমো।', 'info'); };
        const closedMsg = (e) => { if (e && e.preventDefault) e.preventDefault(); showBanner('এই সুবিধা এই পর্বে বন্ধ (শুধু ডেমো)', 'info'); };
        window.submitDeposit = closedMsg;
        window.submitWithdraw = closedMsg;
        window.submitKycForm = closedMsg;
        window.resetDemoBalance = () => closedMsg();

        let t = null;
        window.previewRecipient = function () {
          const code = document.getElementById('transferCodeInput').value.trim().toUpperCase();
          const el = document.getElementById('recipientPreview');
          clearTimeout(t);
          if (!code) { el.textContent = ''; return; }
          if (!/^MT\d{8}$/.test(code)) { el.textContent = 'কোডের ফরম্যাট: MT এবং ৮টি সংখ্যা'; el.className = 'text-[11px] text-slate-400 min-h-[16px]'; return; }
          t = setTimeout(async () => {
            try {
              const r = (await call('lookupRecipient')({ code })).data;
              el.textContent = 'প্রাপক: ' + r.maskedName; el.className = 'text-[11px] text-eo-green min-h-[16px]';
            } catch (e) { el.textContent = errMsg(e); el.className = 'text-[11px] text-eo-red min-h-[16px]'; }
          }, 350);
        };

        window.submitTransfer = async function (e) {
          e.preventDefault();
          const code = document.getElementById('transferCodeInput').value.trim().toUpperCase();
          const amt = parseFloat(document.getElementById('transferAmtInput').value) || 0;
          if (!confirm(toBanglaDigits(amt.toFixed(2)) + ' মৌ-ফোঁটা পাঠাবেন ' + code + ' কে?\nট্রান্সফার ফেরতযোগ্য নয়।')) return;
          try {
            const r = (await call('transferBalance')({ toCode: code, amount: amt })).data;
            appState.ledger.unshift({ t: '', to: code, amt, id: r.ref });
            renderTransferLedger();
            document.getElementById('transferCodeInput').value = '';
            document.getElementById('transferAmtInput').value = '';
            document.getElementById('recipientPreview').textContent = '';
            showBanner(formatBDTCompact(amt) + ' ট্রান্সফার সফল (' + code + ')', 'win');
          } catch (err) { showBanner(errMsg(err), 'loss'); }
        };

        let tAdm = null;
        window.previewAdmin = function () {
          const code = document.getElementById('adminCodeInput').value.trim().toUpperCase();
          const el = document.getElementById('adminPreview');
          clearTimeout(tAdm);
          if (!code) { el.textContent = ''; return; }
          if (!/^ADM-\d{4,6}$/.test(code)) { el.textContent = 'আইডির ফরম্যাট: ADM- এবং ৪-৬টি সংখ্যা'; el.className = 'text-[11px] text-slate-400 min-h-[16px]'; return; }
          tAdm = setTimeout(async () => {
            try {
              const r = (await call('lookupAdmin')({ code })).data;
              el.textContent = 'অ্যাডমিন: ' + r.maskedName + ' • এই আইডিতে আছে ' + fmtPts(r.available);
              el.className = 'text-[11px] text-eo-green min-h-[16px]';
            } catch (e) { el.textContent = errMsg(e); el.className = 'text-[11px] text-eo-red min-h-[16px]'; }
          }, 350);
        };

        window.submitPointRequest = async function (kind) {
          const adminCode = document.getElementById('adminCodeInput').value.trim().toUpperCase();
          const amount = parseFloat(document.getElementById('adminAmtInput').value) || 0;
          const label = kind === 'topup' ? 'মৌ-ফোঁটা চাইবেন' : 'ফেরত দেবেন (আপনার ব্যালেন্স থেকে কমবে)';
          if (!confirm(toBanglaDigits(String(amount)) + ' মৌ-ফোঁটা ' + label + ' ' + adminCode + ' এর কাছে?')) return;
          try {
            await call('requestPoints')({ adminCode, kind, amount });
            document.getElementById('adminAmtInput').value = '';
            showBanner('অনুরোধ পাঠানো হয়েছে। অ্যাডমিনের অনুমোদনের অপেক্ষায়।', 'info');
          } catch (e) { showBanner(errMsg(e), 'loss'); }
        };

        window.cancelPointRequest = async function (id) {
          try { await call('cancelPointRequest')({ requestId: id }); showBanner('অনুরোধ প্রত্যাহার হয়েছে', 'info'); }
          catch (e) { showBanner(errMsg(e), 'loss'); }
        };

        const foot = document.querySelector('aside .border-t.border-eo-border.text-center');
        if (foot) foot.textContent = 'মৌ ট্রে লাইভ ডেমো • দাম: Binance (আসল বাজার) • ব্যালেন্স শুধু ডেমো, কোনো আসল টাকা নেই';
      }
    }
  
