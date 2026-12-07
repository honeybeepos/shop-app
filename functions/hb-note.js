/* functions/hb-note.js — 🐝 HoneyBeeNote অর্ডারের পুশ নোটিফিকেশন
   নতুন, আলাদা ফাইল। আপনার আগের কোনো ফাংশনে হাত দেয় না।
   কখন পাঠায় (দোকানের সব ফোনে — মালিক + স্টাফ):
     ১) কাস্টমার নতুন অর্ডার দিলে
     ২) কাস্টমার দাম দেখে "রাজি" হলে  → এখন কুইক সেল করা যাবে
     ৩) কাস্টমার অর্ডার বাতিল করলে
   নোটিফিকেশনে চাপলে POS খুলে সরাসরি "HoneyBeeNote অর্ডার" পাতা খোলে (?open=noteorders)। */
module.exports = function ({ db, onDocumentWritten, getMessaging }) {
  const APP_LINK = "https://honeybeebazar.com/shop-ledger-app.html?open=noteorders";
  const DEAD = (e) => e && (e.code === "messaging/registration-token-not-registered" || e.code === "messaging/invalid-registration-token");

  // index.js-এর hbAndroid-এর একই নিয়ম (অ্যান্ড্রয়েডে জোরালো নোটিফিকেশন, একই channel)
  function androidShape(msg) {
    const d = msg.data || {};
    return Object.assign({}, msg, {
      android: {
        priority: "high",
        ttl: 3600 * 1000,
        notification: { title: d.title || "Honey Bee", body: d.body || "", channelId: "hb_default", tag: d.tag || undefined },
      },
    });
  }

  // shops/{shopId}/pushTokens/{uid} — আপনার আগের পুশের একই টোকেন-তালিকা
  async function pushToShop(shopId, data) {
    const snap = await db.collection("shops").doc(shopId).collection("pushTokens").get();
    const docs = snap.docs.filter((d) => d.data() && d.data().token);
    if (!docs.length) return false;
    const strData = {};
    Object.keys(data).forEach((k) => { if (data[k] != null) strData[k] = String(data[k]); });
    const res = await getMessaging().sendEachForMulticast(androidShape({
      tokens: docs.map((d) => d.data().token),
      data: strData,
      webpush: { headers: { Urgency: "high" } },
    }));
    await Promise.all(res.responses.map((r, i) => (!r.success && DEAD(r.error)) ? docs[i].ref.delete().catch(() => {}) : null));
    return res.successCount > 0;
  }

  const clip = (s, n) => { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

  const onNoteOrderNotify = onDocumentWritten("noteOrders/{orderId}", async (event) => {
    try {
      const after = event.data.after.exists ? event.data.after.data() : null;
      if (!after || !after.shopId) return;
      const before = event.data.before.exists ? event.data.before.data() : null;
      const id = event.params.orderId;
      const who = clip(after.customerName || "একজন কাস্টমার", 40);
      const what = clip((after.text || "") + (Number(after.qty) > 1 ? " × " + after.qty : ""), 80);
      const base = { type: "hb-note-order", link: APP_LINK, orderId: id };

      if (!before && after.status === "new") {
        await pushToShop(after.shopId, Object.assign({}, base, {
          tag: "hbno-" + id, title: "🐝 নতুন HoneyBeeNote অর্ডার", body: who + ": " + what + " — দাম লিখে পাঠান।",
        }));
      } else if (before && before.status !== after.status && after.ack) { // ack থাকে শুধু কাস্টমারের নিজের সিদ্ধান্তে
        if (after.status === "accepted") {
          await pushToShop(after.shopId, Object.assign({}, base, {
            tag: "hbno-" + id + "-ok", title: "✅ কাস্টমার রাজি হয়েছেন", body: who + ": " + what + " — এখন কুইক সেল করুন।",
          }));
        } else if (after.status === "cancelled") {
          await pushToShop(after.shopId, Object.assign({}, base, {
            tag: "hbno-" + id + "-no", title: "🚫 কাস্টমার অর্ডার বাতিল করেছেন", body: who + ": " + what,
          }));
        }
      }
    } catch (e) {
      console.error("onNoteOrderNotify ব্যর্থ:", e);
    }
  });

  return { onNoteOrderNotify };
};
