/* functions/hb-note.js — 🐝 HoneyBeeNote অর্ডারের পুশ নোটিফিকেশন
   নতুন, আলাদা ফাইল। আপনার আগের কোনো ফাংশনে হাত দেয় না।
   কখন পাঠায় (দোকানের সব ফোনে — মালিক + স্টাফ):
     ১) কাস্টমার নতুন অর্ডার দিলে
     ২) কাস্টমার দাম দেখে "রাজি" হলে  → এখন কুইক সেল করা যাবে
     ৩) কাস্টমার অর্ডার বাতিল করলে
   নোটিফিকেশনে চাপলে POS খুলে সরাসরি "HoneyBeeNote অর্ডার" পাতা খোলে (?open=noteorders)।

   🧹 পরিষ্কার: ৩০ দিনের বেশি পুরনো অর্ডার প্রতি রাতে মুছে যায় (আপনার বিদ্যমান রাতের ঘড়ি hbTickDaily-তেই চলে,
   নতুন ঘড়ি বা বাড়তি খরচ নেই)। শুধু noteOrders মোছে — আপনার বিক্রি/জমা/রিটার্নের আসল হিসাবে হাত দেয় না। */
module.exports = function ({ db, onDocumentWritten, onSchedule, getMessaging }) {
  const APP_LINK = "https://honeybeebazar.com/shop-ledger-app.html?open=noteorders";
  const DEAD = (e) => e && (e.code === "messaging/registration-token-not-registered" || e.code === "messaging/invalid-registration-token");

  // index.js-এর hbAndroid-এর একই নিয়ম (অ্যান্ড্রয়েডে জোরালো নোটিফিকেশন, একই channel)
  function androidShape(msg) {
    const d = msg.data || {};
    return Object.assign({}, msg, {
      android: {
        priority: "high",
        ttl: 3600 * 1000,
        notification: { title: d.title || "Honey Bee", body: d.body || "", channelId: d.ring ? "hb_ring_v1" : "hb_default", tag: d.tag || undefined },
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

      const ms = (t) => (t && t.toMillis ? t.toMillis() : 0);
      // ⏰ দোকান "মনে করান" চাপলে কাস্টমারের ফোনে পুশ
      if (before && ms(after.remindAt) > ms(before.remindAt)) {
        if (after.status === "quoted" && after.ptoken) {
          const d = { title: "⏰ দোকান আপনার উত্তরের অপেক্ষায়", body: what + " — দাম দেখে রাজি বা বাতিল করুন।", tag: "hbno-" + id + "-remind" };
          await getMessaging().send({
            token: after.ptoken, data: d, webpush: { headers: { Urgency: "high" } },
            android: { priority: "high", notification: { title: d.title, body: d.body, tag: d.tag, channelId: "hb_default" } },
          });
        }
        return;
      }

      if (before && ms(after.cmAt) > ms(before.cmAt)) { // নতুন মেসেজ: শুধু 🔔 Ring shop হলে পুশ
        const q = await event.data.after.ref.collection("msgs").orderBy("at", "desc").limit(1).get();
        const m = q.empty ? null : q.docs[0].data();
        if ((!after.seenAt || String(m && m.text).startsWith("📞")) && m && m.from === "c" && /^(🔔|📞)/u.test(String(m.text || ""))) {
          await pushToShop(after.shopId, Object.assign({}, base, {
            ring: "1", tag: "hbno-" + id + "-ring", title: m.text.startsWith("📞") ? "📞 কাস্টমার কল করছেন" : "🔔 কাস্টমার ডাকছেন", body: who + ": " + what,
          }));
        }
        return;
      }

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

  const KEEP_DAYS = 30;
  const noteOrdersCleanup = onSchedule("every 24 hours", async () => {
    const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000);
    let total = 0;
    for (let round = 0; round < 20; round++) { // এক রাতে সর্বোচ্চ ৮০০০টা; বাকিটা পরের রাতে
      const snap = await db.collection("noteOrders").where("createdAt", "<", cutoff).limit(400).get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      total += snap.size;
      if (snap.size < 400) break;
    }
    if (total) console.log(JSON.stringify({ event: "NOTE_ORDERS_CLEANED", deleted: total, olderThanDays: KEEP_DAYS }));
  });

  return { onNoteOrderNotify, noteOrdersCleanup };
};
