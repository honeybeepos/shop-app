    // ------------------------------------------------------------------
    // 1. CORE TRADING STATE (৳1 MINIMUM & 2-DECIMAL PRECISION)
    // ------------------------------------------------------------------
    const durationSteps = [30, 60, 120, 300]; // 00:00:30, 00:01:00, 00:02:00, 00:05:00

    const appState = {
      mode: 'DEMO', // 'DEMO' or 'REAL'
      demoBalance: 50000.00,
      realBalance: 0.00,

      // Admin Configurable Limits
      minTradeAmount: 1,
      maxTradeAmount: 50000,
      maxOpenTrades: 5,

      // Selected Asset
      selectedAssetId: 'AUDUSD',
      assets: [
        { id: 'AUDUSD', name: 'AUD / USD', sub: 'অস্ট্রেলিয়ান ডলার / ইউএসডি', icon: '🇦🇺', price: 0.646525, decimals: 6, payout: 74, step: 0.000018 },
        { id: 'XAUUSD', name: 'Gold XAU/USD', sub: 'স্পট গোল্ড (আন্তর্জাতিক স্বর্ণ)', icon: '🪙', price: 2742.50, decimals: 2, payout: 80, step: 0.45 },
        { id: 'EURUSD', name: 'EUR / USD', sub: 'ইউরো / মার্কিন ডলার', icon: '🇪🇺', price: 1.08425, decimals: 5, payout: 78, step: 0.000022 },
        { id: 'BTCUSD', name: 'Bitcoin BTC/USD', sub: 'বিটকয়েন / ইউএসডি', icon: '₿', price: 94280.00, decimals: 2, payout: 88, step: 18.5 }
      ],

      // Chart Settings
      chartStyle: 'AREA', // 'AREA' or 'CANDLE'
      showMA: false,
      tickHistory: {},
      maxTicks: 95,
      tickIntervalMs: 450,
      tickTimerId: null,

      // Trade Controls (Default ৳1.00 investment, 30s timer)
      currentInvestment: 1,
      durationIndex: 0, // 30s

      // Active & Completed Trades
      activeTrades: [],
      completedTrades: [
        { id: 'TR-882', assetName: 'Gold XAU/USD', side: 'BUY', amount: 1.00, entry: 2741.80, exit: 2742.50, payout: 80, won: true, profit: 0.80, totalReturn: 1.80, time: '২০:২২' },
        { id: 'TR-881', assetName: 'AUD / USD', side: 'BUY', amount: 1.00, entry: 0.646410, exit: 0.646525, payout: 74, won: true, profit: 0.74, totalReturn: 1.74, time: '২০:১৮' }
      ],

      // Live mode flag (true when connected to the Firebase backend)
      live: false
    };

    // ------------------------------------------------------------------
    // 2. HELPERS & 2-DECIMAL FORMATTING
    // ------------------------------------------------------------------
    function getActiveAsset() {
      return appState.assets.find(a => a.id === appState.selectedAssetId);
    }

    function getActiveBalance() {
      return appState.mode === 'DEMO' ? appState.demoBalance : appState.realBalance;
    }

    function setActiveBalance(val) {
      const rounded = Math.round(val * 100) / 100;
      if (appState.mode === 'DEMO') appState.demoBalance = rounded;
      else appState.realBalance = rounded;
      updateBalanceUI();
    }

    // বাংলাদেশ সময় (Asia/Dhaka, UTC+6) — ফোনের টাইমজোন যাই হোক, সবার ঘড়ি একই দেখাবে
    const BD_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit', day: 'numeric', month: 'numeric' });
    function bdParts(date) {
      const o = {};
      BD_FMT.formatToParts(date).forEach(p => { o[p.type] = p.value; });
      return { h: o.hour, m: o.minute, s: o.second, day: Number(o.day), mon: Number(o.month) - 1 };
    }
    function bdHM(date) { const t = bdParts(date); return `${toBanglaDigits(t.h)}:${toBanglaDigits(t.m)}`; }

    function toBanglaDigits(str) {
      const map = { '0': '০', '1': '১', '2': '২', '3': '৩', '4': '৪', '5': '৫', '6': '৬', '7': '৭', '8': '৮', '9': '৯' };
      return String(str).replace(/[0-9]/g, d => map[d]);
    }

    function formatBDT(num) {
      const formatted = Number(num).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
      return toBanglaDigits(formatted) + ' মৌ-ফোঁটা';
    }

    function formatBDTCompact(num) {
      const formatted = Number(num).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
      return toBanglaDigits(formatted) + ' মৌ-ফোঁটা';
    }

    function formatTimerHHMMSS(totalSec) {
      const hrs = String(Math.floor(totalSec / 3600)).padStart(2, '0');
      const mins = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
      const secs = String(Math.max(0, Math.ceil(totalSec % 60))).padStart(2, '0');
      return `${hrs}:${mins}:${secs}`;
    }

    function showBanner(msg, type = 'win') {
      const el = document.getElementById('tradeResultBanner');
      el.classList.remove('hidden', 'bg-eo-green/95', 'border-emerald-300', 'text-slate-950', 'bg-eo-red/95', 'border-red-300', 'text-white', 'bg-eo-gold/95', 'border-amber-200');
      if (type === 'win') {
        el.classList.add('bg-eo-green/95', 'border-emerald-300', 'text-slate-950');
      } else if (type === 'loss') {
        el.classList.add('bg-eo-red/95', 'border-red-300', 'text-white');
      } else {
        el.classList.add('bg-eo-gold/95', 'border-amber-200', 'text-slate-950');
      }
      el.textContent = msg;
      clearTimeout(el._hideTimer);
      el._hideTimer = setTimeout(() => el.classList.add('hidden'), 3400);
    }

    // ------------------------------------------------------------------
    // 3. INITIALIZE HISTORICAL TICKS
    // ------------------------------------------------------------------
    function seedInitialTicks() {
      const now = Date.now();
      appState.assets.forEach(asset => {
        const list = [];
        let p = asset.price;
        for (let i = appState.maxTicks; i >= 0; i--) {
          const delta = (Math.random() - 0.5) * asset.step * 2.4;
          p = Math.max(asset.step * 10, p + delta);
          list.push({ price: p, time: now - i * appState.tickIntervalMs });
        }
        asset.price = list[list.length - 1].price;
        appState.tickHistory[asset.id] = list;
      });
    }

    // ------------------------------------------------------------------
    // 4. UI UPDATERS (BALANCE, MODE, INVESTMENT, PAYOUT RETURN)
    // ------------------------------------------------------------------
    function updateBalanceUI() {
      const bal = getActiveBalance();
      document.getElementById('mainBalanceDisplay').textContent = formatBDT(bal);
      document.getElementById('drawerRealBal').textContent = formatBDT(appState.realBalance);

      const realBtn = document.getElementById('modeRealBtn');
      const demoBtn = document.getElementById('modeDemoBtn');
      if (appState.mode === 'REAL') {
        realBtn.className = 'py-0.5 rounded-md text-[10px] font-num font-bold tracking-wider bg-eo-green text-slate-950 shadow-xs transition-all';
        demoBtn.className = 'py-0.5 rounded-md text-[10px] font-num font-bold tracking-wider text-slate-400 hover:text-white transition-all';
      } else {
        demoBtn.className = 'py-0.5 rounded-md text-[10px] font-num font-bold tracking-wider bg-eo-gold text-slate-950 shadow-xs transition-all';
        realBtn.className = 'py-0.5 rounded-md text-[10px] font-num font-bold tracking-wider text-slate-400 hover:text-white transition-all';
      }
    }

    function switchAccountMode(mode) {
      appState.mode = mode;
      updateBalanceUI();
      showBanner(mode === 'REAL' ? 'রিয়েল (REAL) অ্যাকাউন্ট চালু হয়েছে' : 'ডেমো (DEMO) প্র্যাকটিস মোড চালু হয়েছে', 'info');
    }

    function renderAssetDropdown() {
      const list = document.getElementById('assetDropdownList');
      list.innerHTML = appState.assets.map(a => {
        const active = a.id === appState.selectedAssetId;
        return `
          <button onclick="selectAsset('${a.id}')" class="w-full px-3 py-2 rounded-xl flex items-center justify-between text-left transition-all ${active ? 'bg-eo-blue/20 border border-eo-blue/50' : 'hover:bg-eo-cardHover border border-transparent'}">
            <div class="flex items-center gap-2.5">
              <span class="w-7 h-7 rounded-full bg-[#0c1220] flex items-center justify-center text-sm">${a.icon}</span>
              <div>
                <div class="font-num font-bold text-xs text-white">${a.name}</div>
                <div class="text-[10px] text-slate-400">${a.sub}</div>
              </div>
            </div>
            <div class="text-right">
              <span class="font-num font-bold text-xs text-eo-gold">${toBanglaDigits(a.payout)}%</span>
              <div class="font-mono text-[10px] text-slate-400">${a.price.toFixed(a.decimals)}</div>
            </div>
          </button>
        `;
      }).join('');
    }

    function toggleAssetDropdown() {
      const menu = document.getElementById('assetDropdownMenu');
      menu.classList.toggle('hidden');
      if (!menu.classList.contains('hidden')) {
        renderAssetDropdown();
      }
    }

    function selectAsset(id) {
      appState.selectedAssetId = id;
      const asset = getActiveAsset();
      document.getElementById('selectedAssetIcon').textContent = asset.icon;
      document.getElementById('selectedAssetLabel').textContent = asset.name;
      updatePayoutAndInvestmentUI();
      document.getElementById('assetDropdownMenu').classList.add('hidden');
    }

    function stepInvestment(delta) {
      const next = Math.max(
        appState.minTradeAmount,
        Math.min(appState.maxTradeAmount, appState.currentInvestment + delta)
      );
      appState.currentInvestment = next;
      updatePayoutAndInvestmentUI();
    }

    function setInvestmentAmount(val) {
      appState.currentInvestment = Math.max(
        appState.minTradeAmount,
        Math.min(appState.maxTradeAmount, val)
      );
      updatePayoutAndInvestmentUI();
    }

    function updatePayoutAndInvestmentUI() {
      const asset = getActiveAsset();
      const inv = appState.currentInvestment;
      const totalReturn = inv + (inv * asset.payout) / 100;

      // Update Investment Display (2 decimals)
      document.getElementById('investmentDisplay').textContent = formatBDT(inv);

      // Highlight matching quick-select chip
      document.querySelectorAll('.amt-chip').forEach(btn => {
        const chipVal = parseInt(btn.dataset.chip, 10);
        if (chipVal === inv) {
          btn.className = 'amt-chip py-1 rounded-lg text-[11px] font-num font-bold border border-eo-gold bg-eo-gold/20 text-eo-gold transition-all';
        } else {
          btn.className = 'amt-chip py-1 rounded-lg text-[11px] font-num font-bold border border-eo-border bg-eo-card text-slate-300 hover:border-slate-500 transition-all';
        }
      });

      // Update Payout % & Live Total Return (2 decimals, e.g., ১.৭৪ মৌ-ফোঁটা)
      const bnPct = toBanglaDigits(asset.payout) + '%';
      const bnReturn = formatBDTCompact(totalReturn);

      document.getElementById('selectedAssetPayoutPill').textContent = bnPct;
      document.getElementById('sellPayoutPct').textContent = bnPct;
      document.getElementById('buyPayoutPct').textContent = bnPct;
      document.getElementById('sellProfitReturn').textContent = bnReturn;
      document.getElementById('buyProfitReturn').textContent = bnReturn;

    }

    function adjustDuration(dir) {
      appState.durationIndex = Math.max(0, Math.min(durationSteps.length - 1, appState.durationIndex + dir));
      const sec = durationSteps[appState.durationIndex];
      appState.durationPreviewUntil = dir !== 0 ? Date.now() + 1500 : 0; // তীর চাপলে ১.৫ সেকেন্ড নতুন সময় দেখাবে
      updateCountdownUI();
    }

    // ট্রেড চালু থাকলে "অটো ক্লোজ" বক্সে বাকি সময় গুনে দেখায়; না থাকলে বেছে নেওয়া সময়
    function updateCountdownUI() {
      const disp = document.getElementById('durationDisplay');
      const lbl = document.getElementById('durationLabel');
      if (!disp || !lbl) return;
      const now = Date.now();
      const trades = appState.activeTrades || [];
      const previewing = appState.durationPreviewUntil && now < appState.durationPreviewUntil;
      if (trades.length && !previewing) {
        const nearest = trades.reduce((a, b) => (a.expiryTime <= b.expiryTime ? a : b));
        const remMs = nearest.expiryTime - now;
        disp.textContent = formatTimerHHMMSS(Math.max(0, Math.ceil(remMs / 1000)));
        disp.classList.remove('text-white');
        disp.classList.add('text-eo-gold');
        lbl.textContent = remMs > 0 ? 'বাকি সময়' : 'নিষ্পত্তি হচ্ছে…';
        lbl.classList.add('text-eo-gold');
        lbl.classList.remove('text-slate-400');
      } else {
        disp.textContent = formatTimerHHMMSS(durationSteps[appState.durationIndex]);
        disp.classList.add('text-white');
        disp.classList.remove('text-eo-gold');
        lbl.textContent = 'অটো ক্লোজ';
        lbl.classList.remove('text-eo-gold');
        lbl.classList.add('text-slate-400');
      }
    }

    function toggleChartStyle() {
      appState.chartStyle = appState.chartStyle === 'AREA' ? 'CANDLE' : 'AREA';
      document.getElementById('iconAreaChart').classList.toggle('hidden', appState.chartStyle !== 'AREA');
      document.getElementById('iconCandleChart').classList.toggle('hidden', appState.chartStyle !== 'CANDLE');
    }

    function toggleIndicatorMA() {
      appState.showMA = !appState.showMA;
      const btn = document.getElementById('indicatorToggleBtn');
      btn.classList.toggle('border-eo-gold', appState.showMA);
      btn.classList.toggle('text-eo-gold', appState.showMA);
      showBanner(appState.showMA ? 'MA-14 ইন্ডিকেটর চালু করা হয়েছে' : 'MA-14 ইন্ডিকেটর বন্ধ করা হয়েছে', 'info');
    }

    function triggerAutoCenter() {
      showBanner('চার্ট লাইভ প্রাইসে সেন্টার করা হয়েছে', 'info');
    }

    // ------------------------------------------------------------------
    // 5. PLACE & SETTLE TRADES (৳1 MIN + MAX OPEN TRADES LIMIT)
    // ------------------------------------------------------------------
    function placeTrade(side) {
      const amount = appState.currentInvestment;
      const bal = getActiveBalance();

      // Enforce Max Open Trades Limit
      if (appState.activeTrades.length >= appState.maxOpenTrades) {
        showBanner(`সর্বোচ্চ ${toBanglaDigits(appState.maxOpenTrades)}টি ট্রেড একসাথে চালু রাখা যাবে!`, 'loss');
        return;
      }

      // Enforce Min/Max Trade Amount
      if (amount < appState.minTradeAmount) {
        showBanner(`সর্বনিম্ন ট্রেড পরিমাণ ${toBanglaDigits(appState.minTradeAmount)} মৌ-ফোঁটা হতে হবে!`, 'loss');
        return;
      }

      // Check Balance
      if (amount > bal) {
        showBanner('পর্যাপ্ত ব্যালেন্স নেই! অনুগ্রহ করে ডিপোজিট করুন।', 'loss');
        return;
      }

      const asset = getActiveAsset();
      const durationSec = durationSteps[appState.durationIndex];
      const now = Date.now();

      // Deduct investment with 2-decimal precision
      setActiveBalance(bal - amount);

      const trade = {
        id: 'TR-' + Math.floor(100 + Math.random() * 900),
        assetId: asset.id,
        assetName: asset.name,
        decimals: asset.decimals,
        side: side, // 'BUY' or 'SELL'
        amount: amount,
        entryPrice: asset.price,
        payout: asset.payout,
        openTime: now,
        expiryTime: now + durationSec * 1000,
        durationSec: durationSec,
        mode: appState.mode
      };

      appState.activeTrades.push(trade);
      updateActiveTradesUI();
    }

    function checkAndSettleTrades(now) {
      for (let i = appState.activeTrades.length - 1; i >= 0; i--) {
        const tr = appState.activeTrades[i];
        if (now >= tr.expiryTime) {
          const asset = appState.assets.find(a => a.id === tr.assetId);
          const exitPrice = asset ? asset.price : tr.entryPrice;

          const won = tr.side === 'BUY'
            ? exitPrice > tr.entryPrice
            : exitPrice < tr.entryPrice;
          const isTie = exitPrice === tr.entryPrice;

          let netProfit = -tr.amount;
          let totalReturn = 0;

          if (won) {
            netProfit = Math.round(((tr.amount * tr.payout) / 100) * 100) / 100;
            totalReturn = Math.round((tr.amount + netProfit) * 100) / 100;

            if (tr.mode === 'DEMO') appState.demoBalance = Math.round((appState.demoBalance + totalReturn) * 100) / 100;
            else appState.realBalance = Math.round((appState.realBalance + totalReturn) * 100) / 100;
            updateBalanceUI();

            showBanner(`🎉 জয়! বিনিয়োগ ${formatBDTCompact(tr.amount)} → মোট রিটার্ন ${formatBDTCompact(totalReturn)} (+${formatBDTCompact(netProfit)})`, 'win');
          } else if (isTie) {
            netProfit = 0;
            totalReturn = tr.amount;
            if (tr.mode === 'DEMO') appState.demoBalance = Math.round((appState.demoBalance + tr.amount) * 100) / 100;
            else appState.realBalance = Math.round((appState.realBalance + tr.amount) * 100) / 100;
            updateBalanceUI();

            showBanner(`ড্র! মূল ${formatBDTCompact(tr.amount)} ফেরত দেওয়া হয়েছে`, 'info');
          } else {
            showBanner(`ট্রেড ক্লোজ হয়েছে (-${formatBDTCompact(tr.amount)})`, 'loss');
          }

          const d = new Date();
          const timeStr = bdHM(d);

          appState.completedTrades.unshift({
            id: tr.id,
            assetName: tr.assetName,
            side: tr.side,
            amount: tr.amount,
            entry: tr.entryPrice,
            exit: exitPrice,
            payout: tr.payout,
            won: won,
            profit: netProfit,
            totalReturn: totalReturn,
            time: timeStr
          });

          appState.activeTrades.splice(i, 1);
          updateActiveTradesUI();
          renderCompletedHistory();
        }
      }
    }

    function toggleActiveTradesPopup() {
      const popup = document.getElementById('activeTradesPopup');
      popup.classList.toggle('hidden');
      updateActiveTradesUI();
    }

    function updateActiveTradesUI() {
      const count = appState.activeTrades.length;
      document.getElementById('activeTradeCountBadge').textContent = count;
      document.getElementById('drawerOpenCount').textContent = `${toBanglaDigits(count)}/${toBanglaDigits(appState.maxOpenTrades)}`;
      document.getElementById('popupActiveLimitInfo').textContent = `${toBanglaDigits(count)}/${toBanglaDigits(appState.maxOpenTrades)}`;

      const now = Date.now();
      const renderItems = (containerId) => {
        const el = document.getElementById(containerId);
        if (!el) return;
        if (count === 0) {
          el.innerHTML = `<p class="text-slate-400 text-center py-2.5 text-[11px]">বর্তমানে কোনো চলমান ট্রেড নেই</p>`;
          return;
        }
        el.innerHTML = appState.activeTrades.map(tr => {
          const asset = appState.assets.find(a => a.id === tr.assetId);
          const curPrice = asset ? asset.price : tr.entryPrice;
          const isWinning = tr.side === 'BUY' ? curPrice > tr.entryPrice : curPrice < tr.entryPrice;
          const remSec = Math.max(0, Math.ceil((tr.expiryTime - now) / 1000));
          const potential = tr.amount + (tr.amount * tr.payout) / 100;

          return `
            <div class="p-2.5 rounded-xl bg-[#0c1220] border ${isWinning ? 'border-eo-green/40' : 'border-eo-red/40'} flex items-center justify-between text-xs">
              <div>
                <div class="flex items-center gap-1.5">
                  <span class="font-num font-bold text-white">${tr.assetName}</span>
                  <span class="text-[10px] font-bold px-1.5 py-0.2 rounded ${tr.side === 'BUY' ? 'bg-eo-green/20 text-eo-green' : 'bg-eo-red/20 text-eo-red'}">${tr.side}</span>
                </div>
                <div class="text-[10px] text-slate-400 font-mono mt-0.5">বিনিয়োগ: ${formatBDTCompact(tr.amount)} • এন্ট্রি: ${tr.entryPrice.toFixed(tr.decimals)}</div>
              </div>
              <div class="text-right font-num">
                <div class="font-bold ${isWinning ? 'text-eo-green' : 'text-eo-red'}">${formatBDTCompact(potential)}</div>
                <div class="text-[10px] font-mono text-eo-gold">${toBanglaDigits(remSec)}s বাকি</div>
              </div>
            </div>
          `;
        }).join('');
      };

      renderItems('activeTradesPopupList');
      renderItems('drawerOpenTradesList');
    }

    // ------------------------------------------------------------------
    // 6. HIGH-PRECISION HTML5 CANVAS LIVE TICK CHART
    // ------------------------------------------------------------------
    function resizeChartCanvas() {
      const vp = document.getElementById('chartViewport');
      const canvas = document.getElementById('liveTradeCanvas');
      if (!vp || !canvas) return;
      const dpr = window.devicePixelRatio || 1;
      const rect = vp.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
    }

    function renderLiveChart() {
      const vp = document.getElementById('chartViewport');
      const canvas = document.getElementById('liveTradeCanvas');
      if (!vp || !canvas) return;

      const width = vp.clientWidth;
      const height = vp.clientHeight;
      if (width === 0 || height === 0) return;

      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, width, height);

      const asset = getActiveAsset();
      const ticks = appState.tickHistory[asset.id] || [];
      if (ticks.length < 2) return;

      const leftMargin = 8;
      const liveHeadX = width * 0.74;
      const purchaseLineX = width * 0.81;
      const expiryLineX = width * 0.85;
      const padTop = 34;
      const padBottom = 34;
      const plotH = height - padTop - padBottom;

      let minP = Infinity;
      let maxP = -Infinity;
      let minIdx = 0;
      let maxIdx = 0;

      ticks.forEach((t, i) => {
        if (t.price < minP) { minP = t.price; minIdx = i; }
        if (t.price > maxP) { maxP = t.price; maxIdx = i; }
      });

      const assetTrades = appState.activeTrades.filter(tr => tr.assetId === asset.id);
      assetTrades.forEach(tr => {
        if (tr.entryPrice < minP) minP = tr.entryPrice;
        if (tr.entryPrice > maxP) maxP = tr.entryPrice;
      });

      const span = (maxP - minP) || asset.step * 5;
      const paddedMin = minP - span * 0.16;
      const paddedMax = maxP + span * 0.16;
      const totalSpan = paddedMax - paddedMin;

      const priceToY = (p) => padTop + plotH - ((p - paddedMin) / totalSpan) * plotH;
      const stepX = (liveHeadX - leftMargin) / (ticks.length - 1);

      // 1. Subtle Grid Lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      for (let g = 1; g <= 4; g++) {
        const gy = padTop + (plotH / 5) * g;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }

      // 2. Green Purchase Cutoff Line & Orange Auto-Close Expiration Line
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.55)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(purchaseLineX, 0);
      ctx.lineTo(purchaseLineX, height);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(245, 158, 11, 0.78)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(expiryLineX, 0);
      ctx.lineTo(expiryLineX, height);
      ctx.stroke();

      // 3. Draw Area Line Chart or Candlestick Chart
      if (appState.chartStyle === 'AREA') {
        const grad = ctx.createLinearGradient(0, padTop, 0, height);
        grad.addColorStop(0, 'rgba(29, 155, 240, 0.30)');
        grad.addColorStop(0.75, 'rgba(29, 155, 240, 0.05)');
        grad.addColorStop(1, 'rgba(29, 155, 240, 0.0)');

        ctx.beginPath();
        ticks.forEach((t, i) => {
          const x = leftMargin + i * stepX;
          const y = priceToY(t.price);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.lineTo(liveHeadX, height);
        ctx.lineTo(leftMargin, height);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.beginPath();
        ticks.forEach((t, i) => {
          const x = leftMargin + i * stepX;
          const y = priceToY(t.price);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = '#1d9bf0';
        ctx.lineWidth = 2.2;
        ctx.lineJoin = 'round';
        ctx.stroke();
      } else {
        const groupSize = 3;
        for (let i = 0; i < ticks.length - 1; i += groupSize) {
          const slice = ticks.slice(i, i + groupSize);
          if (slice.length === 0) continue;
          const open = slice[0].price;
          const close = slice[slice.length - 1].price;
          const high = Math.max(...slice.map(s => s.price));
          const low = Math.min(...slice.map(s => s.price));
          const cx = leftMargin + (i + slice.length / 2) * stepX;
          const isUp = close >= open;
          const color = isUp ? '#10b981' : '#ef4444';

          ctx.strokeStyle = color;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(cx, priceToY(high));
          ctx.lineTo(cx, priceToY(low));
          ctx.stroke();

          ctx.fillStyle = color;
          const topY = Math.min(priceToY(open), priceToY(close));
          const h = Math.max(2.5, Math.abs(priceToY(close) - priceToY(open)));
          ctx.fillRect(cx - 3.5, topY, 7, h);
        }
      }

      // 4. Optional Moving Average (MA-14)
      if (appState.showMA) {
        ctx.beginPath();
        ticks.forEach((t, i) => {
          let sum = 0;
          let count = 0;
          for (let k = Math.max(0, i - 13); k <= i; k++) {
            sum += ticks[k].price;
            count++;
          }
          const x = leftMargin + i * stepX;
          const y = priceToY(sum / count);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }

      // 5. Peak & Trough Price Pills
      const peakX = Math.min(width - 90, Math.max(40, leftMargin + maxIdx * stepX));
      drawDarkPriceTag(ctx, maxP.toFixed(asset.decimals), peakX, Math.max(18, priceToY(maxP) - 14));

      const troughX = Math.min(width - 90, Math.max(40, leftMargin + minIdx * stepX));
      drawDarkPriceTag(ctx, minP.toFixed(asset.decimals), troughX, Math.min(height - 16, priceToY(minP) + 14));

      // 6. Active Trade Entry Markers, Strike Lines & 2-Decimal Live Badges (e.g., ১.০০ মৌ-ফোঁটা & ১.৭৪ মৌ-ফোঁটা)
      const now = Date.now();
      assetTrades.forEach((tr, idx) => {
        const strikeY = priceToY(tr.entryPrice);
        const isWinning = tr.side === 'BUY' ? asset.price > tr.entryPrice : asset.price < tr.entryPrice;
        const badgeColor = isWinning ? '#10b981' : '#ef4444';
        const potentialReturn = tr.amount + (tr.amount * tr.payout) / 100;

        const elapsed = now - tr.openTime;
        const progress = Math.min(1, elapsed / (tr.durationSec * 1000));
        const markerX = Math.max(leftMargin + 20, liveHeadX - (1 - progress) * 45);

        // Horizontal Strike Line
        ctx.strokeStyle = badgeColor;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(markerX, strikeY);
        ctx.lineTo(expiryLineX, strikeY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Entry Circle with Up/Down Arrow
        ctx.fillStyle = badgeColor;
        ctx.beginPath();
        ctx.arc(markerX, strikeY, 7, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        if (tr.side === 'BUY') {
          ctx.moveTo(markerX - 3, strikeY + 1.5);
          ctx.lineTo(markerX, strikeY - 2);
          ctx.lineTo(markerX + 3, strikeY + 1.5);
        } else {
          ctx.moveTo(markerX - 3, strikeY - 1.5);
          ctx.lineTo(markerX, strikeY + 2);
          ctx.lineTo(markerX + 3, strikeY - 1.5);
        }
        ctx.stroke();

        // Floating Investment Pill Badge (2 decimals, e.g. "১.০০ মৌ-ফোঁটা")
        const pillText = formatBDTCompact(tr.amount);
        ctx.font = 'bold 11px Inter, Hind Siliguri, sans-serif';
        const tw = ctx.measureText(pillText).width + 14;
        const pillY = tr.side === 'BUY' ? strikeY - 26 : strikeY + 10;

        ctx.fillStyle = badgeColor;
        ctx.beginPath();
        ctx.roundRect(markerX - tw / 2, pillY, tw, 18, 6);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.fillText(pillText, markerX, pillY + 13);

        // Live Potential Payout Label (2 decimals, e.g. "১.৭৪ মৌ-ফোঁটা")
        const payoutStr = formatBDTCompact(potentialReturn);
        ctx.font = 'bold 12px Inter, Hind Siliguri, sans-serif';
        ctx.fillStyle = badgeColor;
        ctx.textAlign = 'left';
        ctx.fillText(payoutStr, 92, strikeY - 6 - idx * 14);
      });

      // 6b. কমলা ক্লোজ-লাইনের মাথায় বাকি সময়
      if (assetTrades.length) {
        const nearest = assetTrades.reduce((a, b) => (a.expiryTime <= b.expiryTime ? a : b));
        const rem = Math.max(0, Math.ceil((nearest.expiryTime - now) / 1000));
        const txt = formatTimerHHMMSS(rem).slice(3);
        ctx.font = 'bold 12px monospace';
        const w = ctx.measureText(txt).width + 14;
        const bx = Math.min(width - w - 4, Math.max(4, expiryLineX - w / 2));
        ctx.fillStyle = 'rgba(245, 158, 11, 0.95)';
        ctx.beginPath();
        ctx.roundRect(bx, 6, w, 20, 6);
        ctx.fill();
        ctx.fillStyle = '#0b1120';
        ctx.textAlign = 'center';
        ctx.fillText(txt, bx + w / 2, 20);
      }

      // 7. Current Live Price Line & Left Blue Pill Badge
      const curY = priceToY(asset.price);
      ctx.strokeStyle = 'rgba(29, 155, 240, 0.75)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, curY);
      ctx.lineTo(width, curY);
      ctx.stroke();

      ctx.fillStyle = 'rgba(29, 155, 240, 0.35)';
      ctx.beginPath();
      ctx.arc(liveHeadX, curY, 9, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(liveHeadX, curY, 4, 0, Math.PI * 2);
      ctx.fill();

      const curPriceStr = asset.price.toFixed(asset.decimals);
      ctx.font = 'bold 12px "JetBrains Mono", monospace';
      const boxW = ctx.measureText(curPriceStr).width + 18;
      const boxH = 24;
      const clampedY = Math.max(boxH / 2 + 4, Math.min(height - boxH / 2 - 4, curY));

      ctx.fillStyle = '#1d9bf0';
      ctx.beginPath();
      ctx.roundRect(8, clampedY - boxH / 2, boxW, boxH, 12);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(curPriceStr, 8 + boxW / 2, clampedY + 4);
      ctx.textAlign = 'left';
    }

    function drawDarkPriceTag(ctx, text, centerX, centerY) {
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const w = ctx.measureText(text).width + 12;
      const h = 17;
      ctx.fillStyle = 'rgba(22, 31, 51, 0.92)';
      ctx.strokeStyle = 'rgba(36, 48, 74, 0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(centerX - w / 2, centerY - h / 2, w, h, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#cbd5e1';
      ctx.textAlign = 'center';
      ctx.fillText(text, centerX, centerY + 3.5);
      ctx.textAlign = 'left';
    }

    // ------------------------------------------------------------------
    // 7. SLIDE-OVER DRAWER: WALLET, HISTORY, KYC & MASTER ADMIN
    // ------------------------------------------------------------------
    function openDrawer(tab = 'wallet') {
      document.getElementById('drawerBackdrop').classList.remove('hidden');
      document.getElementById('sideDrawer').classList.remove('hidden');
      switchDrawerTab(tab);
    }

    function closeDrawer() {
      document.getElementById('drawerBackdrop').classList.add('hidden');
      document.getElementById('sideDrawer').classList.add('hidden');
    }

    function switchDrawerTab(tab) {
      document.querySelectorAll('.drawer-tab').forEach(btn => {
        if (btn.dataset.dtab === tab) {
          btn.className = 'drawer-tab py-1.5 rounded-lg text-[11px] font-bold bg-eo-gold text-slate-950';
        } else {
          btn.className = 'drawer-tab py-1.5 rounded-lg text-[11px] font-bold text-slate-400 hover:text-white';
        }
      });

      ['wallet', 'history', 'kyc'].forEach(v => {
        document.getElementById(`drawerView-${v}`).classList.toggle('hidden', v !== tab);
      });

      if (tab === 'history') {
        updateActiveTradesUI();
        renderCompletedHistory();
      }
    }

    function selectWalletMethod(method) {
      document.getElementById('walletMethodInput').value = method;
      document.querySelectorAll('.w-method-btn').forEach(btn => {
        const active = btn.textContent.trim() === method;
        btn.className = active
          ? 'w-method-btn py-1.5 rounded-lg text-xs font-bold border border-eo-gold bg-eo-gold/15 text-eo-gold'
          : 'w-method-btn py-1.5 rounded-lg text-xs font-bold border border-eo-border text-slate-400';
      });
    }

    function submitDeposit(e) {
      e.preventDefault();
      const amt = parseFloat(document.getElementById('depositAmtInput').value) || 0;
      const method = document.getElementById('walletMethodInput').value;
      if (amt < 20) {
        showBanner('সর্বনিম্ন ডিপোজিট ২০.০০ মৌ-ফোঁটা হতে হবে', 'loss');
        return;
      }
      appState.realBalance = Math.round((appState.realBalance + amt) * 100) / 100;
      appState.mode = 'REAL';
      updateBalanceUI();
      document.getElementById('depositAmtInput').value = '';
      closeDrawer();
      showBanner(`${method} থেকে ${formatBDTCompact(amt)} ডিপোজিট সফল হয়েছে!`, 'win');
    }

    function submitWithdraw(e) {
      e.preventDefault();
      const amt = parseFloat(document.getElementById('withdrawAmtInput').value) || 0;
      if (amt < 1000) {
        showBanner('সর্বনিম্ন উইথড্র ১,০০০.০০ মৌ-ফোঁটা হতে হবে', 'loss');
        return;
      }
      if (amt > appState.realBalance) {
        showBanner('রিয়েল অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স নেই!', 'loss');
        return;
      }
      appState.realBalance = Math.round((appState.realBalance - amt) * 100) / 100;
      updateBalanceUI();
      document.getElementById('withdrawAmtInput').value = '';
      document.getElementById('withdrawPhoneInput').value = '';
      closeDrawer();
      showBanner(`${formatBDTCompact(amt)} উইথড্র রিকোয়েস্ট গৃহীত হয়েছে!`, 'info');
    }

    function resetDemoBalance() {
      appState.demoBalance = 50000.00;
      appState.mode = 'DEMO';
      updateBalanceUI();
      showBanner('ডেমো ব্যালেন্স ৫০,০০০.০০ মৌ-ফোঁটা রিফিল করা হয়েছে', 'info');
    }

    function submitKycForm(e) {
      e.preventDefault();
      const badge = document.getElementById('kycStatusBadge');
      badge.textContent = 'যাচাইকৃত (Verified)';
      badge.className = 'px-2 py-0.5 rounded-full text-[10px] font-bold bg-eo-green/20 text-eo-green';
      showBanner('আপনার KYC তথ্য সফলভাবে যাচাই করা হয়েছে!', 'win');
    }

    function renderCompletedHistory() {
      const container = document.getElementById('completedHistoryList');
      document.getElementById('historyTotalCount').textContent = `${toBanglaDigits(appState.completedTrades.length)}টি ট্রেড`;

      container.innerHTML = appState.completedTrades.map(tr => `
        <div class="p-2.5 rounded-xl bg-eo-card border border-eo-border flex items-center justify-between text-xs">
          <div>
            <div class="flex items-center gap-1.5">
              <span class="font-num font-bold text-white">${tr.assetName}</span>
              <span class="text-[10px] font-bold px-1.5 py-0.2 rounded ${tr.side === 'BUY' ? 'bg-eo-green/20 text-eo-green' : 'bg-eo-red/20 text-eo-red'}">${tr.side}</span>
              <span class="text-[10px] text-slate-400 font-mono">${tr.time}</span>
            </div>
            <div class="text-[10px] text-slate-400 font-mono mt-0.5">
              বিনিয়োগ: ${formatBDTCompact(tr.amount)} • ${tr.entry.toFixed(4)} → ${tr.exit.toFixed(4)}
            </div>
          </div>
          <div class="text-right font-num">
            <div class="font-bold ${tr.won ? 'text-eo-green' : 'text-eo-red'}">
              ${tr.won ? `+${formatBDTCompact(tr.profit)}` : `-${formatBDTCompact(tr.amount)}`}
            </div>
            <span class="text-[10px] text-slate-400">${tr.won ? `মোট ${formatBDTCompact(tr.totalReturn)}` : 'পরাজয়'}</span>
          </div>
        </div>
      `).join('');
    }

    // ------------------------------------------------------------------
    // 8. REAL-TIME TICK GENERATOR & CLOCK LOOP
    // ------------------------------------------------------------------
    function tickMarketEngine() {
      const now = Date.now();

      if (appState.live) {
        // লাইভ মোড: দাম বানানো হয় না; সার্ভারের আসল দাম চার্টে যায়, নিষ্পত্তি সার্ভারে হয়
        appState.assets.forEach(asset => {
          const list = appState.tickHistory[asset.id];
          if (list && asset.price > 0) {
            list.push({ price: asset.price, time: now });
            if (list.length > appState.maxTicks) list.shift();
          }
        });
      } else {
        appState.assets.forEach(asset => {
          const rand = (Math.random() - 0.5) * asset.step * 2;
          asset.price = Math.max(asset.step * 10, asset.price + rand);
          const list = appState.tickHistory[asset.id];
          if (list) {
            list.push({ price: asset.price, time: now });
            if (list.length > appState.maxTicks) list.shift();
          }
        });
        checkAndSettleTrades(now);
      }

      if (!document.getElementById('activeTradesPopup').classList.contains('hidden')) {
        updateActiveTradesUI();
      }
    }

    function updateFooterClocks() {
      const now = new Date();
      const durSec = durationSteps[appState.durationIndex];
      const leftDate = new Date(now.getTime() - 7 * 60000);
      const expDate = new Date(now.getTime() + durSec * 1000);

      const fmtTime = bdHM;
      const fmtFull = (d) => { const t = bdParts(d); return `${toBanglaDigits(t.h)}:${toBanglaDigits(t.m)}:${toBanglaDigits(t.s)}`; };

      const MON = ['জানু','ফেব্রু','মার্চ','এপ্রিল','মে','জুন','জুলাই','আগস্ট','সেপ্টে','অক্টো','নভে','ডিসে'];
      const dTxt = (d) => { const t = bdParts(d); return `${toBanglaDigits(t.day)} ${MON[t.mon]}`; };
      document.getElementById('footerLeftTime').textContent = `${dTxt(leftDate)} ${fmtTime(leftDate)}`;
      document.getElementById('footerCenterClock').textContent = fmtFull(now);
      document.getElementById('footerRightExpiry').textContent = `${dTxt(expDate)} ${fmtTime(expDate)}`;
    }

    function animationLoop() {
      renderLiveChart();
      requestAnimationFrame(animationLoop);
    }

    // ------------------------------------------------------------------
    // 9. BOOTSTRAP ON WINDOW LOAD
    // ------------------------------------------------------------------
    window.addEventListener('resize', resizeChartCanvas);

    window.onload = function () {
      seedInitialTicks();
      updateBalanceUI();
      updatePayoutAndInvestmentUI();
      adjustDuration(0);
      updateFooterClocks();
      resizeChartCanvas();

      appState.tickTimerId = setInterval(tickMarketEngine, appState.tickIntervalMs);
      setInterval(updateFooterClocks, 1000);
      setInterval(updateCountdownUI, 250);

      animationLoop();
    };
  
    // ------------------------------------------------------------------
    // USER CODE, GOOGLE LOGIN (DEMO) & USER-TO-USER TRANSFER
    // ------------------------------------------------------------------
    const DEMO_DIRECTORY = {
      'MT20481937': 'সুমি আক্তার',
      'MT30572846': 'জাহিদ হাসান',
      'MT40693751': 'নাসরিন বেগম'
    };
    appState.me = { code: null, name: null, email: null };
    appState.ledger = []; // append-only: entries are never edited or deleted

    function genUserCode() {
      let c = null;
      try { c = localStorage.getItem('mou_user_code'); } catch (e) {}
      if (!c) {
        c = 'MT' + String(Math.floor(10000000 + Math.random() * 89999999));
        try { localStorage.setItem('mou_user_code', c); } catch (e) {}
      }
      return c;
    }

    function googleLoginDemo() {
      appState.me = { code: genUserCode(), name: 'ডেমো ইউজার', email: 'demo.user@gmail.com' };
      try { localStorage.setItem('mou_auto_login', '1'); } catch (e) {}
      document.getElementById('loginOverlay').classList.add('hidden');
      document.getElementById('myUserCode').textContent = appState.me.code;
      document.getElementById('myUserName').textContent = appState.me.name + ' • ' + appState.me.email;
    }

    // লাইভ মোডে live.js এটি বদলে দেয়
    function logout() {
      try { localStorage.removeItem('mou_auto_login'); } catch (e) {}
      location.reload();
    }

    // ডেমো মোড: আগে লগইন করা থাকলে সরাসরি ভেতরে (লাইভ মোডে Firebase সেশন দেখে live.js)
    window.addEventListener('load', () => {
      const cfg = window.MOU_FIREBASE_CONFIG;
      if (cfg && cfg.apiKey) return;
      let saved = null;
      try { saved = localStorage.getItem('mou_auto_login'); } catch (e) {}
      if (saved === '1') googleLoginDemo();
    });

    function copyMyCode() {
      const c = appState.me.code;
      if (!c) return;
      if (navigator.clipboard) navigator.clipboard.writeText(c).catch(() => {});
      showBanner('ইউজার কোড কপি হয়েছে: ' + c, 'info');
    }

    function maskName(n) { return n.slice(0, 2) + '•••'; }

    function previewRecipient() {
      const code = document.getElementById('transferCodeInput').value.trim().toUpperCase();
      const el = document.getElementById('recipientPreview');
      if (!code) { el.textContent = ''; return; }
      if (code === appState.me.code) { el.textContent = 'নিজের কোডে ট্রান্সফার করা যাবে না'; el.className = 'text-[11px] text-eo-red min-h-[16px]'; return; }
      const nm = DEMO_DIRECTORY[code];
      if (nm) { el.textContent = 'প্রাপক: ' + maskName(nm); el.className = 'text-[11px] text-eo-green min-h-[16px]'; }
      else { el.textContent = 'এই কোডে কোনো ইউজার পাওয়া যায়নি'; el.className = 'text-[11px] text-eo-red min-h-[16px]'; }
    }

    function submitTransfer(e) {
      e.preventDefault();
      const code = document.getElementById('transferCodeInput').value.trim().toUpperCase();
      const amt = Math.round((parseFloat(document.getElementById('transferAmtInput').value) || 0) * 100) / 100;
      if (code === appState.me.code) { showBanner('নিজের কোডে ট্রান্সফার করা যাবে না', 'loss'); return; }
      const nm = DEMO_DIRECTORY[code];
      if (!nm) { showBanner('প্রাপকের কোড সঠিক নয়', 'loss'); return; }
      if (amt < 10 || amt > 5000) { showBanner('ট্রান্সফার ১০ মৌ-ফোঁটা থেকে ৫,০০০ মৌ-ফোঁটা এর মধ্যে হতে হবে', 'loss'); return; }
      if (amt > appState.realBalance) { showBanner('রিয়েল অ্যাকাউন্টে পর্যাপ্ত ব্যালেন্স নেই!', 'loss'); return; }
      if (!confirm(toBanglaDigits(amt.toFixed(2)) + ' মৌ-ফোঁটা পাঠাবেন ' + maskName(nm) + ' (' + code + ') কে?\nট্রান্সফার ফেরতযোগ্য নয়।')) return;
      appState.realBalance = Math.round((appState.realBalance - amt) * 100) / 100;
      appState.ledger.unshift({ t: new Date().toLocaleTimeString('bn-BD', { timeZone: 'Asia/Dhaka' }), to: code, amt: amt, id: 'TR-' + Date.now().toString().slice(-6) });
      updateBalanceUI();
      renderTransferLedger();
      document.getElementById('transferCodeInput').value = '';
      document.getElementById('transferAmtInput').value = '';
      document.getElementById('recipientPreview').textContent = '';
      showBanner(formatBDTCompact(amt) + ' ট্রান্সফার সফল (' + code + ')', 'win');
    }

    function renderTransferLedger() {
      const el = document.getElementById('transferLedger');
      if (!appState.ledger.length) { el.innerHTML = ''; return; }
      el.innerHTML = '<div class="text-[10px] text-slate-400 pt-1">সাম্প্রতিক ট্রান্সফার</div>' + appState.ledger.slice(0, 5).map(l =>
        '<div class="flex justify-between text-[11px] text-slate-300 border-t border-eo-border pt-1"><span>' + l.id + ' → ' + l.to + '</span><span class="font-num text-eo-red">-' + formatBDTCompact(l.amt) + '</span></div>'
      ).join('');
    }
  
    // ------------------------------------------------------------------
    // QR: SHOW MY CODE & SCAN RECIPIENT CODE
    // ------------------------------------------------------------------
    function parseQr(t) {
      const m = String(t).trim().toUpperCase().match(/^(?:MOUTRADE:)?(MT\d{8})$/);
      return m ? m[1] : null;
    }

    function showMyQR() {
      const c = appState.me.code;
      if (!c) return;
      const box = document.getElementById('myQrBox');
      box.innerHTML = '';
      if (window.QRCode) {
        new QRCode(box, { text: 'MOUTRADE:' + c, width: 200, height: 200, colorDark: '#000000', colorLight: '#ffffff' });
      } else {
        box.textContent = 'QR লাইব্রেরি লোড হয়নি (ইন্টারনেট দরকার)';
      }
      document.getElementById('myQrCodeText').textContent = c;
      document.getElementById('myQrModal').classList.remove('hidden');
    }
    function closeMyQR() { document.getElementById('myQrModal').classList.add('hidden'); }

    let scanStream = null, scanActive = false, qrDetector = null;

    function setScanMsg(m) { document.getElementById('scanMsg').textContent = m; }

    function applyScannedCode(raw) {
      const c = parseQr(raw);
      if (!c) return false;
      document.getElementById('transferCodeInput').value = c;
      previewRecipient();
      showBanner('QR থেকে প্রাপকের কোড বসেছে: ' + c, 'info');
      return true;
    }

    async function startScan() {
      document.getElementById('scanModal').classList.remove('hidden');
      setScanMsg('ক্যামেরা চালু হচ্ছে...');
      try {
        scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      } catch (e) {
        setScanMsg('ক্যামেরা চালু করা যায়নি। অনুমতি দিন, অথবা "ছবি থেকে QR পড়ুন" ব্যবহার করুন।');
        return;
      }
      const v = document.getElementById('scanVideo');
      v.srcObject = scanStream;
      await v.play();
      if ('BarcodeDetector' in window) {
        try { qrDetector = new BarcodeDetector({ formats: ['qr_code'] }); } catch (e) { qrDetector = null; }
      }
      scanActive = true;
      setScanMsg('প্রাপকের QR ক্যামেরার সামনে ধরুন');
      scanTick();
    }

    async function scanTick() {
      if (!scanActive) return;
      const v = document.getElementById('scanVideo');
      if (v.readyState >= 2) {
        let text = null;
        try {
          if (qrDetector) {
            const r = await qrDetector.detect(v);
            if (r.length) text = r[0].rawValue;
          } else if (window.jsQR) {
            const cv = document.getElementById('scanCanvas');
            cv.width = v.videoWidth; cv.height = v.videoHeight;
            const ctx = cv.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(v, 0, 0, cv.width, cv.height);
            const img = ctx.getImageData(0, 0, cv.width, cv.height);
            const r = jsQR(img.data, img.width, img.height);
            if (r) text = r.data;
          }
        } catch (e) {}
        if (text) {
          if (applyScannedCode(text)) { stopScan(); return; }
          setScanMsg('এটি মৌ ট্রে এর QR নয়, আবার চেষ্টা করুন');
        }
      }
      requestAnimationFrame(scanTick);
    }

    function stopScan() {
      scanActive = false;
      if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
      document.getElementById('scanModal').classList.add('hidden');
    }

    async function scanFromImage(ev) {
      const f = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!f) return;
      try {
        const bmp = await createImageBitmap(f);
        let text = null;
        if ('BarcodeDetector' in window) {
          try { const r = await new BarcodeDetector({ formats: ['qr_code'] }).detect(bmp); if (r.length) text = r[0].rawValue; } catch (e) {}
        }
        if (!text && window.jsQR) {
          const cv = document.createElement('canvas');
          cv.width = bmp.width; cv.height = bmp.height;
          const ctx = cv.getContext('2d');
          ctx.drawImage(bmp, 0, 0);
          const img = ctx.getImageData(0, 0, cv.width, cv.height);
          const r = jsQR(img.data, img.width, img.height);
          if (r) text = r.data;
        }
        if (!text || !applyScannedCode(text)) showBanner('ছবিতে মৌ ট্রে এর QR পাওয়া যায়নি', 'loss');
      } catch (e) {
        showBanner('ছবিটি পড়া যায়নি', 'loss');
      }
    }
  


    // ------------------------------------------------------------------
    // নীতিমালা, সম্মতি ও বিরতির স্মরণ
    // ------------------------------------------------------------------
    function showPolicy() { document.getElementById('policyModal').classList.remove('hidden'); }
    function closePolicy() { document.getElementById('policyModal').classList.add('hidden'); }

    function startLogin() {
      if (!document.getElementById('policyAgree').checked) {
        showBanner('আগে নীতিমালায় সম্মতি দিন (টিক চিহ্ন দিন)', 'info');
        return;
      }
      window.googleLoginDemo(); // live.js থাকলে আসল Google লগইন, নইলে ডেমো লগইন
    }

    // প্রতি ৩০ মিনিটে বিরতির স্মরণ
    setInterval(() => {
      showBanner('আপনি অনেকক্ষণ ধরে খেলছেন। কিছুক্ষণ বিরতি নিন, এটি শুধু বিনোদনের ডেমো।', 'info');
    }, 30 * 60 * 1000);


    // ------------------------------------------------------------------
    // অ্যাডমিনের কাছে মৌ-ফোঁটা চাওয়া/ফেরত দেওয়া — লাইভ মোডে live.js এগুলো বদলে দেয়
    // ------------------------------------------------------------------
    function previewAdmin() { /* live.js */ }
    function submitPointRequest() { showBanner('এই সুবিধা লাইভ ডেমো মোডে (ব্যাকএন্ড সংযুক্ত থাকলে) চলে', 'info'); }
