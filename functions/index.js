/* ============================================================
   functions/index.js
   এই ফাইলে এখন তিনটা সিস্টেম আছে:

   ১. পুরনো সিস্টেম (legacy): দোকান "ডেলিভারি ম্যান কে ডাকুন" চাপলে
      shops/{shopId}/deliveryDevices-এ রেজিস্টার্ড ডিভাইসে (পুরনো
      delivery-man-app.html, শপ-কোড দিয়ে কানেক্ট করা) পুশ নোটিফিকেশন
      পাঠানো হয়। যেসব দোকান এখনো Agent/Rider সিস্টেমে যুক্ত হয়নি,
      তাদের জন্য এটা এখনো কাজ করবে। — অপরিবর্তিত।

   ২. Honey Bee Delivery App (deliveryCalls-ভিত্তিক, পুরনো ম্যানুয়াল
      "ডেলিভারি ম্যান কে ডাকুন" কল থেকে) — Agent-নিবন্ধিত রাইডারদের
      মধ্যে সবচেয়ে কাছের অনলাইন রাইডারকে খুঁজে একটা "অফার"
      (deliveryOffers) তৈরি করা হয়। — অপরিবর্তিত (dispatchToNearestRider)।

   ৩. 🆕 Bazar Order Auto-Dispatch (orderRequests-ভিত্তিক) — Bazar-এর
      Cart-checkout থেকে আসা আসল কাস্টমার-অর্ডারের জন্য। দোকানদার
      "✅ গ্রহণ করুন" চাপলে (status: pending→preparing) স্বয়ংক্রিয়ভাবে
      Market-priority + Route-batching + Road-distance দিয়ে সবচেয়ে
      উপযুক্ত ডেলিভারি-ডিউটিতে-থাকা রাইডার খুঁজে অফার পাঠানো হয়,
      ৬০ সেকেন্ডে সাড়া না পেলে পরের জনকে। সিস্টেম ২-এর deliveryOffers
      কালেকশনই পুনর্ব্যবহার করা হয় (callId-এর বদলে orderId দিয়ে),
      দুটো সিস্টেম একই কালেকশনে সহাবস্থান করে কিন্তু একে অপরকে
      প্রভাবিত করে না (orderId vs callId দিয়ে আলাদা করা হয়)।

   ডিপ্লয় করতে হবে — চ্যাট থেকে এটা সরাসরি Firebase-এ বসানো যায় না।
   DEPLOY-README.md ফাইলে ধাপে ধাপে নির্দেশনা আছে।
   ============================================================ */

const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require("firebase-functions/v2/firestore");
const { onSchedule: onScheduleReal } = require("firebase-functions/v2/scheduler");
/* ⏱️ ঘড়ি একত্র (২৬ অক্টোবর ২০২৬) — আগে ১৩টা আলাদা ঘড়ি-চালিত কাজ ছিল, আর Google প্রতি
   একাউন্টে মাত্র ৩টা ফ্রি দেয় (তারপর প্রতিটা মাসে $০.১০)। এখন কোডে আগের মতোই
   onSchedule("every N minutes", কাজ) লেখা থাকে, কিন্তু এটা আসল ঘড়ি বানায় না —
   শুধু কাজটা তালিকায় তোলে। ফাইলের শেষে মাত্র ২টা আসল ঘড়ি (hbTickMinute আর
   hbTickDaily) সময় দেখে যার পালা তাকে চালায়। নতুন কাজ যোগ করলেও ঘড়ি বাড়ে না। */
const __HB_JOBS = [];
function onSchedule(spec, fn) {
  const s = typeof spec === "string" ? spec : (spec && spec.schedule) || "";
  const m = /every\s+(\d+)\s+(minute|minutes|hour|hours)/i.exec(s);
  const every = m ? (/hour/i.test(m[2]) ? Number(m[1]) * 60 : Number(m[1])) : 1440;
  const job = { __hbJob: true, every, fn, name: "job" + __HB_JOBS.length };
  __HB_JOBS.push(job);
  return job;
}
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
// 🔔 অ্যান্ড্রয়েড অ্যাপ বন্ধ থাকলেও পুশ দেখানোর জন্য — সব send-এ android ব্লক জুড়ে দেয়
function hbAndroid(m) {
  if (!m || m.android) return m;
  const d = m.data || {};
  const n = m.notification || {};
  return Object.assign({}, m, {
    android: {
      priority: "high",
      ttl: 3600 * 1000,
      notification: {
        title: n.title || d.title || "Honey Bee",
        body: n.body || d.body || "",
        channelId: "hb_default",
        tag: d.tag || undefined,
      },
    },
  });
}
function hbMessaging() {
  const m = getMessaging();
  return {
    send: (msg, dry) => m.send(hbAndroid(msg), dry),
    sendEachForMulticast: (msg, dry) => m.sendEachForMulticast(hbAndroid(msg), dry),
  };
}
const { getAuth } = require("firebase-admin/auth");
const { getStorage } = require("firebase-admin/storage"); // 🖼️ Step 6 — orphan image cleanup-এর জন্য

initializeApp();
const db = getFirestore();

// 🌐 GitHub Pages-এর আসল ডোমেইন — আগে এখানে "YOUR-DOMAIN-HERE" প্লেসহোল্ডার
// ছিল, কখনো বসানো হয়নি। delivery-man-app.html এখন আর আলাদা অ্যাপ না
// (Rider Mode হিসেবে shop-ledger-app.html-এ একীভূত), তাই লিংকও সেভাবে ঠিক করা হলো।
const APP_DOMAIN = "https://honeybeebazar.com"; // ✅ কাস্টম ডোমেইন (CNAME ফাইলে নিশ্চিত করা) — GitHub-এর ডিফল্ট subdomain-এর বদলে
const RIDER_MODE_URL = `${APP_DOMAIN}/shop-ledger-app.html`;
const BAZAR_APP_URL = `${APP_DOMAIN}/honey-bee-bazar.html`; // 🔔 Honey Messenger নোটিফিকেশনে ট্যাপ করলে এখানে যাবে

// 🔑 Google Maps API key — এটা কোডে সরাসরি লেখা নেই, Firebase Secrets Manager-এ
// রাখা হয় (`firebase functions:secrets:set GOOGLE_MAPS_API_KEY`), তাই এটা
// কখনো GitHub রিপোতে (পাবলিক হলেও) প্রকাশ পায় না — শুধু সার্ভার-সাইড এই
// ফাংশনগুলোর ভেতরেই ব্যবহার হয়, ক্লায়েন্ট/HTML-এ কখনো পাঠানো হয় না।
const googleMapsApiKey = defineSecret("GOOGLE_MAPS_API_KEY");

// 🔑 Gemini API key — একই নীতিতে Secrets Manager-এ (কখনো কোডে/ক্লায়েন্টে না)।
// সেট করতে: firebase functions:secrets:set GEMINI_API_KEY
const geminiApiKey = defineSecret("GEMINI_API_KEY");

// 🔑 ✈️ AviationStack API key — একই নীতিতে Secrets Manager-এ, কখনো
// Android/HTML ক্লায়েন্টে থাকবে না (APK/সোর্স ইন্সপেক্ট করলেও বের হবে না)।
// সেট করতে: firebase functions:secrets:set AVIATIONSTACK_API_KEY
const aviationstackApiKey = defineSecret("AVIATIONSTACK_API_KEY");

// 🕉️ পঞ্জিকার জন্য কোনো API key লাগে না — তিথি/নক্ষত্র/যোগ/করণ/সূর্যোদয়/
// সূর্যাস্ত/রাহুকাল সবই জ্যোতির্বৈজ্ঞানিক গণিত দিয়ে নিচেই হিসাব হয় (আগে
// Vedika API ব্যবহারের পরিকল্পনা ছিল, কিন্তু ওদের ফ্রি প্ল্যানে আসল ডেটা
// আসে না আর পেইড প্ল্যানে মাসিক খরচ — গণিতে একই ফল বিনামূল্যে পাওয়া যায়
// বলে নির্ভরতাটা বাদ দেওয়া হয়েছে)।

const OFFER_TIMEOUT_SECONDS = 40; // ⏱️ প্রতি রাইডার ৪০ সেকেন্ড (অক্টোবর ২০২৬ — আগে ৬০)
const MAX_RIDERS_PER_ORDER = 5;  // 🔁 এক অর্ডার সর্বোচ্চ ৫ জন রাইডারের কাছে, এক এক করে
// রাইডার/এজেন্ট/হানি-বি — আয়ের ভাগ (Phase 5 ব্লুপ্রিন্ট অনুযায়ী: ৭০/২০/১০)
const RIDER_SHARE = 0.7; // ডিফল্ট (৩০% কমিশন) — আসল হার এখন সুপার এডমিন/এজেন্ট প্যানেল থেকে বদলায়, নিচের riderShareFor দেখুন
/* 🛵 রাইডারের ভাগ কত — কমিশন বন্ধ থাকলে ১ (পুরোটা রাইডারের)।
   ক্রম: সুপার এডমিনের মূল সুইচ (platformSettings/riderCommission) বন্ধ → কোথাও কমিশন নেই;
         নইলে বাজারের নিজস্ব সেটিং (deliveryPricing/{বাজার}.commission) → না থাকলে সুপার এডমিনের ডিফল্ট % → না থাকলে ৩০%। */
async function riderShareFor(marketId) {
  try {
    const g = (await db.collection("platformSettings").doc("riderCommission").get()).data() || {};
    if (g.enabled === false) return 1;
    let pct = typeof g.percent === "number" ? g.percent : 30;
    if (marketId) {
      const m = (await db.collection("deliveryPricing").doc(marketId).get()).data() || {};
      const c = m.commission;
      if (c && c.enabled === false) return 1;
      if (c && typeof c.percent === "number") pct = c.percent;
    }
    pct = Math.max(0, Math.min(50, pct));
    return 1 - pct / 100;
  } catch (e) {
    console.warn(JSON.stringify({ event: "RIDER_COMMISSION_READ_FAILED", error: String(e && e.message || e) }));
    return RIDER_SHARE;
  }
}
// একজন রাইডারকে একসাথে সর্বোচ্চ কতগুলো চলমান (shipped) অর্ডার দেওয়া যাবে —
// Route Batching-এ "unlimited order assign করা যাবে না" শর্ত রক্ষা করতে
const MAX_CONCURRENT_ORDERS_PER_RIDER = 4;

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// 📏 Google Distance Matrix API দিয়ে আসল রোড-ডিস্ট্যান্স/সময় বের করা —
// প্রতিটা (origin, destination) জোড়া প্রায় ১০০ মিটার নির্ভুলতায় রাউন্ড করে
// Firestore-এ ২ ঘণ্টার জন্য ক্যাশ করা হয়। API কল ব্যর্থ হলে সরলরেখার
// (Haversine) দূরত্বে নিরাপদে ফলব্যাক করে।
// ttlMs: ক্যাশ কতক্ষণ চলবে। রাইডারের লাইভ অবস্থানের জন্য ২ ঘণ্টা (ডিফল্ট),
// দোকান→ক্রেতার ডেলিভারি চার্জের জন্য ৩০ দিন (রাস্তা রোজ বদলায় না)।
async function getRoadDistanceKm(originLat, originLng, destLat, destLng, ttlMs) {
  const cacheKey = `${originLat.toFixed(3)}_${originLng.toFixed(3)}_${destLat.toFixed(3)}_${destLng.toFixed(3)}`;
  const cacheRef = db.collection("distanceCache").doc(cacheKey);
  const twoHoursAgoMs = Date.now() - (ttlMs || 2 * 60 * 60 * 1000);

  try {
    const cacheDoc = await cacheRef.get();
    if (cacheDoc.exists) {
      const data = cacheDoc.data();
      if (data.cachedAt && data.cachedAt.toMillis() > twoHoursAgoMs) {
        return { distanceKm: data.distanceKm, durationMin: data.durationMin, source: "cache" };
      }
    }
  } catch (e) { /* ক্যাশ পড়তে না পারলেও সমস্যা নেই, নতুন করে চাইবে */ }

  const apiKey = googleMapsApiKey.value();
  if (apiKey) {
    // 🆕 আগে নতুন Routes API (Distance Matrix পুরনো/Legacy — নতুন প্রজেক্টে চালুই করা যায় না)
    try {
      const rres = await fetch("https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": "originIndex,destinationIndex,distanceMeters,duration,condition" },
        body: JSON.stringify({
          origins: [{ waypoint: { location: { latLng: { latitude: originLat, longitude: originLng } } } }],
          destinations: [{ waypoint: { location: { latLng: { latitude: destLat, longitude: destLng } } } }],
          travelMode: "DRIVE",
        }),
      });
      const rdata = await rres.json();
      const el = Array.isArray(rdata) ? rdata[0] : null;
      if (el && el.distanceMeters != null && (!el.condition || el.condition === "ROUTE_EXISTS")) {
        const distanceKm = el.distanceMeters / 1000;
        const durationMin = el.duration ? parseFloat(String(el.duration)) / 60 : null;
        await cacheRef.set({ distanceKm, durationMin, cachedAt: FieldValue.serverTimestamp() });
        return { distanceKm, durationMin, source: "google" };
      }
      console.warn("Routes API এরর রেসপন্স:", JSON.stringify(rdata).slice(0, 400));
    } catch (e) {
      console.warn("Routes API কল ব্যর্থ হয়েছে:", e);
    }
    try {
      const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${originLat},${originLng}&destinations=${destLat},${destLng}&mode=driving&key=${apiKey}`;
      const res = await fetch(url);
      const data = await res.json();
      const element = data.rows && data.rows[0] && data.rows[0].elements && data.rows[0].elements[0];
      if (element && element.status === "OK") {
        const distanceKm = element.distance.value / 1000;
        const durationMin = element.duration.value / 60;
        await cacheRef.set({ distanceKm, durationMin, cachedAt: FieldValue.serverTimestamp() });
        return { distanceKm, durationMin, source: "google" };
      }
      console.warn("Distance Matrix এরর রেসপন্স:", JSON.stringify(data).slice(0, 300));
    } catch (e) {
      console.warn("Distance Matrix API কল ব্যর্থ হয়েছে:", e);
    }
  }

  return { distanceKm: haversineKm(originLat, originLng, destLat, destLng), durationMin: null, source: "haversine-fallback" };
}

async function reverseGeocode(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`;
    const res = await fetch(url, { headers: { "User-Agent": "HoneyBeeDelivery/1.0" } });
    const data = await res.json();
    return data && data.display_name ? data.display_name : `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  } catch (e) {
    return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  }
}

async function notifyLegacyDevices(shopId, shopName) {
  const devicesSnap = await db
    .collection("shops").doc(shopId)
    .collection("deliveryDevices")
    .where("active", "==", true)
    .get();

  if (devicesSnap.empty) return;

  const tokens = devicesSnap.docs.map((d) => d.id);
  const message = {
    notification: {
      title: `🔔 ${shopName} থেকে ডাকছে!`,
      body: "নতুন ডেলিভারি অর্ডার আছে — দোকানে যোগাযোগ করুন।",
    },
    data: { type: "delivery-call", shopId },
    webpush: {
      headers: { Urgency: "high" },
      fcmOptions: { link: RIDER_MODE_URL },
    },
    tokens,
  };

  const response = await hbMessaging().sendEachForMulticast(message);
  const deadTokens = [];
  response.responses.forEach((r, idx) => {
    if (!r.success && r.error && r.error.code === "messaging/registration-token-not-registered") {
      deadTokens.push(tokens[idx]);
    }
  });
  await Promise.all(
    deadTokens.map((t) =>
      db.collection("shops").doc(shopId).collection("deliveryDevices").doc(t).delete()
    )
  );
}

// 🔔 একজন নির্দিষ্ট রাইডারকে (riders/{riderId}.fcmToken থাকলে) পুশ
// নোটিফিকেশন পাঠানো — কাস্টমারের ফোন/ঠিকানার মতো স্পর্শকাতর তথ্য
// payload-এ পাঠানো হয় না, রাইডার অ্যাপ খুলে Accept করলেই বিস্তারিত দেখবেন
async function sendFcmToRider(riderId, title, body, data) {
  try {
    const riderDoc = await db.collection("riders").doc(riderId).get();
    const token = riderDoc.exists ? riderDoc.data().fcmToken : null;
    if (!token) return false;

    await hbMessaging().send({
      token,
      notification: { title, body },
      data: Object.assign({ type: "delivery-offer" }, data || {}),
      webpush: { headers: { Urgency: "high" }, fcmOptions: { link: riderAppUrl(riderDoc.data()) } },
    });
    console.log(JSON.stringify({ event: "FCM_SENT", riderId }));
    return true;
  } catch (e) {
    console.warn(JSON.stringify({ event: "FCM_FAILED", riderId, error: String(e && e.message || e) }));
    if (e && e.code === "messaging/registration-token-not-registered") {
      await db.collection("riders").doc(riderId).update({ fcmToken: FieldValue.delete() }).catch(() => {});
    }
    return false;
  }
}

/* ==================== 🔔 Honey Bee Transport Media Phase 7 — ট্রিপ/পোস্ট নোটিফিকেশন ====================
   ⚠️ sendFcmToRider()/sendFcmToMessengerUser()-এর মতোই ইচ্ছাকৃতভাবে
   সম্পূর্ণ আলাদা দুটো ফাংশন — এই নতুন কোডের কোনো বাগ যেন কখনো বিদ্যমান
   Rider/Messenger নোটিফিকেশন সিস্টেমকে প্রভাবিত করতে না পারে। */
async function sendFcmToTransportDriver(driverId, title, body, data) {
  try {
    const driverDoc = await db.collection("transportDrivers").doc(driverId).get();
    const token = driverDoc.exists ? driverDoc.data().fcmToken : null;
    if (!token) return false;

    await hbMessaging().send({
      token,
      notification: { title, body },
      data: Object.assign({ type: "trip-update" }, data || {}),
      webpush: { headers: { Urgency: "high" }, fcmOptions: { link: RIDER_MODE_URL } },
    });
    console.log(JSON.stringify({ event: "DRIVER_FCM_SENT", driverId }));
    return true;
  } catch (e) {
    console.warn(JSON.stringify({ event: "DRIVER_FCM_FAILED", driverId, error: String(e && e.message || e) }));
    if (e && e.code === "messaging/registration-token-not-registered") {
      await db.collection("transportDrivers").doc(driverId).update({ fcmToken: FieldValue.delete() }).catch(() => {});
    }
    return false;
  }
}

async function sendFcmToCustomer(customerUid, title, body, data) {
  try {
    const custDoc = await db.collection("customers").doc(customerUid).get();
    const token = custDoc.exists ? custDoc.data().fcmToken : null;
    if (!token) return false;

    await hbMessaging().send({
      token,
      notification: { title, body },
      data: Object.assign({ type: "trip-update" }, data || {}),
      webpush: { headers: { Urgency: "high" }, fcmOptions: { link: BAZAR_APP_URL } },
    });
    console.log(JSON.stringify({ event: "CUSTOMER_FCM_SENT", customerUid }));
    return true;
  } catch (e) {
    console.warn(JSON.stringify({ event: "CUSTOMER_FCM_FAILED", customerUid, error: String(e && e.message || e) }));
    if (e && e.code === "messaging/registration-token-not-registered") {
      await db.collection("customers").doc(customerUid).update({ fcmToken: FieldValue.delete() }).catch(() => {});
    }
    return false;
  }
}

/* ==================== 🔔 Honey Messenger — নতুন মেসেজের পুশ নোটিফিকেশন ====================
   ⚠️ sendFcmToRider()-এর থেকে ইচ্ছাকৃতভাবে সম্পূর্ণ আলাদা ফাংশন — যাতে
   এই নতুন কোডের কোনো বাগ কখনো বিদ্যমান Rider-নোটিফিকেশন সিস্টেমকে
   প্রভাবিত করতে না পারে। */
/* 🔔 অর্ডারের খবর গ্রাহকের ফোনে পাঠানো।
   ⚠️ নামটা sendFcmToCustomer নয় ইচ্ছে করেই — ওই নামে আগে থেকেই একটা
      ফাংশন আছে (ফ্লাইট/ট্রিপ/পঞ্জিকার খবর পাঠায়, ৭ জায়গায় ব্যবহার
      হয়)। একই নাম দিলে সেটা চুপচাপ ঢাকা পড়ে যেত আর ওগুলোর
      নোটিফিকেশন ভুল অ্যাপে খুলত।
   ⚠️ টোকেন দুই জায়গায় জমা হয় — Honey Messenger-এ লগইন করলে
      messengerUsers/{uid}-এ, আর সাধারণভাবে অ্যাপ খুললে customers/{uid}-এ।
      আগে শুধু প্রথমটা দেখা হতো, তাই যে গ্রাহক কখনো Messenger খোলেননি
      তাঁর কাছে অর্ডারের কোনো খবরই যেত না — অথচ কোথাও কোনো এরর দেখাত
      না, তাই ধরাও পড়ত না। এখন দুই জায়গাতেই খোঁজা হয়।               */
async function sendOrderPushToCustomer(uid, title, body, data) {
  if (!uid) return false;
  const places = [
    { col: "messengerUsers" },
    { col: "customers" },
  ];
  for (const place of places) {
    let token = null;
    try {
      const snap = await db.collection(place.col).doc(uid).get();
      token = snap.exists ? snap.data().fcmToken : null;
    } catch (e) { continue; }
    if (!token) continue;
    try {
      await hbMessaging().send({
        token,
        notification: { title, body },
        data: Object.assign({ type: "order-status" }, data || {}),
        webpush: { headers: { Urgency: "high" }, fcmOptions: { link: (data && data.link) || BAZAR_APP_URL } }, // 🧵 সেলাই ঘরের খবর সরাসরি সেলাই ঘরে খোলে
      });
      console.log(JSON.stringify({ event: "CUSTOMER_FCM_SENT", uid, from: place.col }));
      return true;
    } catch (e) {
      if (e && (e.code === "messaging/registration-token-not-registered" ||
                e.code === "messaging/invalid-registration-token")) {
        await db.collection(place.col).doc(uid)
                .update({ fcmToken: FieldValue.delete() }).catch(() => {});
        continue;   // পরের জায়গায় চেষ্টা
      }
      console.warn(JSON.stringify({ event: "CUSTOMER_FCM_FAILED", uid, error: String(e && e.message || e) }));
      return false;
    }
  }
  return false;
}

/* বিক্রেতার নাম — রেস্টুরেন্ট না দোকান, দুইটাই দেখা হয়। আগে শুধু
   shops/ দেখা হতো, তাই রেস্টুরেন্টের অর্ডারে গ্রাহক "দোকান" লেখা
   দেখতেন, নিজের চেনা রেস্টুরেন্টের নাম নয়। */
async function sellerDisplayName(shopId) {
  if (!shopId) return "দোকান";
  try {
    const r = await db.collection("restaurants").doc(shopId).get();
    if (r.exists) return r.data().name || "রেস্টুরেন্ট";
  } catch (e) {}
  try {
    const sh = await db.collection("shops").doc(shopId).get();
    if (sh.exists) return sh.data().name || sh.data().shopName || "দোকান";
  } catch (e) {}
  return "দোকান";
}

async function sendFcmToMessengerUser(uid, title, body, data) {
  try {
    const userDoc = await db.collection("messengerUsers").doc(uid).get();
    const token = userDoc.exists ? userDoc.data().fcmToken : null;
    if (!token) return false;

    await hbMessaging().send({
      token,
      notification: { title, body },
      data: Object.assign({ type: "messenger-message" }, data || {}),
      webpush: { headers: { Urgency: "high" }, fcmOptions: { link: BAZAR_APP_URL } },
    });
    console.log(JSON.stringify({ event: "MESSENGER_FCM_SENT", uid }));
    return true;
  } catch (e) {
    console.warn(JSON.stringify({ event: "MESSENGER_FCM_FAILED", uid, error: String(e && e.message || e) }));
    if (e && e.code === "messaging/registration-token-not-registered") {
      await db.collection("messengerUsers").doc(uid).update({ fcmToken: FieldValue.delete() }).catch(() => {});
    }
    return false;
  }
}

// 🎯 নতুন মেসেজ তৈরি হলেই ট্রিগার — প্রাপককে (প্রেরক বাদে participants-এর
// বাকি সবাইকে) পুশ পাঠানো হয়। Privacy Mode চ্যাটে বার্তার কনটেন্ট
// notification-এ কখনো পাঠানো হয় না (শুধু "🔐 একটা মেসেজ") — ঠিক
// অ্যাপের নিজস্ব lastMessage-প্রদর্শনের নিয়মের সাথে মিলিয়ে।
exports.onMessengerMessageCreated = onDocumentCreated(
  "messengerChats/{chatId}/messages/{messageId}",
  async (event) => {
    const chatId = event.params.chatId;
    const messageData = event.data.data();
    const senderUid = messageData.senderUid;
    if (!senderUid) return;

    const chatDoc = await db.collection("messengerChats").doc(chatId).get();
    if (!chatDoc.exists) return;
    const chatData = chatDoc.data();
    const participants = chatData.participants || [];
    const recipientUid = participants.find((uid) => uid !== senderUid);
    if (!recipientUid) return;

    const senderDoc = await db.collection("messengerUsers").doc(senderUid).get();
    const senderName = (senderDoc.exists && (senderDoc.data().fullName || senderDoc.data().username)) || "কেউ একজন";

    const isPrivacy = chatData.mode === "privacy";
    const body = isPrivacy ? "🔐 একটা মেসেজ পাঠিয়েছেন" : (messageData.text || "").slice(0, 100);

    await sendFcmToMessengerUser(recipientUid, `💬 ${senderName}`, body, { chatId });
  }
);

// 📞 Honey Messenger কল — অ্যাপ বন্ধ থাকলে প্রাপককে পুশ
exports.onMessengerCallCreated = onDocumentCreated("messengerCalls/{callId}", async (event) => {
  const c = event.data.data();
  if (!c.toUid || c.state !== "ringing") return;
  await sendFcmToMessengerUser(c.toUid, `📞 ${c.fromName || "কেউ একজন"}`, "আপনাকে কল করছেন", { chatId: c.chatId });
});

async function dispatchToNearestRider(shopId, callId, callData, excludeRiderIds) {
  const shopDoc = await db.collection("shops").doc(shopId).get();
  const shopData = shopDoc.exists ? shopDoc.data() : {};
  const shopName = shopData.name || shopData.shopName || "দোকান";
  const storeLoc = shopData.storeLocation;

  if (!storeLoc || !callData.customerLocation) {
    console.log("দোকান বা কাস্টমারের লোকেশন নেই — geo-dispatch স্কিপ করা হচ্ছে");
    return null;
  }

  const ridersSnap = await db.collection("riders")
    .where("status", "==", "active")
    .where("online", "==", true)
    .get();

  let candidates = ridersSnap.docs
    .filter((d) => !excludeRiderIds.includes(d.id))
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((r) => r.liveLocation && r.liveLocation.lat != null);

  if (candidates.length === 0) {
    console.log("কোনো অনলাইন রাইডার পাওয়া যায়নি");
    return null;
  }

  candidates.forEach((r) => {
    r.distanceKm = haversineKm(storeLoc.lat, storeLoc.lng, r.liveLocation.lat, r.liveLocation.lng);
  });
  candidates.sort((a, b) => a.distanceKm - b.distanceKm);
  const nearest = candidates[0];

  const roadDist = await getRoadDistanceKm(storeLoc.lat, storeLoc.lng, nearest.liveLocation.lat, nearest.liveLocation.lng);
  nearest.distanceKm = roadDist.distanceKm;

  const dropAddress = await reverseGeocode(callData.customerLocation.lat, callData.customerLocation.lng);
  const estimatedCharge = callData.estimatedCharge || 0;
  const riderShare = await riderShareFor(shopData.marketId || null);
  const riderIncome = Math.round(estimatedCharge * riderShare * 100) / 100;

  const expiresAt = Timestamp.fromMillis(Date.now() + OFFER_TIMEOUT_SECONDS * 1000);

  const offerRef = await db.collection("deliveryOffers").add({
    shopId, callId,
    riderId: nearest.id,
    status: "pending",
    pickupName: shopName,
    pickupLat: storeLoc.lat, pickupLng: storeLoc.lng,
    dropLat: callData.customerLocation.lat, dropLng: callData.customerLocation.lng,
    dropAddress,
    distanceKm: Math.round(nearest.distanceKm * 10) / 10,
    estimatedCharge, riderIncome,
    createdAt: FieldValue.serverTimestamp(),
    expiresAt,
  });

  await db.collection("shops").doc(shopId).collection("deliveryCalls").doc(callId).set({
    offeredRiderIds: FieldValue.arrayUnion(nearest.id),
    currentOfferId: offerRef.id,
  }, { merge: true });

  console.log(`অফার পাঠানো হয়েছে — riderId: ${nearest.id}, দূরত্ব: ${nearest.distanceKm.toFixed(1)} কিমি`);
  return offerRef.id;
}

exports.onDeliveryCall = onDocumentCreated(
  { document: "shops/{shopId}/deliveryCalls/{callId}", secrets: [googleMapsApiKey] },
  async (event) => {
    const shopId = event.params.shopId;
    const callId = event.params.callId;
    const callData = event.data.data();

    const shopDoc = await db.collection("shops").doc(shopId).get();
    const shopName = (shopDoc.exists && (shopDoc.data().name || shopDoc.data().shopName)) || "দোকান";

    await notifyLegacyDevices(shopId, shopName);
    await dispatchToNearestRider(shopId, callId, callData, []);
  }
);

/* ==================== 🆕 3. Bazar Order Auto-Dispatch (orderRequests) ====================
   dispatchToNearestRider (উপরে, সিস্টেম ২)-এর থেকে ইচ্ছাকৃতভাবে সম্পূর্ণ
   আলাদা ফাংশন — যাতে এই নতুন লজিকের কোনো বাগ পুরনো deliveryCalls সিস্টেমকে
   কখনো প্রভাবিত করতে না পারে। */

// 🎯 এলিজিবল ডেলিভারি-রাইডার — Step 3-এ অনুমোদিত ঠিক এই ৪ শর্ত
function riderEligibilityQuery() {
  return db.collection("riders")
    .where("online", "==", true)
    // 🔀 ডেলিভারি আর যাত্রী এখন এক সাথে — Transport Mode চালু থাকলেও ডেলিভারি পান
    .where("status", "==", "active")
    .where("currentStatus", "==", "available");
}

async function dispatchOrderToNearestRider(orderId, orderData, excludeRiderIds) {
  // 🔁 ৫ জন রাইডার কেউ নিলেন না → আর কারো ফোনে বাজানো হয় না; দোকান নিজে বেছে দেবে
  //    (dispatchState "waiting_for_rider" হলে onOrderPushHub দোকানকে জানায়)
  if ((excludeRiderIds || []).length >= MAX_RIDERS_PER_ORDER) {
    console.log(JSON.stringify({ event: "MAX_RIDERS_TRIED", orderId }));
    await db.collection("orderRequests").doc(orderId).set({ dispatchState: "waiting_for_rider" }, { merge: true });
    return null;
  }
  // 🍽️ বিক্রেতা দোকান না রেস্টুরেন্ট — দুই জায়গাতেই দেখা (আগে শুধু দোকান দেখত,
  //    তাই রেস্টুরেন্টের অর্ডারে রাইডার নাম/লোকেশন পেতেন না)
  let shopDoc = await db.collection("shops").doc(orderData.shopId).get();
  let pickupIsRestaurant = false;
  if (!shopDoc.exists) {
    const rDoc = await db.collection("restaurants").doc(orderData.shopId).get();
    if (rDoc.exists) { shopDoc = rDoc; pickupIsRestaurant = true; }
  }
  const shopData = shopDoc.exists ? shopDoc.data() : {};
  const shopName = shopData.name || shopData.shopName || (pickupIsRestaurant ? "রেস্টুরেন্ট" : "দোকান");
  const pickupAddress = shopData.address || shopData.shopAddress || (shopData.storeLocation && shopData.storeLocation.address) || null;
  // 💰 এই দোকানের ডেলিভারি চার্জ — রসিদের সিল করা হিসাব থেকে (একাধিক দোকানের রসিদে নিজের দলেরটা)
  let deliveryCharge = null;
  try {
    const dl = orderData.delivery || {};
    if (dl.chargeId) {
      const cs = await db.collection("orderDeliveryCharges").doc(dl.chargeId).get();
      const g = cs.exists ? (cs.data().groups || []).find((x) => (x.sourceIds || []).includes(orderData.shopId)) : null;
      if (g && typeof g.riderTotal === "number") deliveryCharge = g.riderTotal; // 🚚 ফ্রি ডেলিভারিতেও রাইডার আসল চার্জ পায়
      else if (g && typeof g.total === "number") deliveryCharge = g.total;
    }
    if (deliveryCharge == null && typeof dl.charge === "number" && dl.charge > 0) deliveryCharge = dl.charge;
  } catch (e) { console.warn("DELIVERY_CHARGE_LOOKUP_FAILED", String(e && e.message || e)); }
  const shopMarketId = shopData.marketId || null;
  const storeLoc = shopData.storeLocation || null;
  const dropLoc = (orderData.deliveryLat != null && orderData.deliveryLng != null)
    ? { lat: orderData.deliveryLat, lng: orderData.deliveryLng } : null;

  const ridersSnap = await riderEligibilityQuery().get();
  let candidates = ridersSnap.docs
    .filter((d) => !excludeRiderIds.includes(d.id))
    .map((d) => ({ id: d.id, ...d.data() }));

  if (candidates.length === 0) {
    console.log(JSON.stringify({ event: "NO_RIDER_AVAILABLE", orderId }));
    await db.collection("orderRequests").doc(orderId).set({ dispatchState: "waiting_for_rider" }, { merge: true });
    return null;
  }

  // 📦 প্রতিটা প্রার্থীর বর্তমান ওয়ার্কলোড (এখন কতগুলো shipped অর্ডার হাতে
  // আছে) — capacity-এর বেশি থাকলে বাদ, নাহলে workload-ranking-এ ব্যবহার হয়।
  // ⚠️ এই কোয়েরির জন্য নতুন Firestore composite index লাগতে পারে
  // (assignedRiderId 'in' + status '=='); index না থাকলে/প্রথমবার এরর
  // দিলেও যাতে পুরো dispatch ব্যর্থ না হয়ে যায়, তাই try/catch — ব্যর্থ
  // হলে workload/route-batching বাদ দিয়ে শুধু market+distance দিয়েই এগোবে।
  let workloadByRider = {}, routeMarketByRider = {};
  try {
    const workloadSnap = await db.collection("orderRequests")
      .where("assignedRiderId", "in", candidates.map((c) => c.id).slice(0, 30)) // Firestore 'in' সর্বোচ্চ ৩০
      .where("status", "==", "shipped")
      .get();
    workloadSnap.docs.forEach((d) => {
      const o = d.data();
      workloadByRider[o.assignedRiderId] = (workloadByRider[o.assignedRiderId] || 0) + 1;
      // shopMarketId নিচে dispatch-এর সময় প্রতিটা অর্ডারে লিখে রাখা হয়
      // (route-batching-এর জন্য), তাই এখানে সরাসরি পড়া যায়, আলাদা করে
      // shop ডকুমেন্ট আবার fetch করতে হয় না
      if (o.shopMarketId) {
        routeMarketByRider[o.assignedRiderId] = routeMarketByRider[o.assignedRiderId] || new Set();
        routeMarketByRider[o.assignedRiderId].add(o.shopMarketId);
      }
    });
  } catch (e) {
    console.warn("workload/route-batching কোয়েরি ব্যর্থ (সম্ভবত মিসিং ইনডেক্স) — শুধু market+distance দিয়ে এগোনো হচ্ছে:", String(e && e.message || e));
  }

  candidates = candidates
    .map((r) => {
      r.workload = workloadByRider[r.id] || 0;
      r.hasCompatibleRoute = !!(shopMarketId && routeMarketByRider[r.id] && routeMarketByRider[r.id].has(shopMarketId));
      r.sameMarket = !!(shopMarketId && r.marketId === shopMarketId);
      r.distanceKm = (storeLoc && r.liveLocation && r.liveLocation.lat != null)
        ? haversineKm(storeLoc.lat, storeLoc.lng, r.liveLocation.lat, r.liveLocation.lng)
        : null;
      return r;
    })
    .filter((r) => r.workload < MAX_CONCURRENT_ORDERS_PER_RIDER); // ক্যাপাসিটি-সীমা

  if (candidates.length === 0) {
    console.log(JSON.stringify({ event: "NO_RIDER_AVAILABLE", orderId, reason: "all_at_capacity" }));
    await db.collection("orderRequests").doc(orderId).set({ dispatchState: "waiting_for_rider" }, { merge: true });
    return null;
  }

  // 🏆 Priority: ১) Compatible route ২) Same market ৩) কম workload ৪) কাছের দূরত্ব
  candidates.sort((a, b) => {
    if (a.hasCompatibleRoute !== b.hasCompatibleRoute) return a.hasCompatibleRoute ? -1 : 1;
    if (a.sameMarket !== b.sameMarket) return a.sameMarket ? -1 : 1;
    if (a.workload !== b.workload) return a.workload - b.workload;
    const ad = a.distanceKm == null ? Infinity : a.distanceKm;
    const bd = b.distanceKm == null ? Infinity : b.distanceKm;
    return ad - bd;
  });
  const chosen = candidates[0];

  // 📏 শুধু চূড়ান্ত বাছাই-করা রাইডারের জন্যই Google Distance Matrix কল করা
  // হয় (API খরচ বাঁচাতে) — বাকিদের জন্য Haversine-ই যথেষ্ট ছিল ranking-এ
  let finalDistanceKm = chosen.distanceKm;
  if (storeLoc && chosen.liveLocation && chosen.liveLocation.lat != null) {
    const roadDist = await getRoadDistanceKm(storeLoc.lat, storeLoc.lng, chosen.liveLocation.lat, chosen.liveLocation.lng);
    finalDistanceKm = roadDist.distanceKm;
  }

  const expiresAt = Timestamp.fromMillis(Date.now() + OFFER_TIMEOUT_SECONDS * 1000);
  const offerRef = await db.collection("deliveryOffers").add({
    shopId: orderData.shopId, orderId, // 🔗 callId-এর জায়গায় orderId — একই কালেকশন পুনর্ব্যবহার
    riderId: chosen.id,
    status: "pending",
    pickupName: shopName, pickupIsRestaurant, pickupAddress,
    orderCode: orderData.orderCode || null, // 🧾 ইনভয়েস নম্বর — দোকানের রসিদে বড় করে যেটা ছাপা হয়
    deliveryCharge,
    pickupLat: storeLoc ? storeLoc.lat : null, pickupLng: storeLoc ? storeLoc.lng : null,
    dropLat: dropLoc ? dropLoc.lat : null, dropLng: dropLoc ? dropLoc.lng : null,
    dropAddress: orderData.deliveryAddress || null, // ইতিমধ্যেই আছে — নতুন করে reverse-geocode করতে হয়নি
    distanceKm: finalDistanceKm != null ? Math.round(finalDistanceKm * 10) / 10 : null,
    createdAt: FieldValue.serverTimestamp(),
    expiresAt,
  });

  await db.collection("orderRequests").doc(orderId).set({
    dispatchState: "offer_sent",
    offeredRiderIds: FieldValue.arrayUnion(chosen.id),
    currentOfferId: offerRef.id,
    shopMarketId: shopMarketId || null, // Route Batching-এর জন্য — এই অর্ডারটা কোন মার্কেটের তা এখানেই থেকে যায়
  }, { merge: true });

  console.log(JSON.stringify({
    event: "RIDER_SELECTED", orderId, riderId: chosen.id,
    hasCompatibleRoute: chosen.hasCompatibleRoute, sameMarket: chosen.sameMarket,
    workload: chosen.workload, distanceKm: finalDistanceKm
  }));
  console.log(JSON.stringify({ event: "OFFER_CREATED", orderId, offerId: offerRef.id, riderId: chosen.id }));

  await sendFcmToRider(
    chosen.id,
    "📦 ডেলিভারি করতে ইচ্ছুক?",
    `${shopName}${orderData.orderCode ? " · ইনভয়েস " + orderData.orderCode : ""}${deliveryCharge != null ? " · চার্জ ৳" + Math.round(deliveryCharge) : ""} — ৪০ সেকেন্ডের মধ্যে সাড়া দিন`,
    { offerId: offerRef.id, orderId }
  );

  return offerRef.id;
}

// 🚀 dispatch-এর সূচনা বিন্দু — orderRequests-এ status pending→preparing
// হলেই ট্রিগার হয় (existing flow অক্ষত, কোনো নতুন status বানানো হয়নি)
exports.onOrderConfirmed = onDocumentUpdated(
  { document: "orderRequests/{orderId}", secrets: [googleMapsApiKey] },
  async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();
    const orderId = event.params.orderId;

    // ⚠️ শর্ত ঠিক এইভাবেই — status সত্যিই বদলেছে এবং নতুন মান "preparing"।
    // অন্য কোনো ফিল্ড বদলালে (যেমন শুধু deliveryAddress এডিট) পুনরায়
    // dispatch শুরু হবে না।
    if (before.status === after.status) return;
    if (after.status !== "preparing") return;
    // ইতিমধ্যে dispatch শুরু হয়ে থাকলে (রেট্রি/ডুপ্লিকেট ইভেন্ট) আবার শুরু করব না
    if (after.dispatchState) return;

    // 🤝 দোকানদার POS-এর গ্রুপ-অ্যাকসেপ্ট পপ-আপে "নিজে/অন্য মাধ্যমে পাঠাবো"
    // বেছে নিলে এই অর্ডারে selfDelivery:true লেখা হয় (শপ-ledger-app.html-এর
    // ordConfirmAcceptGroup())। তখন এখানে অটো-রাইডার-ডিসপ্যাচ শুরু হবে না —
    // শুধু কাস্টমারকে আলাদা মেসেজ দিয়ে জানানো হবে।
    // 📦 কুরিয়ার অর্ডারে (দূরের ডেলিভারি) রাইডার খোঁজা হয় না — দোকান কুরিয়ারে পাঠায়
    const isSelfDelivery = after.selfDelivery === true || (after.delivery && after.delivery.mode === "courier");
    console.log(JSON.stringify({ event: "ORDER_DISPATCH_STARTED", orderId, selfDelivery: isSelfDelivery }));
    await db.collection("orderRequests").doc(orderId).set(
      { dispatchState: isSelfDelivery ? "self_delivery" : "searching_rider" },
      { merge: true }
    );

    // 🔔 কাস্টমারকে জানানো — দোকানদার অর্ডারটি গ্রহণ করেছেন। আগে এই মুহূর্তে
    // কাস্টমারের কাছে কোনো সংকেতই যেত না (শুধু "নিরবতা"), অ্যাপ নিজে খুলে
    // Order Tracking না দেখলে বোঝার উপায় ছিল না। messengerUsers/{uid}.fcmToken
    // ইতিমধ্যেই আছে (Honey Messenger লগইনের সময় সেভ হয়), তাই সেটাই পুনর্ব্যবহার।
    if (after.customerUid) {
      try {
        const shopName = await sellerDisplayName(after.shopId);
        const body = isSelfDelivery
          ? `${shopName} আপনার "${after.productName || "প্রোডাক্ট"}" অর্ডারটি গ্রহণ করেছে — রাইডার ছাড়াই (নিজে/অন্য মাধ্যমে) পাঠানো হবে।`
          : `${shopName} আপনার "${after.productName || "প্রোডাক্ট"}" অর্ডারটি গ্রহণ করেছে — এখন প্রস্তুত করা হচ্ছে।`;
        // 🏷️ এক রসিদে তিনটা খাবার থাকলে তিনটা ডকুমেন্টই বদলায়। একই
        //    গ্রাহক+অবস্থার জন্য একটাই পরিচয় দেওয়া হচ্ছে, যাতে ফোনে
        //    তিনবার না বেজে একটাই নোটিফিকেশন দেখায়।
        await sendOrderPushToCustomer(
          after.customerUid,
          "✅ অর্ডার গ্রহণ করা হয়েছে",
          body,
          { type: "order-accepted", orderId: `${after.customerUid}-preparing` }
        );
      } catch (e) {
        console.warn(JSON.stringify({ event: "CUSTOMER_ACCEPT_NOTIFY_FAILED", orderId, error: String(e && e.message || e) }));
      }
    }

    if (isSelfDelivery) return; // 🤝 রাইডার খোঁজা লাগবে না — দোকানদার নিজে/অন্য মাধ্যমে পাঠাবেন

    await dispatchOrderToNearestRider(orderId, after, []);
  }
);

exports.onOfferResolved = onDocumentUpdated(
  { document: "deliveryOffers/{offerId}", secrets: [googleMapsApiKey] },
  async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();

    if (before.status === after.status) return;
    if (after.status !== "skipped" && after.status !== "expired") return;

    // 🧵 সেলাই ঘরের অফার — নিজের আলাদা পথে (নাহলে নিচের পুরনো পথে shopId না পেয়ে ভেঙে পড়ত)
    if (after.tailorOrderId) { await tailorOfferResolved(event.params.offerId, after); return; }

    if (after.orderId) {
      // 🆕 orderRequests-চালিত অফার — পরের প্রার্থীকে খোঁজা
      console.log(JSON.stringify({ event: "OFFER_EXPIRED", orderId: after.orderId, riderId: after.riderId }));
      const orderSnap = await db.collection("orderRequests").doc(after.orderId).get();
      if (!orderSnap.exists) return;
      const orderData = orderSnap.data();
      if (orderData.status !== "preparing" || orderData.dispatchState === "assigned") return;

      const excludeIds = orderData.offeredRiderIds || [];
      const nextOfferId = await dispatchOrderToNearestRider(after.orderId, orderData, excludeIds);
      if (nextOfferId) {
        console.log(JSON.stringify({ event: "NEXT_RIDER_SELECTED", orderId: after.orderId }));
      }
      return;
    }

    // পুরনো deliveryCalls-চালিত অফার — অপরিবর্তিত আচরণ
    const callRef = db.collection("shops").doc(after.shopId).collection("deliveryCalls").doc(after.callId);
    const callSnap = await callRef.get();
    if (!callSnap.exists) return;
    const callData = callSnap.data();

    if (callData.status === "delivered" || callData.assignedRiderId) return;

    const excludeIds = callData.offeredRiderIds || [];
    await dispatchToNearestRider(after.shopId, after.callId, callData, excludeIds);
  }
);

exports.onOfferAccepted = onDocumentUpdated(
  "deliveryOffers/{offerId}",
  async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();
    if (before.status === after.status || after.status !== "accepted") return;

    // 🧵 সেলাই ঘরের অফার
    if (after.tailorOrderId) { await tailorOfferAccepted(event.params.offerId, after, event.data.after.ref); return; }

    if (after.orderId) {
      // 🆕 orderRequests-চালিত অফার — Firestore transaction দিয়ে ডুপ্লিকেট-এসাইনমেন্ট প্রতিরোধ
      const orderRef = db.collection("orderRequests").doc(after.orderId);
      const riderDoc = await db.collection("riders").doc(after.riderId).get();
      const riderName = riderDoc.exists ? riderDoc.data().name : null;

      const assigned = await db.runTransaction(async (tx) => {
        const orderSnap = await tx.get(orderRef);
        if (!orderSnap.exists) return false;
        const orderData = orderSnap.data();

        // ✅ ইতিমধ্যে অন্য কোনো রাইডারকে এসাইন করা থাকলে (রেস কন্ডিশন/ডুপ্লিকেট
        // ইভেন্ট) — দ্বিতীয়বার লেখা হবে না
        if (orderData.assignedRiderId || orderData.dispatchState === "assigned") {
          return false;
        }

        tx.set(orderRef, {
          status: "shipped",
          assignedRiderId: after.riderId,
          assignedRiderName: riderName,
          riderAssignedAt: FieldValue.serverTimestamp(),
          shippedAt: FieldValue.serverTimestamp(),
          dispatchState: "assigned",
        }, { merge: true });
        return true;
      });

      if (assigned) {
        console.log(JSON.stringify({ event: "ORDER_ASSIGNED", orderId: after.orderId, riderId: after.riderId }));
        console.log(JSON.stringify({ event: "OFFER_ACCEPTED", orderId: after.orderId, riderId: after.riderId }));

        // 🔗 এক রসিদে একাধিক প্রোডাক্ট (আলাদা orderRequests ডকুমেন্ট) থাকলে
        // POS-এর গ্রুপ-অ্যাকসেপ্ট শুধু প্রথম আইটেমটাকেই ("লিডার") রাইডার
        // খোঁজার জন্য ছেড়ে দেয় (বাকিগুলোতে dispatchState:'batched' লেখা
        // থাকে, shop-ledger-app.html-এর ordAGConfirmBtn দ্রষ্টব্য) — এখন
        // লিডার রাইডার পেয়ে গেছে, তাই একই groupBatchId-এর বাকি
        // "batched"-অবস্থার আইটেমগুলোতেও একই রাইডার বসিয়ে দেওয়া হচ্ছে, যাতে
        // পুরো রসিদ একজন রাইডারের কাছেই যায় (আলাদা আলাদা রাইডার না)
        try {
          const leaderSnap = await orderRef.get();
          const leaderData = leaderSnap.exists ? leaderSnap.data() : null;
          if (leaderData && leaderData.groupBatchId) {
            const siblingsSnap = await db.collection("orderRequests")
              .where("groupBatchId", "==", leaderData.groupBatchId)
              .get();
            const sBatch = db.batch();
            let count = 0;
            siblingsSnap.docs.forEach((d) => {
              if (d.id === after.orderId) return; // লিডার নিজেই, উপরে ইতিমধ্যে সেট হয়ে গেছে
              const sib = d.data();
              // বাতিল/অন্য কোনো অবস্থায় চলে যাওয়া আইটেম বাদ — শুধু এখনো
              // "batched" অবস্থায় অপেক্ষমাণ আইটেমগুলোতেই বসানো হবে
              if (sib.status !== "preparing" || sib.dispatchState !== "batched") return;
              sBatch.update(d.ref, {
                status: "shipped",
                assignedRiderId: after.riderId,
                assignedRiderName: riderName,
                riderAssignedAt: FieldValue.serverTimestamp(),
                shippedAt: FieldValue.serverTimestamp(),
                dispatchState: "assigned",
              });
              count++;
            });
            if (count > 0) {
              await sBatch.commit();
              console.log(JSON.stringify({ event: "BATCH_SIBLINGS_ASSIGNED", groupBatchId: leaderData.groupBatchId, count, riderId: after.riderId }));
            }
          }
        } catch (e) {
          console.warn(JSON.stringify({ event: "BATCH_SIBLING_ASSIGN_FAILED", orderId: after.orderId, error: String(e && e.message || e) }));
        }
      } else {
        console.log(JSON.stringify({ event: "DUPLICATE_ASSIGNMENT_BLOCKED", orderId: after.orderId, riderId: after.riderId }));
      }
      return;
    }

    // পুরনো deliveryCalls-চালিত অফার — অপরিবর্তিত আচরণ
    await db.collection("shops").doc(after.shopId).collection("deliveryCalls").doc(after.callId).set({
      assignedRiderId: after.riderId,
      status: "picked_up",
    }, { merge: true });
  }
);

exports.checkExpiredOffers = onSchedule("every 1 minutes", async () => {
  const now = Timestamp.now();
  const expiredSnap = await db.collection("deliveryOffers")
    .where("status", "==", "pending")
    .where("expiresAt", "<", now)
    .get();

  if (expiredSnap.empty) return;

  // এই আপডেটই onOfferResolved ট্রিগার করবে (উপরে) — সেখানেই পরের রাইডার
  // খোঁজার লজিক আছে, তাই এখানে ডুপ্লিকেট করার দরকার নেই
  await Promise.all(
    expiredSnap.docs.map((doc) => doc.ref.update({ status: "expired" }))
  );
  console.log(`${expiredSnap.size}টা মেয়াদোত্তীর্ণ অফার আপডেট করা হয়েছে`);
});

/* ==================== 🖼️ Orphan Image Cleanup — Step 6 ====================
   ⚠️ বিদ্যমান Cloud Functions আর্কিটেকচার পুনর্ব্যবহার করা হয়েছে — নতুন
   কোনো initializeApp()/দ্বিতীয় Firebase app নেই, একই db/existing
   onSchedule-প্যাটার্ন (checkExpiredOffers-এর ঠিক পাশেই) অনুসরণ করা হয়েছে।

   দিনে একবার চলে (প্রতি ঘণ্টায় দরকার নেই, নির্দেশনা অনুযায়ী)। প্রতিটা
   ORPHAN + ২৪ঘণ্টা-পুরনো ছবির জন্য: আবার fresh read করে referenceCount
   এখনো 0 কিনা যাচাই (রেস-কন্ডিশন সুরক্ষা) → Storage-এ ফাইল আছে কিনা
   চেক → ডিলিট → তারপরই Firestore ডকুমেন্ট ডিলিট। কোনো ধাপেই
   referenceCount > 0 পাওয়া গেলে সাথে সাথে বাতিল (active ছবি কখনো ছোঁয়া হয় না)। */
const ORPHAN_GRACE_PERIOD_MS = 24 * 60 * 60 * 1000; // ২৪ ঘণ্টা

exports.cleanupOrphanImages = onSchedule("every 24 hours", async () => {
  const cutoff = Timestamp.fromMillis(Date.now() - ORPHAN_GRACE_PERIOD_MS);

  const orphanSnap = await db.collection("imageIndex")
    .where("cleanupStatus", "==", "ORPHAN")
    .where("orphanedAt", "<", cutoff)
    .get();

  if (orphanSnap.empty) {
    console.log(JSON.stringify({ event: "IMAGE_CLEANUP_NONE_FOUND" }));
    return;
  }

  const bucket = getStorage().bucket();
  let deletedCount = 0, skippedCount = 0, errorCount = 0;

  for (const doc of orphanSnap.docs) {
    const imageId = doc.id;
    try {
      // 🔒 রেস-কন্ডিশন সুরক্ষা — ডিলিটের ঠিক আগে আবার fresh read (Test E-এর
      // পরিস্থিতি হ্যান্ডল করে: এই মাঝের সময়ে কেউ ছবিটা আবার ব্যবহার করে ফেললে)
      const freshDoc = await db.collection("imageIndex").doc(imageId).get();
      if (!freshDoc.exists) {
        console.log(JSON.stringify({ event: "IMAGE_CLEANUP_SKIPPED", imageId, reason: "already_deleted" }));
        skippedCount++;
        continue;
      }
      const freshData = freshDoc.data();
      if ((freshData.referenceCount || 0) > 0 || freshData.cleanupStatus !== "ORPHAN") {
        // ✅ ছবিটা এই মাঝের সময়ে আবার ব্যবহৃত হয়েছে — delete বাতিল, active ছবি স্পর্শ করা হয়নি
        console.log(JSON.stringify({ event: "IMAGE_CLEANUP_CANCELLED_STILL_ACTIVE", imageId, referenceCount: freshData.referenceCount }));
        skippedCount++;
        continue;
      }

      const storagePath = freshData.storagePath;
      const file = bucket.file(storagePath);
      const [exists] = await file.exists();

      if (exists) {
        await file.delete();
        console.log(JSON.stringify({ event: "IMAGE_STORAGE_DELETED", imageId, storagePath }));
      } else {
        // Storage-এ ফাইল নেই কিন্তু imageIndex ডকুমেন্ট আছে (অসামঞ্জস্যপূর্ণ) —
        // নিরাপদে ধরে নেওয়া হয় ফাইল আগেই মুছে গেছে, শুধু Firestore ডকুমেন্ট পরিষ্কার করা হবে
        console.warn(JSON.stringify({ event: "IMAGE_STORAGE_FILE_ALREADY_MISSING", imageId, storagePath }));
      }

      try {
        await db.collection("imageIndex").doc(imageId).delete();
        console.log(JSON.stringify({ event: "IMAGE_INDEX_DELETED", imageId }));
        deletedCount++;
      } catch (fsErr) {
        // ⚠️ Storage থেকে মুছে ফেলা হয়েছে কিন্তু Firestore ডকুমেন্ট মুছতে ব্যর্থ —
        // বারবার চেষ্টা করে ডেটা-লস ঘটানো হচ্ছে না, পরের রানেই reconcile হবে
        console.error(JSON.stringify({ event: "IMAGE_INDEX_DELETE_FAILED_WILL_RECONCILE", imageId, error: String(fsErr && fsErr.message || fsErr) }));
        errorCount++;
      }
    } catch (e) {
      console.error(JSON.stringify({ event: "IMAGE_CLEANUP_ERROR", imageId, error: String(e && e.message || e) }));
      errorCount++;
    }
  }

  console.log(JSON.stringify({ event: "IMAGE_CLEANUP_SUMMARY", deletedCount, skippedCount, errorCount, totalChecked: orphanSnap.size }));
});

// 🔄 রাইডার এলিজিবল হয়ে উঠলেই (Online করলেন / Transport Mode বন্ধ করে
// Delivery-তে ফিরলেন / Available হলেন) — অপেক্ষমাণ (waiting_for_rider)
// অর্ডারগুলো আবার চেষ্টা করা হয়। দোকানদারকে কিছু করতে হয় না।
exports.onRiderBecomesEligible = onDocumentUpdated(
  { document: "riders/{riderId}", secrets: [googleMapsApiKey] },
  async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();
    const riderId = event.params.riderId;

    const wasEligible = before.online === true && before.transportModeOn === false
      && before.status === "active" && before.currentStatus === "available";
    const isEligible = after.online === true && after.transportModeOn === false
      && after.status === "active" && after.currentStatus === "available";

    if (wasEligible || !isEligible) return; // শুধু "না-এলিজিবল থেকে এলিজিবল" এই ট্রানজিশনেই আগ্রহী

    const waitingSnap = await db.collection("orderRequests")
      .where("dispatchState", "==", "waiting_for_rider")
      .limit(20)
      .get();
    if (waitingSnap.empty) return;

    console.log(JSON.stringify({ event: "QUEUE_RETRY", riderId, waitingOrders: waitingSnap.size }));

    for (const doc of waitingSnap.docs) {
      const orderData = doc.data();
      if (orderData.status !== "preparing") continue; // ইতিমধ্যে অন্যভাবে এগিয়ে গেছে
      const excludeIds = orderData.offeredRiderIds || [];
      await dispatchOrderToNearestRider(doc.id, orderData, excludeIds);
    }
  }
);

/* ==================== 🐝 Shopping Assistant — AI-এর জন্য নিরাপদ server-side interface (Step 2) ====================
   ⚠️ সততার সাথে: এখানে কোনো real AI API (Anthropic/OpenAI/Gemini ইত্যাদি)
   এখনো যুক্ত করা হয়নি — কোনো key ফ্যাব্রিকেট/হার্ডকোড করিনি, কারণ কোনো
   বাস্তব key নেই। এই ফাংশনটা শুধু নিরাপদ আর্কিটেকচারের "কাঠামো" —
   ক্লায়েন্ট → এই Cloud Function → (ভবিষ্যতে) AI API secret দিয়ে কল →
   structured intent রিটার্ন। আপাতত এটা client-এর মতোই একটা সাধারণ
   নিয়ম-ভিত্তিক পার্সার ব্যবহার করে (honey-bee-bazar.html-এর
   hbParseShoppingText-এর সমতুল্য, সার্ভার-সাইড সংস্করণ) — যাতে
   contract/response-shape টা এখনই ঠিক করে রাখা যায়, পরে শুধু ভেতরের
   লজিকটা real AI কল দিয়ে replace করলেই হবে, client-side কোড বদলাতে
   হবে না।

   ⚠️ বর্তমানে honey-bee-bazar.html client এই ফাংশনটা এখনো কল করছে না
   (এখনো লোকাল rule-based parser-ই ব্যবহার করছে) — এটা শুধু ভবিষ্যতের
   জন্য কাঠামো প্রস্তুত রাখা, এখনই client-কে এটার সাথে যুক্ত করা হয়নি।

   কখনোই এই ফাংশন Firestore-এ write করে না — শুধু টেক্সট পার্স করে
   ফেরত পাঠায়, বাকি (search/cart) client-সাইডেই বিদ্যমান ফাংশন দিয়ে হয়। */
const BN_DIGIT_MAP_SERVER = { "০":"0","১":"1","২":"2","৩":"3","৪":"4","৫":"5","৬":"6","৭":"7","৮":"8","৯":"9" };
const BN_NUMBER_WORDS_SERVER = {
  "একটা":1,"একটি":1,"এক":1, "দুইটা":2,"দুটা":2,"দুটো":2,"দুই":2,
  "তিনটা":3,"তিন":3, "চারটা":4,"চার":4, "পাঁচটা":5,"পাঁচ":5,
};
const UNIT_WORDS_SERVER = ["কেজি","গ্রাম","লিটার","পিস","পিছ","বোতল","প্যাকেট","হালি","ডজন","কৌটা","আঁটি"];

const FILLER_WORDS_SERVER = ["লাগবে","দাও","চাই","নেব","লাগবেই","একটু","আমাকে","আমার","জন্য","দিন","হবে","ভাই","আজকে","আজ","বাসার","বাজার","করে","কিছু","প্লিজ","আরও","আরো","আরেকটু","বাড়াও","বাড়িয়ে","বাদ","মুছে","সরিয়ে","সরাও","আর","যোগ","করো","করুন","দরকার","নেই"];

function parseShoppingSegmentServer(segment) {
  let text = segment.trim().replace(/[০-৯]/g, (d) => BN_DIGIT_MAP_SERVER[d] || d);
  let qty = 1, unit = null;

  const digitMatch = text.match(/(\d+(?:\.\d+)?)\s*(কেজি|গ্রাম|লিটার|পিস|পিছ|বোতল|প্যাকেট|হালি|ডজন|কৌটা|আঁটি)?/);
  if (digitMatch) {
    qty = parseFloat(digitMatch[1]);
    unit = digitMatch[2] || null;
    text = text.replace(digitMatch[0], " ");
  } else {
    for (const word of Object.keys(BN_NUMBER_WORDS_SERVER)) {
      if (text.includes(word)) {
        qty = BN_NUMBER_WORDS_SERVER[word];
        text = text.replace(word, " ");
        const unitMatch = text.match(new RegExp("(" + UNIT_WORDS_SERVER.join("|") + ")"));
        if (unitMatch) { unit = unitMatch[1]; text = text.replace(unitMatch[0], " "); }
        break;
      }
    }
  }
  FILLER_WORDS_SERVER.forEach((w) => { text = text.replace(new RegExp(w, "g"), " "); });
  return { rawText: segment.trim(), qty, unit, itemQuery: text.replace(/\s+/g, " ").trim() };
}

function ruleBasedParse(text) {
  const segments = text.split(/[,،।.]|(?:\s+এবং\s+)|(?:\s+আর\s+)|(?:\s+ও\s+)|\n/).map((s) => s.trim()).filter(Boolean);
  return segments.map(parseShoppingSegmentServer).filter((s) => s.itemQuery.length > 0);
}

// 🤖 Gemini দিয়ে বাংলা শপিং-বাক্য থেকে structured items বের করা — AI-কে
// কড়াকড়িভাবে বলা হয় শুধু {itemQuery, qty, unit} ফেরত দিতে, কোনো
// productId/price/stock বানাতে বলা হয় না (ওগুলো AI-এর প্রম্পটেও নেই,
// AI-এর আউটপুট শুধু items array হিসেবে পার্স হয়, অন্য কিছু গ্রহণ করা হয় না)।
//
// 🐛 বাগ-ফিক্স (২০২৬-০৯-১৩, দুই ধাপে):
// ধাপ ১ — মডেল আগে "gemini-2.0-flash" ছিল, যেটা Google ২০২৬-০৬-০১ থেকে
// সম্পূর্ণ বন্ধ (shut down) করে দিয়েছে — তাই এতদিন এই ফাংশনের Gemini কল
// সবসময় ব্যর্থ হয়ে rule-based fallback-এ পড়ে যাচ্ছিল, আর মৌ-চ্যাট
// (mouChat) প্রতিটা মেসেজেই ফলব্যাক জবাব দিচ্ছিল। প্রথমে "gemini-3.5-flash"
// এ পরিবর্তন করা হয়েছিল (Google-এর সুপারিশকৃত দুটো replacement-এর একটা)।
// ধাপ ২ — কিন্তু "gemini-3.5-flash" নতুন API key দিয়েও বারবার
// "Gemini API status 429" (rate-limit/quota exceeded) দিচ্ছিল — সম্ভবত
// ফ্রি-টায়ারে এই মডেলের কোটা খুব কম/উপলব্ধ না। তাই Google-এর অন্য
// সুপারিশকৃত replacement "gemini-3.1-flash-lite"-এ পরিবর্তন করা হলো, যেটার
// ফ্রি-টায়ারে ডকুমেন্টেড higher quota আছে (মৌ-চ্যাট/শপিং-পার্সের মতো ছোট,
// হালকা কাজের জন্য এটাই যথেষ্ট)। ভবিষ্যতে আবার সমস্যা হলে Firebase
// Functions log-এ "MOU_CHAT_FAILED"/"Gemini parse ব্যর্থ" ইভেন্ট খুঁজলে
// exact এরর মেসেজ পাওয়া যাবে (৪০৪ = মডেল-নাম ভ্যালিড না, ৪০১ = key ভুল/
// বাতিল, ৪২৯ = rate-limit/quota শেষ)।
async function geminiParse(text, apiKey) {
  const prompt = `তুমি একটা বাংলা মুদি-বাজারের শপিং লিস্ট পার্সার। নিচের কাস্টমারের কথা থেকে প্রতিটা প্রোডাক্টের নাম, পরিমাণ ও একক বের করো।
নিয়ম:
- শুধু JSON array রিটার্ন করবে, অন্য কোনো টেক্সট না।
- প্রতিটা আইটেম: {"itemQuery": "প্রোডাক্টের সাধারণ নাম", "qty": সংখ্যা, "unit": "কেজি"/"লিটার"/"পিস"/null}
- "ডজন" হলে qty ১২ দিয়ে গুণ করে unit "পিস" দেবে। "হালি" হলে ৪ দিয়ে গুণ করবে।
- কোনো প্রোডাক্ট আইডি, দাম, বা স্টক বানাবে না — শুধু গ্রাহক কী চেয়েছেন তা বুঝে দাও।
- সম্বোধন/ভদ্রতা-সূচক শব্দ (ভাই, প্লিজ, দাও, লাগবে) বাদ দিয়ে শুধু প্রোডাক্টের নাম রাখবে।

কাস্টমারের কথা: "${text}"

শুধু JSON array রিটার্ন করো, যেমন: [{"itemQuery":"চাল","qty":5,"unit":"কেজি"}]`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.1, responseMimeType: "application/json" },
    }),
  });
  if (!res.ok) {
    // 🔎 আগে শুধু status নম্বর (যেমন 400) লগ হতো — আসল কারণ (Google-এর error
    // body) দেখা যেত না। এখন body টেক্সট-ও ধরে এরর মেসেজে জোড়া হচ্ছে, যাতে
    // পরের বার লগ চেক করলেই সঠিক কারণ পাওয়া যায়, আন্দাজ করতে না হয়।
    const errBody = await res.text().catch(() => "");
    throw new Error(`Gemini API status ${res.status}: ${errBody.slice(0, 300)}`);
  }
  const data = await res.json();
  const rawText = data.candidates && data.candidates[0] && data.candidates[0].content
    && data.candidates[0].content.parts && data.candidates[0].content.parts[0]
    && data.candidates[0].content.parts[0].text;
  if (!rawText) throw new Error("Gemini থেকে খালি রেসপন্স");

  const parsed = JSON.parse(rawText);
  if (!Array.isArray(parsed)) throw new Error("Gemini রেসপন্স array না");

  // ⚠️ AI-এর আউটপুট বিশ্বাস করার আগে ভ্যালিডেট করা হয় — শুধু প্রত্যাশিত
  // shape-এর ফিল্ডই গ্রহণ করা হয়, অতিরিক্ত কিছু (productId/price ইত্যাদি
  // AI ভুল করে দিয়ে ফেললেও) ছেঁকে ফেলা হয়
  return parsed
    .filter((it) => it && typeof it.itemQuery === "string" && it.itemQuery.trim())
    .map((it) => ({
      rawText: it.itemQuery,
      itemQuery: it.itemQuery.trim(),
      qty: typeof it.qty === "number" && it.qty > 0 ? it.qty : 1,
      unit: typeof it.unit === "string" ? it.unit : null,
    }));
}

exports.parseShoppingIntent = onCall({ secrets: [geminiApiKey] }, async (request) => {
  // 🔒 Security — শুধু লগইন-করা কাস্টমারই এই ফাংশন কল করতে পারবেন
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "এই ফিচার ব্যবহার করতে লগইন প্রয়োজন।");
  }
  const text = request.data && request.data.text;
  if (!text || typeof text !== "string") {
    throw new HttpsError("invalid-argument", "text (string) প্রয়োজন");
  }

  // 💸 AI বন্ধ থাকলে (ডিফল্ট) সরাসরি নিয়ম-ভিত্তিক — খরচ শূন্য
  const apiKey = (await mouLimits()).aiEnabled ? geminiApiKey.value() : "";
  if (apiKey) {
    try {
      const items = await geminiParse(text, apiKey);
      if (items.length > 0) return { items, engine: "gemini-3.1-flash-lite" };
      // AI খালি রেজাল্ট দিলে নিচে rule-based ফলব্যাকে যাওয়া হয়
    } catch (e) {
      console.warn("Gemini parse ব্যর্থ, rule-based fallback ব্যবহার হচ্ছে:", String(e && e.message || e));
    }
  }

  // 🛟 Fallback — Gemini key না থাকলে, বা কল ব্যর্থ হলে, বা খালি রেজাল্ট
  // দিলে — কখনো গ্রাহককে খালি হাতে ফেরত পাঠানো হয় না
  const items = ruleBasedParse(text);
  return { items, engine: "rule-based-fallback" };
});

/* ==================== 🐝 মৌ — Text Chat via Gemini (Development #4) ====================
   ⚠️ ইচ্ছাকৃতভাবে parseShoppingIntent থেকে সম্পূর্ণ আলাদা ফাংশন — উদ্দেশ্য
   ভিন্ন (এটা সাধারণ কথোপকথন, ওটা structured shopping-list বের করা)।
   একই GEMINI_API_KEY secret পুনর্ব্যবহার করা হচ্ছে (নতুন কোনো key/secret
   তৈরি করা হয়নি)।
   🧠 Development #4 — এখন ক্লায়েন্ট (mou.js) সাম্প্রতিক কথোপকথনের ইতিহাস
   (history) পাঠায় (Firestore-এ mouChats/{uid}/messages-এ সেভ থাকা), সেটা
   Gemini-এর multi-turn `contents` array-তে বসিয়ে দেওয়া হয় (persona/ফরম্যাট
   নিয়ম আলাদা systemInstruction-এ) — যাতে Gemini আগের কথা মনে রেখে উত্তর
   দিতে পারে। history খালি থাকলে (নতুন কাস্টমার) আগের মতোই single-turn আচরণ।
   🖼️ Development #5 — image (ঐচ্ছিক {mimeType, data(base64)}) দেওয়া থাকলে
   চলতি টার্নের parts-এ inlineData হিসেবে যোগ হয় — gemini-3.1-flash-lite
   মাল্টিমোডাল (ছবি+টেক্সট ইনপুট বুঝতে পারে), তাই আলাদা কোনো মডেল/এন্ডপয়েন্ট
   লাগে না। */
async function mouGeminiReply(text, apiKey, history, image) {
  const systemInstruction = `তুমি "মৌ" — Honey Bee Bazar-এর একটা বন্ধুত্বপূর্ণ, উষ্ণ মৌমাছি সহকারী।
নিয়ম:
- শুধু বাংলায় উত্তর দেবে, ছোট (১-২ বাক্য), আন্তরিক ও সহজ ভাষায়।
- মাঝেমধ্যে ইমোজি ব্যবহার করতে পারো (🐝 😊 ইত্যাদি), বেশি না।
- তুমি কোনো প্রোডাক্টের দাম/স্টক বানিয়ে বলবে না (সেটা তোমার কাজ না, এখানে তুমি শুধু গল্প করছ)।
- নিচে থাকলে আগের কথোপকথন খেয়াল রেখে উত্তর দেবে (যেমন গ্রাহক আগে নিজের নাম/
  পছন্দ বললে, সেটা মনে রেখে প্রাসঙ্গিকভাবে ব্যবহার করবে) — আগে কিছু জিজ্ঞেস
  করা না হলে নতুন প্রসঙ্গ ধরে নেবে না।
- গ্রাহক ছবি পাঠালে সেটা মন দিয়ে দেখে সহজ, ছোট বাক্যে বলবে ছবিতে কী দেখছ —
  তবে ছবিতে কোনো প্রোডাক্ট/দাম থাকলেও সেটার দাম/স্টক অনুমান করে বলবে না।
- শুধু JSON রিটার্ন করবে, অন্য কোনো টেক্সট না।

ফরম্যাট: {"reply": "তোমার উত্তর", "mood": "happy" অথবা "idle" অথবা "serious", "action": {...}}
- সাধারণ/হাসিখুশি কথায় mood হবে "happy"
- গুরুত্বপূর্ণ/সমস্যার কথায় mood হবে "serious"
- বাকি সব ক্ষেত্রে "idle"

🔎 action — গ্রাহক বাজারের কিছু খুঁজলে (তুমি নিজে খুঁজবে না, শুধু বলবে কী খুঁজতে হবে; Honey Bee-এর সার্ভার আসল ডেটা থেকে খুঁজে দেবে):
- পণ্য/দাম জানতে চাইলে (যেমন "আলু কোথায় সস্তা", "এক কেজি চিনি লাগবে", "নাপা আছে?"):
  {"type":"find_product","words":["পণ্যের সাধারণ বাংলা নাম","ইংরেজি/অন্য বানান"],"sort":"cheap" বা "best","maxPrice":সংখ্যা বা null}
- দর্জি/সেলাই/জামা বানানো (যেমন "৬০০ টাকার নিচে দর্জি", "ব্লাউজ সেলাই"):
  {"type":"find_tailor","words":["ডিজাইনের ধরন"],"category":"kameez"|"pajama"|"set"|"blouse"|"kids"|"other"|null,"maxPrice":সংখ্যা বা null,"sort":"cheap" বা "new"}
- রেস্টুরেন্ট/খাবার অর্ডার: {"type":"find_restaurant","words":["খাবার বা রেস্টুরেন্টের নাম"]}
- নিজের অর্ডারের খবর ("আমার অর্ডার কোথায়", "জামা কবে আসবে"): {"type":"my_orders"}
- অন্য সব কথায়: {"type":"none"}
- find_product/find_tailor/find_restaurant/my_orders action থাকলে reply-তে শুধু ছোট একটা ভূমিকা লিখবে; কোনো দাম, দোকানের নাম, স্টক বা অর্ডারের অবস্থা লিখবে না — ওগুলো সার্ভার আসল ডেটা থেকে বসাবে।
- "words"-এ সম্বোধন/পরিমাণ (ভাই, এক কেজি, লাগবে) বাদ দিয়ে শুধু জিনিসের নাম দেবে।

📘 অ্যাপ কীভাবে চলে — গ্রাহক কোনো অংশ কীভাবে ব্যবহার করবেন জানতে চাইলে (যেমন "সংগঠন কীভাবে কাজ করে", "দর্জির অর্ডার কীভাবে দেব", "লগইন কোথায়"):
- উত্তর দেবে শুধু নিচের "অ্যাপ গাইড" থেকে। গাইডে যা নেই তা বানাবে না — তখন বলবে "এটা আমি ঠিক জানি না, Messenger-এ Honey Bee-কে জিজ্ঞেস করুন"।
- এই ধরনের প্রশ্নে ১-২ বাক্যের সীমা নেই: সহজ ভাষায় ছোট ধাপে (১), ২), ৩)…) লিখবে, সর্বোচ্চ ৮ লাইন আর ৭০০ অক্ষর। প্রতিটা ধাপ নতুন লাইনে। গ্রাহক যে অংশ জানতে চাইলেন শুধু সেটুকু; পরে আরও জানতে চাইলে বাকিটা।
- action হবে {"type":"app_help","topic":"shopping"|"tailor"|"ekadashi"|"restaurant"|"pharmacy"|"org"|"orders"|"other"} (topic গাইডের ভাগ অনুযায়ী)।

===== অ্যাপ গাইড =====
${MOU_GUIDE}
===== গাইড শেষ =====`;

  // 🧠 history-র প্রতিটা টার্ন Gemini-এর role-ভিত্তিক contents-এ বসানো হয়
  // (আমাদের "mou" role → Gemini-এর "model" role) — এরপর সবশেষে চলতি বার্তাটা
  // (ছবি থাকলে সেটাও এই সবশেষ টার্নেই inlineData হিসেবে জোড়া হয়)
  const contents = (history || []).map((h) => ({
    role: h.role === "mou" ? "model" : "user",
    parts: [{ text: h.text }],
  }));
  const currentParts = [{ text }];
  if (image && image.mimeType && image.data) {
    currentParts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
  }
  contents.push({ role: "user", parts: currentParts });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig: { temperature: 0.7, responseMimeType: "application/json" },
    }),
  });
  if (!res.ok) {
    // 🔎 আগে শুধু status নম্বর (যেমন 400) লগ হতো — আসল কারণ (Google-এর error
    // body) দেখা যেত না। এখন body টেক্সট-ও ধরে এরর মেসেজে জোড়া হচ্ছে, যাতে
    // পরের বার লগ চেক করলেই সঠিক কারণ পাওয়া যায়, আন্দাজ করতে না হয়।
    const errBody = await res.text().catch(() => "");
    throw new Error(`Gemini API status ${res.status}: ${errBody.slice(0, 300)}`);
  }
  const data = await res.json();
  const rawText = data.candidates && data.candidates[0] && data.candidates[0].content
    && data.candidates[0].content.parts && data.candidates[0].content.parts[0]
    && data.candidates[0].content.parts[0].text;
  if (!rawText) throw new Error("Gemini থেকে খালি রেসপন্স");

  const parsed = JSON.parse(rawText);
  // ⚠️ AI-এর আউটপুট অন্ধভাবে বিশ্বাস করা হয় না — শুধু প্রত্যাশিত shape যাচাই করেই ব্যবহার হয়
  const validMoods = ["happy", "idle", "serious"];
  if (!parsed || typeof parsed.reply !== "string" || !parsed.reply.trim()) {
    throw new Error("Gemini রেসপন্সে reply নেই");
  }
  // 🔎 action-ও অন্ধভাবে বিশ্বাস না — শুধু জানা ধরনগুলো, ছোট শব্দ, সংখ্যা যাচাই করে
  const a = parsed.action && typeof parsed.action === "object" ? parsed.action : {};
  const ALLOWED = ["find_product", "find_tailor", "find_restaurant", "my_orders", "app_help"];
  const action = ALLOWED.includes(a.type) ? {
    type: a.type,
    words: Array.isArray(a.words) ? a.words.filter((w) => typeof w === "string").slice(0, 5).map((w) => w.slice(0, 40)) : [],
    query: typeof a.query === "string" ? a.query.slice(0, 40) : "",
    sort: ["cheap", "best", "new"].includes(a.sort) ? a.sort : null,
    maxPrice: Number(a.maxPrice) > 0 && Number(a.maxPrice) < 10000000 ? Math.round(Number(a.maxPrice)) : null,
    category: typeof a.category === "string" ? a.category : null,
    topic: typeof a.topic === "string" ? a.topic.slice(0, 20) : null,
  } : null;
  return {
    reply: parsed.reply.trim(),
    mood: validMoods.includes(parsed.mood) ? parsed.mood : "idle",
    action,
  };
}

/* 🐝 মৌ-এর দৈনিক প্রশ্নের সীমা (Gemini-এর খরচ নিয়ন্ত্রণে) — mouUsage/{uid}-এ
   আজকের তারিখ আর কতবার প্রশ্ন হলো। সীমা বদলাতে চাইলে appConfig/mou ডকে
   {dailyAnon, dailyUser} বসালেই হবে, কোড বদলাতে হবে না। ফোন থেকে mouUsage
   পড়া/লেখা যায় না (rules-এ কোনো match নেই = সব বন্ধ), শুধু সার্ভার লেখে। */
// dailyIp — লগইন-পরিচয় ছাড়া আসা অনুরোধ এক ইন্টারনেট-ঠিকানা (IP) ধরে গোনা হয়; মোবাইল
// নেটওয়ার্কে অনেকে একই IP ভাগ করেন, তাই এই সীমা একটু বড়
const MOU_LIMIT_DEFAULT = { dailyAnon: 20, dailyUser: 60, dailyIp: 100 };
let __mouCfg = null, __mouCfgAt = 0;
async function mouLimits() {
  if (__mouCfg && Date.now() - __mouCfgAt < 5 * 60 * 1000) return __mouCfg;
  let c = {};
  try { const d = await db.collection("appConfig").doc("mou").get(); if (d.exists) c = d.data() || {}; } catch (e) { /* ডিফল্টই চলবে */ }
  __mouCfg = {
    dailyAnon: Number(c.dailyAnon) > 0 ? Number(c.dailyAnon) : MOU_LIMIT_DEFAULT.dailyAnon,
    dailyUser: Number(c.dailyUser) > 0 ? Number(c.dailyUser) : MOU_LIMIT_DEFAULT.dailyUser,
    dailyIp: Number(c.dailyIp) > 0 ? Number(c.dailyIp) : MOU_LIMIT_DEFAULT.dailyIp,
    // 💸 AI (Gemini) — ডিফল্ট বন্ধ, খরচ শূন্য। সুপার এডমিন appConfig/mou-তে
    // aiEnabled: true বসালে তবেই চালু (বাজারের মৌ, দোকানদারের মৌ, Messenger উত্তর, শপিং লিস্ট)।
    aiEnabled: c.aiEnabled === true,
  };
  __mouCfgAt = Date.now();
  return __mouCfg;
}
async function mouTakeQuota(uid, signedIn) {
  const lim = await mouLimits();
  const max = signedIn ? lim.dailyUser : (String(uid).startsWith("ip_") ? lim.dailyIp : lim.dailyAnon);
  const day = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10); // বাংলাদেশের তারিখ
  const ref = db.collection("mouUsage").doc(uid);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : {};
    const n = d.day === day ? Number(d.n) || 0 : 0;
    if (n >= max) return { ok: false, max, signedIn };
    tx.set(ref, { day, n: n + 1, updatedAt: FieldValue.serverTimestamp() });
    return { ok: true, left: max - n - 1, max };
  });
}
const mouTools = require("./mou-tools")({ db });
const { MOU_GUIDE, MOU_GUIDE_LINKS } = require("./mou-guide"); // 📘 মৌ-এর অ্যাপ গাইড (অ্যাপ কীভাবে চলে)
const mouFree = require("./mou-free")({ MOU_GUIDE }); // 🐝 বিনা খরচের মৌ (AI ছাড়া)

exports.mouChat = onCall({ secrets: [geminiApiKey] }, async (request) => {
  // 🔒 Security — সম্পূর্ণ open/anonymous কল আটকাতে অন্তত একটা বৈধ Firebase
  // Auth সেশন লাগবে (anonymous sign-in-ও চলবে — customer-কে জোর করে
  // লগইন করতে বলা হচ্ছে না, শুধু random/unauthenticated script যেন
  // সরাসরি এই ফাংশন কল করতে না পারে)
  /* 🐛 ঠিক করা (২৫ অক্টোবর ২০২৬): লগে দেখা গেল ফোন থেকে অনেক অনুরোধ লগইন-পরিচয়
     ছাড়াই আসছে ("auth":"MISSING") — তখন আগে এখানেই আটকে যেত, আর গ্রাহক শুধু
     "যোগাযোগ করা যাচ্ছে না" দেখতেন। এখন পরিচয় না থাকলেও মৌ উত্তর দেয়, তবে
     খরচ নিয়ন্ত্রণে সেই ইন্টারনেট-ঠিকানার (IP) জন্য দিনে অতিথির সীমা, আর নিজের
     অর্ডারের খবর শুধু লগইন করা গ্রাহক পান। */
  const ip = String((request.rawRequest && (request.rawRequest.headers["x-forwarded-for"] || request.rawRequest.ip)) || "unknown").split(",")[0].trim();
  const who = request.auth
    ? { uid: request.auth.uid, key: request.auth.uid }
    : { uid: null, key: "ip_" + require("crypto").createHash("sha256").update(ip).digest("hex").slice(0, 24) };
  const text = request.data && request.data.text;
  if (!text || typeof text !== "string" || !text.trim()) {
    throw new HttpsError("invalid-argument", "text (string) প্রয়োজন");
  }
  if (text.length > 500) {
    throw new HttpsError("invalid-argument", "বার্তাটা একটু ছোট করে লিখুন।");
  }

  // 🧠 Development #4 — history ক্লায়েন্ট থেকে আসা ঐচ্ছিক ডেটা, তাই অন্ধভাবে
  // বিশ্বাস না করে যাচাই/ছেঁকে নেওয়া হচ্ছে (shape ভুল হলে বা কেউ অস্বাভাবিক
  // বড় পেলোড পাঠালেও Gemini কলে যেন সমস্যা না হয়) — সর্বোচ্চ ১২টা টার্ন,
  // প্রতিটা মেসেজ সর্বোচ্চ ৫০০ ক্যারেক্টার
  const rawHistory = Array.isArray(request.data && request.data.history) ? request.data.history : [];
  const history = rawHistory
    .filter((h) => h && (h.role === "user" || h.role === "mou") && typeof h.text === "string" && h.text.trim())
    .slice(-12)
    .map((h) => ({ role: h.role, text: h.text.trim().slice(0, 500) }));

  // 🖼️ Development #5 — image ঐচ্ছিক, ক্লায়েন্ট থেকে আসা তাই এখানেও অন্ধভাবে
  // বিশ্বাস না করে shape/সাইজ/টাইপ যাচাই করা হচ্ছে। ক্লায়েন্ট WebP-এ
  // কম্প্রেস করেই পাঠায় (~১৫০KB টার্গেট, ৩৫০KB হার্ড ক্যাপ) — base64
  // এনকোডিং সাধারণত আসল সাইজের ~৪/৩ গুণ হয়, তাই এখানে ৬,00,000 ক্যারেক্টার
  // (~৪৫০KB raw) ক্যাপ যথেষ্ট নিরাপদ মার্জিন রাখে অথচ অস্বাভাবিক বড় পেলোড আটকায়
  const rawImage = request.data && request.data.image;
  const MOU_ALLOWED_IMAGE_TYPES = ["image/webp", "image/jpeg", "image/png"];
  let image = null;
  if (rawImage && typeof rawImage.data === "string" && typeof rawImage.mimeType === "string") {
    if (!MOU_ALLOWED_IMAGE_TYPES.includes(rawImage.mimeType)) {
      throw new HttpsError("invalid-argument", "ছবির ফরম্যাট সমর্থিত না।");
    }
    if (rawImage.data.length > 600000) {
      throw new HttpsError("invalid-argument", "ছবিটা অনেক বড় — একটু ছোট/সহজ ছবি চেষ্টা করুন।");
    }
    image = { mimeType: rawImage.mimeType, data: rawImage.data };
  }

  // 🔢 দৈনিক সীমা — লগইন করা গ্রাহক বেশি, অতিথি (anonymous) কম
  const tok = (request.auth && request.auth.token) || {};
  const signedIn = !!request.auth && !(tok.firebase && tok.firebase.sign_in_provider === "anonymous");
  let quota = { ok: true };
  try { quota = await mouTakeQuota(who.key, signedIn); } catch (e) { console.warn("mou quota:", String(e && e.message || e)); }
  if (!quota.ok) {
    return {
      reply: signedIn
        ? `আজ আমরা অনেক কথা বললাম (${String(quota.max).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[d])}টা প্রশ্ন)! 🐝 কাল আবার জিজ্ঞেস করবেন বন্ধু।`
        : `আজকের ${String(quota.max).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[d])}টা প্রশ্ন শেষ। 🐝 Google দিয়ে লগইন করলে আরও বেশি জিজ্ঞেস করতে পারবেন।`,
      mood: "idle", engine: "limit",
    };
  }
  // 📍 গ্রাহকের বাছা এলাকা (Bazar-এ যেটা বাছা আছে) — খোঁজা এই এলাকাতেই হবে
  const area = request.data && request.data.area && typeof request.data.area === "object" ? request.data.area : {};

  /* 💸 বিনা খরচের মৌ — AI বন্ধ থাকলে (ডিফল্ট) Gemini ডাকা হয় না।
     লেখা থেকে শব্দ দেখে বোঝা হয় কী চাই (functions/mou-free.js), তারপর একই
     আসল-ডেটা খোঁজা (mou-tools.js)। ছবি পাঠালে শুধু জানানো হয় যে এখন ছবি বোঝে না। */
  if (!(await mouLimits()).aiEnabled) {
    if (image && (!text.trim() || /এই ছবিতে কী দেখছ/.test(text))) {
      return { reply: "এখন আমি ছবি বুঝতে পারি না 🐝 জিনিসের নাম লিখে জিজ্ঞেস করুন।", mood: "idle", engine: "free", left: quota.left };
    }
    const r = mouFree.route(text.trim());
    if (r.help) {
      const ln = MOU_GUIDE_LINKS[r.topic];
      return { reply: r.reply, mood: "idle", engine: "free", action: "app_help",
        results: ln ? [{ kind: "link", name: ln.name, href: ln.href, icon: ln.icon }] : [], left: quota.left };
    }
    if (!r.action) return { reply: r.reply, mood: r.mood || "idle", engine: "free", left: quota.left };
    let tool = null;
    try { tool = await mouTools.run(r.action, { area, uid: who.uid, signedIn }); }
    catch (e) { console.warn(JSON.stringify({ event: "MOU_TOOL_FAILED", type: r.action.type, error: String(e && e.message || e) })); }
    if (!tool) return { reply: "এই মুহূর্তে বাজারে খুঁজে দেখতে পারলাম না, একটু পরে আবার জিজ্ঞেস করবেন? 🐝", mood: "idle", engine: "free", left: quota.left };
    let reply = mouTools.summary(tool.type, tool.results, r.action, tool.area);
    if (tool.type === "find_product" && tool.results && !tool.results.length) reply += "\n\n" + mouFree.EXAMPLES;
    return { reply, mood: tool.results && tool.results.length ? "happy" : "idle", engine: "free",
      action: tool.type, results: tool.results || [], left: quota.left };
  }

  const apiKey = geminiApiKey.value();
  if (!apiKey) {
    // 🛟 key সেট করা না থাকলেও ফাংশনটা crash না করে পরিষ্কার fallback দেয়
    console.warn(JSON.stringify({ event: "MOU_CHAT_NO_API_KEY" }));
    return { reply: "আমি এখন একটু ব্যস্ত আছি, একটু পরে আবার চেষ্টা করুন। 🐝", mood: "idle", engine: "fallback" };
  }

  try {
    const result = await mouGeminiReply(text.trim(), apiKey, history, image);
    // 🔎 গ্রাহক কিছু খুঁজলে আসল ডেটা — উত্তরের বাক্যও ডেটা থেকে বানানো (AI-এর দাম না)
    // 📘 "কীভাবে কাজ করে" — উত্তর গাইড থেকে Gemini-এর নিজের ভাষায়; সাথে সেই অংশ খোলার কার্ড
    if (result.action && result.action.type === "app_help") {
      const ln = MOU_GUIDE_LINKS[result.action.topic];
      console.log(JSON.stringify({ event: "MOU_CHAT_REPLIED", uid: who.uid, action: "app_help", topic: result.action.topic }));
      return {
        reply: result.reply.slice(0, 900), mood: result.mood, engine: "gemini-3.1-flash-lite", action: "app_help",
        results: ln ? [{ kind: "link", name: ln.name, href: ln.href, icon: ln.icon }] : [], left: quota.left,
      };
    }
    let tool = null;
    if (result.action) {
      try { tool = await mouTools.run(result.action, { area, uid: who.uid, signedIn }); }
      catch (e) { console.warn(JSON.stringify({ event: "MOU_TOOL_FAILED", type: result.action.type, error: String(e && e.message || e) })); }
    }
    console.log(JSON.stringify({
      event: "MOU_CHAT_REPLIED", uid: who.uid, historyLen: history.length, hasImage: !!image,
      action: result.action ? result.action.type : null, found: tool && tool.results ? tool.results.length : null,
    }));
    if (tool) {
      return {
        reply: mouTools.summary(tool.type, tool.results, result.action, tool.area),
        mood: tool.results && tool.results.length ? "happy" : "idle",
        engine: "gemini-3.1-flash-lite", action: tool.type, results: tool.results || [], left: quota.left,
      };
    }
    if (result.action) {
      return { reply: "এই মুহূর্তে বাজারে খুঁজে দেখতে পারলাম না, একটু পরে আবার জিজ্ঞেস করবেন? 🐝", mood: "idle", engine: "gemini-3.1-flash-lite", left: quota.left };
    }
    return { reply: result.reply, mood: result.mood, engine: "gemini-3.1-flash-lite", left: quota.left };
  } catch (e) {
    console.warn(JSON.stringify({ event: "MOU_CHAT_FAILED", error: String(e && e.message || e) }));
    // 🛟 Step 7 — error হলেও গ্রাহক খালি হাতে ফেরত যান না, একটা উষ্ণ fallback বার্তা পান
    return { reply: "দুঃখিত বন্ধু, এই মুহূর্তে ঠিক বুঝতে পারলাম না। আবার বলবেন? 🐝", mood: "idle", engine: "fallback" };
  }
});

/* ==================== ✈️ Smart Flight Tracking ====================
   পুরোপুরি স্বতন্ত্র একটা Aviation Information ফিচার — Bazar/Shop/Order/
   Delivery/Market-এর সাথে কোনো সম্পর্ক নেই, ডেটা মডেল বা লজিক কোথাও
   ছোঁয়নি। AviationStack API key কখনো ক্লায়েন্টে যায় না — শুধু এই Cloud
   Function-এর ভেতরে সার্ভার-সাইড ব্যবহার হয় (Secrets Manager)। ফলাফল
   Firestore flightCache-এ সংরক্ষণ হয় যাতে একই সার্চ বারবার করলে বারবার
   API কল না লাগে (cost বাঁচানোর জন্য)। Login বাধ্যতামূলক না — Public
   User-ও সার্চ করতে পারবেন। এই ধাপে শুধু Search → Result → Details —
   Saved Flights/Watch/Notification/Airport module/Mou flight-intent/
   rate-limiting ইচ্ছাকৃতভাবে বাদ (পরের ধাপে হবে)। */

// ফ্লাইট নম্বর normalize/validate: "SV 123" / "sv123" → "SV123"
function normalizeFlightNumber(raw) {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/.test(cleaned)) return null;
  return cleaned;
}

// এয়ারপোর্ট IATA কোড normalize/validate: "dac" → "DAC" (ঠিক ৩ অক্ষর)
function normalizeIata(raw) {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(cleaned)) return null;
  return cleaned;
}

// YYYY-MM-DD ফরম্যাট validate
function normalizeDateStr(raw) {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return null;
  return cleaned;
}

// AviationStack-এর flight_status → App-এর normalized status
const FLIGHT_STATUS_MAP = {
  scheduled: "scheduled",
  active: "active",
  landed: "landed",
  cancelled: "cancelled",
  incident: "cancelled",
  diverted: "diverted",
};

// ফ্লাইট status + সময় থেকে একটা আনুমানিক timeline-stage বের করা হয় (Scheduled
// → Boarding → Departed → In Air → Approaching → Landed)। ⚠️ AviationStack
// সরাসরি "boarding"/"approaching" দেয় না — এগুলো সময়ের ভিত্তিতে আনুমানিক
// (best-effort), UI-তে এই দুইটা stage কে হালকাভাবে দেখানো উচিত (নিশ্চিত না)।
function deriveFlightStage(status, dep, arr) {
  const now = Date.now();
  if (status === "cancelled") return "cancelled";
  if (status === "diverted") return "diverted";
  if (status === "landed") return "landed";
  if (status === "active") {
    const arrEstimated = arr.estimated ? new Date(arr.estimated).getTime() : null;
    if (arrEstimated && arrEstimated - now <= 30 * 60 * 1000 && arrEstimated - now > -20 * 60 * 1000) {
      return "approaching"; // আনুমানিক — অবতরণের প্রায় ৩০ মিনিটের মধ্যে
    }
    return "in_air";
  }
  if (status === "scheduled") {
    const depScheduled = dep.scheduled ? new Date(dep.scheduled).getTime() : null;
    if (depScheduled && depScheduled - now <= 45 * 60 * 1000 && depScheduled - now > 0) {
      return "boarding"; // আনুমানিক — ছাড়ার প্রায় ৪৫ মিনিট আগে
    }
    return "scheduled";
  }
  return "unknown";
}

// AviationStack-এর raw রেসপন্স → App-এর standard (flat) normalized flight object
function normalizeAviationstackFlight(raw) {
  const dep = raw.departure || {};
  const arr = raw.arrival || {};
  const airline = raw.airline || {};
  const aircraft = raw.aircraft || {};
  const live = raw.live || {}; // 🛰️ শুধু AviationStack-এর Real-Time প্ল্যানে পাওয়া যায়, না থাকলে সব null
  const status = FLIGHT_STATUS_MAP[String(raw.flight_status || "").toLowerCase()] || "unknown";

  const flightNumber = (raw.flight && (raw.flight.iata || raw.flight.icao)) || null;

  const normalized = {
    flightNumber,
    airline: airline.name || null,
    status,

    departureAirport: dep.airport || null,
    departureIata: dep.iata || null,
    arrivalAirport: arr.airport || null,
    arrivalIata: arr.iata || null,

    scheduledDeparture: dep.scheduled || null,
    estimatedDeparture: dep.estimated || null,
    actualDeparture: dep.actual || null,
    scheduledArrival: arr.scheduled || null,
    estimatedArrival: arr.estimated || null,
    actualArrival: arr.actual || null,

    departureTerminal: dep.terminal || null,
    departureGate: dep.gate || null,
    arrivalTerminal: arr.terminal || null,
    arrivalGate: arr.gate || null,

    aircraft: aircraft.registration || aircraft.icao || null,
    // 🕒 বিমানবন্দরের সময়-অঞ্চল (যেমন "Asia/Dhaka") — ঘড়ি দেখে আনুমানিক হিসাবের জন্য
    departureTz: dep.timezone || null,
    arrivalTz: arr.timezone || null,

    // 🛰️ Live position — শুধু flight active থাকা অবস্থায়, এবং শুধু
    // AviationStack-এর Real-Time Flight Tracking প্ল্যানে পাওয়া যায়
    latitude: live.latitude != null ? live.latitude : null,
    longitude: live.longitude != null ? live.longitude : null,
    altitude: live.altitude != null ? live.altitude : null,
    speed: live.speed_horizontal != null ? live.speed_horizontal : null,
    heading: live.direction != null ? live.direction : null,

    updatedAt: Date.now(),
  };
  normalized.stage = deriveFlightStage(status, dep, arr);

  // 🟡 Delayed — API সরাসরি "delayed" status দেয় না, তাই scheduled বনাম
  // estimated সময়ের পার্থক্য থেকে বের করা হয় (এখনো ছাড়েনি হলে departure
  // দিয়ে, ছেড়ে গেছে/আকাশে থাকলে arrival দিয়ে) — ১৫ মিনিট বা বেশি হলে delayed
  const relevantScheduled = normalized.actualDeparture ? normalized.scheduledArrival : normalized.scheduledDeparture;
  const relevantEstimated = normalized.actualDeparture ? normalized.estimatedArrival : normalized.estimatedDeparture;
  let delayMinutes = null;
  if (relevantScheduled && relevantEstimated) {
    const diffMs = new Date(relevantEstimated).getTime() - new Date(relevantScheduled).getTime();
    if (Number.isFinite(diffMs)) delayMinutes = Math.round(diffMs / 60000);
  }
  normalized.delayMinutes = delayMinutes;
  normalized.isDelayed = (status === "scheduled" || status === "active") && delayMinutes != null && delayMinutes >= 15;

  return normalized;
}

/* ==================== ✈️ ফ্লাইট — মাসে ১০০ অনুরোধে চালানোর নিয়ম (২৬ অক্টোবর ২০২৬) ====================
   AviationStack-এর ফ্রি প্ল্যানে মাসে ১০০টা অনুরোধ। তাই:
   ১) একটা ফ্লাইট (নম্বর + তারিখ) সর্বোচ্চ ৩ বার API — সাধারণত ২ বার:
      • প্রথমবার: সেদিন প্রথম যে খোঁজেন। তথ্য flightCache-এ থাকে, বাকি সবাই
        (২৪৯ জন যাত্রী/ড্রাইভার) সেখান থেকেই পান — API খরচ হয় না।
      • দ্বিতীয়বার: কেউ চাপলে না — সার্ভার নিজে, নামার সময়ের ~২৫ মিনিট পরে
        (কোথায় নামল, কখন নামল জানতে)। তখনো না নামলে নতুন সময়ের পরে ৩য় বার।
   ২) মাঝের সময়টা ফোনের ঘড়ি দেখে হিসাব ("আনুমানিক ২ ঘণ্টা বাকি") — API ছাড়া।
   ৩) নামার/বাতিলের খবর যাঁরা ফ্লাইটটা সেভ করে নজরে রেখেছেন সবাইকে একসাথে।
   ৪) মাসের গোনা: flightUsage/{YYYY-MM}। নতুন ফ্লাইটের প্রথম খোঁজা ৯০ পর্যন্ত;
      বাকি ১০টা চলমান ফ্লাইটের পরের খবরের জন্য রাখা। appConfig/flight-এ
      {monthlyLimit, reserve} বসিয়ে বদলানো যায়।
   ৫) ফ্রি প্ল্যানে শুধু আজকের ফ্লাইট — অন্য তারিখ চাইলে API না ডেকেই জানানো হয়। */

const FLIGHT_MAX_HITS = 3;
const FLIGHT_AFTER_ARRIVAL_MS = 25 * 60 * 1000;

async function flightLimits() {
  let c = {};
  try { const d = await db.collection("appConfig").doc("flight").get(); if (d.exists) c = d.data() || {}; } catch (e) { /* ডিফল্ট */ }
  const monthlyLimit = Number(c.monthlyLimit) > 0 ? Number(c.monthlyLimit) : 100;
  const reserve = Number(c.reserve) >= 0 && c.reserve != null ? Number(c.reserve) : 10;
  return { monthlyLimit, reserve };
}
/* kind: "first" (নতুন ফ্লাইট) | "followup" (চলমান ফ্লাইটের পরের খবর) */
async function flightTakeBudget(kind) {
  const lim = await flightLimits();
  const month = new Date().toISOString().slice(0, 7);
  const ref = db.collection("flightUsage").doc(month);
  return db.runTransaction(async (t) => {
    const d = await t.get(ref);
    const n = d.exists ? Number(d.data().n) || 0 : 0;
    const cap = kind === "first" ? lim.monthlyLimit - lim.reserve : lim.monthlyLimit;
    if (n >= cap) return { ok: false, n, cap };
    t.set(ref, { n: n + 1, [kind]: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { ok: true, n: n + 1, cap };
  });
}

/* বিমানবন্দরের স্থানীয় সময় ("2026-10-26T14:30:00+00:00" — শেষের +00:00 ভুল) → আসল UTC ms */
function flightLocalToUtcMs(iso, tz) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return null;
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (!tz) return guess; // সময়-অঞ্চল জানা না থাকলে যা আছে তাই
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(guess)).reduce((o, p) => (o[p.type] = p.value, o), {});
    const asLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
    return guess - (asLocal - guess);
  } catch (e) { return guess; }
}
function flightTimes(f) {
  const dep = flightLocalToUtcMs(f.actualDeparture || f.estimatedDeparture || f.scheduledDeparture, f.departureTz);
  const arr = flightLocalToUtcMs(f.actualArrival || f.estimatedArrival || f.scheduledArrival, f.arrivalTz);
  return { dep, arr };
}

/* ঘড়ি দেখে এখনকার আনুমানিক অবস্থা — API ছাড়া। চূড়ান্ত অবস্থায় (নেমেছে/বাতিল) কিছু বদলায় না। */
function flightWithClock(f) {
  const out = Object.assign({}, f);
  if (!["scheduled", "active", "unknown"].includes(f.status)) { out.clock = null; return out; }
  const { dep, arr } = flightTimes(f);
  const now = Date.now();
  const bnNum = (n) => String(n).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);
  const dur = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); const h = Math.floor(m / 60); return (h ? bnNum(h) + " ঘণ্টা " : "") + bnNum(m % 60) + " মিনিট"; };
  let clock = null;
  if (dep && now < dep) {
    out.stage = dep - now <= 45 * 60 * 1000 ? "boarding" : "scheduled";
    clock = { phase: "before", text: `ছাড়তে আনুমানিক ${dur(dep - now)} বাকি` };
  } else if (dep && arr && now < arr) {
    out.stage = arr - now <= 30 * 60 * 1000 ? "approaching" : "in_air";
    clock = { phase: "air", progress: Math.min(1, Math.max(0, (now - dep) / (arr - dep))), text: `✈️ আকাশে (আনুমানিক) — নামতে প্রায় ${dur(arr - now)} বাকি` };
  } else if (arr && now >= arr) {
    out.stage = "approaching";
    clock = { phase: "due", progress: 1, text: "🛬 নামার সময় হয়ে গেছে — নিশ্চিত খবর কিছুক্ষণের মধ্যে আসবে" };
  }
  if (clock) clock.estimate = true;
  out.clock = clock;
  return out;
}
function flightIsFinal(status) { return ["landed", "cancelled", "diverted"].includes(status); }
function flightNextHitAt(f, hits) {
  if (flightIsFinal(f.status) || hits >= FLIGHT_MAX_HITS) return null;
  const { arr } = flightTimes(f);
  const now = Date.now();
  if (arr && arr + FLIGHT_AFTER_ARRIVAL_MS > now) return Timestamp.fromMillis(arr + FLIGHT_AFTER_ARRIVAL_MS);
  return Timestamp.fromMillis(now + 60 * 60 * 1000); // সময় জানা নেই/পার হয়ে গেছে — ১ ঘণ্টা পরে
}

async function flightCallApi(params, apiKey) {
  const q = new URLSearchParams(Object.assign({ access_key: apiKey }, params));
  let apiRes;
  try { apiRes = await fetch(`https://api.aviationstack.com/v1/flights?${q.toString()}`); }
  catch (e) { throw new HttpsError("unavailable", "বর্তমানে ফ্লাইট তথ্য পাওয়া যাচ্ছে না। কিছুক্ষণ পরে আবার চেষ্টা করুন।"); }
  if (apiRes.status === 429) throw new HttpsError("resource-exhausted", "এই মুহূর্তে অনেক অনুরোধ হচ্ছে। একটু পরে আবার চেষ্টা করুন।");
  if (!apiRes.ok) throw new HttpsError("unavailable", "বর্তমানে ফ্লাইট তথ্য পাওয়া যাচ্ছে না। কিছুক্ষণ পরে আবার চেষ্টা করুন।");
  let json; try { json = await apiRes.json(); } catch (e) { throw new HttpsError("unavailable", "বর্তমানে ফ্লাইট তথ্য পাওয়া যাচ্ছে না।"); }
  if (json.error) {
    const code = String((json.error && (json.error.code || json.error.type)) || "");
    console.warn(JSON.stringify({ event: "FLIGHT_API_LOGICAL_ERROR", code }));
    if (/usage_limit|limit_reached/i.test(code)) throw new HttpsError("resource-exhausted", "এই মাসের ফ্লাইট-তথ্যের সীমা শেষ — নতুন মাসে আবার পাওয়া যাবে।");
    if (/invalid_access_key|missing_access_key|inactive_user/i.test(code)) throw new HttpsError("unavailable", "ফ্লাইট সার্ভিসের চাবি (API key) ঠিক নেই — অ্যাডমিনকে জানান।");
    throw new HttpsError("unavailable", "বর্তমানে ফ্লাইট তথ্য পাওয়া যাচ্ছে না।");
  }
  return Array.isArray(json.data) ? json.data : [];
}

exports.searchFlight = onCall({ secrets: [aviationstackApiKey] }, async (request) => {
  if (!request.auth || (request.auth.token && request.auth.token.firebase && request.auth.token.firebase.sign_in_provider === "anonymous")) {
    throw new HttpsError("unauthenticated", "ফ্লাইট দেখতে আগে লগইন করুন।");
  }
  const data = request.data || {};
  const flightNumber = normalizeFlightNumber(data.flightNumber);
  const depIata = normalizeIata(data.departureIata);
  const arrIata = normalizeIata(data.arrivalIata);
  const flightDate = normalizeDateStr(data.flightDate);
  if (!flightNumber && !(depIata && arrIata)) {
    throw new HttpsError("invalid-argument", "সঠিক ফ্লাইট নম্বর (যেমনঃ SV804) অথবা Departure ও Arrival Airport কোড (যেমনঃ JED → DAC) দিন।");
  }
  const todayKey = new Date().toISOString().slice(0, 10);
  const dhakaKey = new Date(Date.now() + 6 * 3600000).toISOString().slice(0, 10);
  if (flightDate && flightDate !== todayKey && flightDate !== dhakaKey) {
    throw new HttpsError("failed-precondition", "শুধু আজকের ফ্লাইট দেখা যায়। ফ্লাইটের দিন আবার খুঁজুন। ✈️");
  }

  const cacheKey = flightNumber ? `fn_${flightNumber}_${todayKey}` : `route_${depIata}_${arrIata}_${todayKey}`;
  const cacheRef = db.collection("flightCache").doc(cacheKey);

  // ১) আগে কেউ খুঁজে থাকলে — সেখান থেকেই (API খরচ নেই)
  const fromCache = async () => {
    const d = await cacheRef.get();
    if (!d.exists || !Array.isArray(d.data().data) || !d.data().data.length) return null;
    const c = d.data();
    // রুট-খোঁজা থেকে আসা তথ্য, এখন কেউ নম্বর দিয়ে খুঁজলেন → পরের খবরের সময় ঠিক করা
    if (flightNumber && !c.interest && !c.final) {
      const nh = flightNextHitAt(c.data[0], Number(c.hits) || 0);
      await cacheRef.set({ interest: true, nextHitAt: nh }, { merge: true }).catch(() => {});
    }
    return { flights: c.data.map(flightWithClock), source: "cache", hits: Number(c.hits) || 0, final: !!c.final,
      nextHitAt: c.nextHitAt && c.nextHitAt.toMillis ? c.nextHitAt.toMillis() : null };
  };
  const cached = await fromCache();
  if (cached) return cached;

  // ২) একসাথে দুজন খুঁজলে একবারই API — যে আগে "দখল" নেন তিনি ডাকেন, বাকিরা অপেক্ষা করেন
  const claimed = await db.runTransaction(async (t) => {
    const d = await t.get(cacheRef);
    if (d.exists && d.data().pendingAt && Date.now() - d.data().pendingAt.toMillis() < 25000) return false;
    t.set(cacheRef, { pendingAt: Timestamp.now() }, { merge: true });
    return true;
  });
  if (!claimed) {
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const c2 = await fromCache();
      if (c2) return c2;
    }
    throw new HttpsError("unavailable", "একটু পরে আবার চেষ্টা করুন।");
  }

  const release = () => cacheRef.set({ pendingAt: FieldValue.delete() }, { merge: true }).catch(() => {});
  const apiKey = aviationstackApiKey.value();
  if (!apiKey) { await release(); throw new HttpsError("unavailable", "বর্তমানে ফ্লাইট তথ্য পাওয়া যাচ্ছে না।"); }

  const budget = await flightTakeBudget("first");
  if (!budget.ok) {
    await release();
    throw new HttpsError("resource-exhausted", "এই মাসে নতুন ফ্লাইট খোঁজার সীমা শেষ। ✈️ আগে যে ফ্লাইটগুলো খোঁজা হয়েছে সেগুলো দেখা যাবে; নতুন মাসে আবার খোঁজা যাবে।");
  }

  let results;
  try {
    const params = {};
    if (flightNumber) params.flight_iata = flightNumber;
    if (depIata) params.dep_iata = depIata;
    if (arrIata) params.arr_iata = arrIata;
    results = await flightCallApi(params, apiKey);
  } catch (e) { await release(); throw e; }
  if (!results.length) {
    await cacheRef.set({ pendingAt: FieldValue.delete(), emptyAt: Timestamp.now() }, { merge: true }).catch(() => {});
    throw new HttpsError("not-found", "আজ এই ফ্লাইটের কোনো তথ্য পাওয়া যায়নি। নম্বরটা আবার দেখে নিন।");
  }

  const list = results.slice(0, 20).map((r) => Object.assign(normalizeAviationstackFlight(r), { flightDate: todayKey }));
  const main = list[0];
  const hits = 1;
  await cacheRef.set({
    cacheKey, flightDate: todayKey, data: list, hits, interest: !!flightNumber,
    final: flightNumber ? flightIsFinal(main.status) : true, // রুটের তালিকার নিজের পরের খবর নেই
    nextHitAt: flightNumber ? flightNextHitAt(main, hits) : null,
    cachedAt: FieldValue.serverTimestamp(), lastApiUpdate: FieldValue.serverTimestamp(), pendingAt: FieldValue.delete(),
  }, { merge: true });

  // রুট-খোঁজায় আসা প্রতিটা ফ্লাইট আলাদা করে জমা — পরে নম্বর দিয়ে খুঁজলে API লাগবে না
  if (!flightNumber) {
    await Promise.all(list.filter((f) => f.flightNumber).map((f) => {
      const ref = db.collection("flightCache").doc(`fn_${f.flightNumber}_${todayKey}`);
      return db.runTransaction(async (t) => {
        const d = await t.get(ref);
        if (d.exists && Array.isArray(d.data().data) && d.data().data.length) return;
        t.set(ref, { cacheKey: ref.id, flightDate: todayKey, data: [f], hits: 0, interest: false, final: flightIsFinal(f.status),
          nextHitAt: null, cachedAt: FieldValue.serverTimestamp(), lastApiUpdate: FieldValue.serverTimestamp(), fromRoute: true }, { merge: true });
      }).catch(() => {});
    }));
  }
  console.log(JSON.stringify({ event: "FLIGHT_API_FIRST", cacheKey, monthUsed: budget.n }));
  return { flights: list.map(flightWithClock), source: "live", hits };
});

/* ==================== 🔔 নজরে রাখা ফ্লাইট — পরের খবর (সার্ভার নিজে, ৫ মিনিট পরপর দেখে) ====================
   flightCache-এ যেসব ফ্লাইটের nextHitAt পার হয়েছে শুধু সেগুলোর জন্য API — সাধারণত
   নামার সময়ের ~২৫ মিনিট পরে একবার। খবর বদলালে যাঁরা ফ্লাইটটা সেভ করে
   নজর চালু রেখেছেন (customers/{uid}/savedFlights) সবাইকে নোটিফিকেশন। */
function flightChangeNotificationText(flight) {
  const where = flight.arrivalAirport || flight.arrivalIata || "";
  if (flight.status === "cancelled") return { title: "🔴 ফ্লাইট বাতিল হয়েছে", body: `${flight.flightNumber} ফ্লাইটটা বাতিল করা হয়েছে।` };
  if (flight.status === "landed") return { title: "🛬 ফ্লাইট নেমেছে", body: `${flight.flightNumber} ${where ? where + "-এ " : ""}নেমেছে।` };
  if (flight.status === "diverted") return { title: "↪️ ফ্লাইট অন্য জায়গায় নেমেছে", body: `${flight.flightNumber}-এর গন্তব্য বদলেছে — ${where || "বিস্তারিত দেখুন"}।` };
  if (flight.isDelayed) return { title: "🟡 ফ্লাইট দেরিতে", body: `${flight.flightNumber} প্রায় ${flight.delayMinutes} মিনিট দেরিতে চলছে।` };
  if (flight.status === "active") return { title: "🟢 ফ্লাইট আকাশে", body: `${flight.flightNumber} এখনো উড়ছে।` };
  return { title: "✈️ ফ্লাইটের খবর", body: `${flight.flightNumber}-এর সর্বশেষ তথ্য দেখুন।` };
}

exports.flightFollowups = onSchedule({ schedule: "every 5 minutes", secrets: [aviationstackApiKey] }, async () => {
  const apiKey = aviationstackApiKey.value();
  if (!apiKey) return;
  let due;
  try {
    due = await db.collection("flightCache").where("nextHitAt", "<=", Timestamp.now()).limit(5).get();
  } catch (e) { console.warn(JSON.stringify({ event: "FLIGHT_FOLLOWUP_QUERY_FAILED", error: String(e && e.message || e) })); return; }
  for (const doc of due.docs) {
    const c = doc.data();
    const old = Array.isArray(c.data) && c.data[0];
    const hits = Number(c.hits) || 0;
    if (!old || !old.flightNumber || c.final || hits >= FLIGHT_MAX_HITS) { await doc.ref.update({ nextHitAt: null }).catch(() => {}); continue; }
    // দখল — একই ফ্লাইটে দুবার না
    const ok = await db.runTransaction(async (t) => {
      const d = await t.get(doc.ref);
      const nh = d.data().nextHitAt;
      if (!nh || nh.toMillis() > Date.now()) return false;
      t.update(doc.ref, { nextHitAt: null });
      return true;
    }).catch(() => false);
    if (!ok) continue;
    const budget = await flightTakeBudget("followup");
    if (!budget.ok) { console.warn(JSON.stringify({ event: "FLIGHT_FOLLOWUP_NO_BUDGET", id: doc.id })); continue; }
    let f;
    try {
      const res = await flightCallApi({ flight_iata: old.flightNumber }, apiKey);
      if (!res.length) continue;
      f = Object.assign(normalizeAviationstackFlight(res[0]), { flightDate: c.flightDate });
    } catch (e) { console.warn(JSON.stringify({ event: "FLIGHT_FOLLOWUP_API_FAILED", id: doc.id, error: String(e && e.message || e) })); continue; }
    const newHits = hits + 1;
    const final = flightIsFinal(f.status);
    await doc.ref.set({ data: [f], hits: newHits, final, nextHitAt: final ? null : flightNextHitAt(f, newHits),
      lastApiUpdate: FieldValue.serverTimestamp() }, { merge: true });
    console.log(JSON.stringify({ event: "FLIGHT_API_FOLLOWUP", id: doc.id, status: f.status, hits: newHits, monthUsed: budget.n }));

    // 🔔 নজরে রাখা সবাইকে
    try {
      const snap = await db.collectionGroup("savedFlights")
        .where("trackingEnabled", "==", true).where("flightDate", "==", c.flightDate).get();
      for (const s of snap.docs) {
        const sv = s.data();
        if (sv.flightNumber !== f.flightNumber && sv.flightNumber !== old.flightNumber) continue;
        const customerUid = s.ref.parent.parent && s.ref.parent.parent.id;
        if (!customerUid) continue;
        const changed = f.status !== sv.lastKnownStatus || f.estimatedArrival !== sv.lastKnownEstimatedArrival || f.arrivalIata !== sv.lastKnownArrivalIata;
        const upd = { lastKnownStatus: f.status, lastKnownEstimatedArrival: f.estimatedArrival, lastKnownArrivalIata: f.arrivalIata || null,
          lastKnownEstimatedDeparture: f.estimatedDeparture, lastKnownGate: f.departureGate, lastCheckedAt: FieldValue.serverTimestamp() };
        if (final) upd.trackingEnabled = false;
        await s.ref.update(upd).catch(() => {});
        if (changed || final) {
          const { title, body } = flightChangeNotificationText(f);
          await sendFcmToCustomer(customerUid, title, body, { type: "flight-update", flightNumber: f.flightNumber || "", flightDate: c.flightDate });
        }
      }
    } catch (e) { console.warn(JSON.stringify({ event: "FLIGHT_NOTIFY_FAILED", error: String(e && e.message || e) })); }
  }
});

/* 👥 দোকানের স্টাফ (সাব-ইউজার) — মালিক ব্লক / আনব্লক / ডিলিট করতে পারেন।
   স্টাফ চলে গেলে তাঁর লগইন যেন আর কাজ না করে: ব্লকে Firebase লগইন বন্ধ + সেশন বাতিল + users/members ডকে blocked চিহ্ন
   (firestore.rules-এর myShopId() blocked দেখলে খালি ফেরায়, তাই বৈধ টোকেন থাকলেও দোকানের ডেটা পড়া-লেখা বন্ধ)।
   ডিলিটে members + users ডক আর Firebase লগইন মুছে যায়। দোকানের আগের বিক্রি/খাতা অক্ষত থাকে।
   শুধু ওই দোকানের নিজের মালিক (বা সুপার-অ্যাডমিন) পারেন; মালিক নিজেকে বা অন্য রোলের কাউকে পারেন না। */
exports.shopStaffAction = onCall(async (request) => {
  try {
    const callerUid = request.auth && request.auth.uid;
    if (!callerUid) throw new HttpsError("unauthenticated", "লগইন করা নেই।");
    const { targetUid, action } = request.data || {};
    if (!targetUid || !["block", "unblock", "delete"].includes(action)) {
      throw new HttpsError("invalid-argument", "targetUid ও action (block/unblock/delete) দিতে হবে।");
    }
    if (targetUid === callerUid) throw new HttpsError("permission-denied", "নিজের অ্যাকাউন্টে এটা করা যাবে না।");

    const isSuper = (await db.collection("superadmins").doc(callerUid).get()).exists;
    const cu = await db.collection("users").doc(callerUid).get();
    const c = cu.exists ? cu.data() : {};
    if (!isSuper && !(c.role === "admin" && c.shopId)) throw new HttpsError("permission-denied", "শুধু দোকানের মালিক এটা করতে পারবেন।");

    const tu = await db.collection("users").doc(targetUid).get();
    const t = tu.exists ? tu.data() : null;
    const shopId = isSuper ? (t && t.shopId) : c.shopId;
    if (!shopId) throw new HttpsError("not-found", "দোকান পাওয়া যায়নি।");
    const memRef = db.collection("shops").doc(shopId).collection("members").doc(targetUid);
    const mem = await memRef.get();
    const isStaff = (t && t.role === "subuser" && t.shopId === shopId) || (mem.exists && mem.data().role === "subuser");
    if (!isStaff) throw new HttpsError("permission-denied", "এটা আপনার দোকানের কোনো স্টাফ নন।");

    const auth = getAuth();
    if (action === "block") {
      const mark = { blocked: true, blockedAt: FieldValue.serverTimestamp(), blockedBy: callerUid };
      await db.collection("users").doc(targetUid).set(mark, { merge: true });
      await memRef.set(mark, { merge: true });
      try { await auth.updateUser(targetUid, { disabled: true }); await auth.revokeRefreshTokens(targetUid); }
      catch (e) { if (e.code !== "auth/user-not-found") throw e; }
    } else if (action === "unblock") {
      const clear = { blocked: false, blockedAt: FieldValue.delete(), blockedBy: FieldValue.delete() };
      await db.collection("users").doc(targetUid).set(clear, { merge: true });
      await memRef.set(clear, { merge: true });
      try { await auth.updateUser(targetUid, { disabled: false }); }
      catch (e) { if (e.code !== "auth/user-not-found") throw e; }
    } else {
      await memRef.delete().catch(() => {});
      await db.collection("users").doc(targetUid).delete().catch(() => {});
      try { await auth.deleteUser(targetUid); }
      catch (e) { if (e.code !== "auth/user-not-found") throw new HttpsError("internal", "ডেটা মুছেছে, কিন্তু লগইন মুছতে সমস্যা: " + e.message); }
    }
    await db.collection("adminAudit").add({ action: "staff_" + action, byUid: callerUid, targetUid, shopId, at: FieldValue.serverTimestamp() }).catch(() => {});
    return { success: true, action, targetUid };
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("shopStaffAction ব্যর্থ:", err);
    throw new HttpsError("internal", "করা যায়নি — " + (err && err.message ? err.message : String(err)));
  }
});

exports.deleteAccount = onCall(async (request) => {
  try {
    const callerUid = request.auth && request.auth.uid;
    if (!callerUid) {
      throw new HttpsError("unauthenticated", "লগইন করা নেই।");
    }

    const superAdminDoc = await db.collection("superadmins").doc(callerUid).get();
    if (!superAdminDoc.exists) {
      throw new HttpsError("permission-denied", "শুধু সুপার অ্যাডমিন অ্যাকাউন্ট ডিলিট করতে পারবেন।");
    }

    const { targetUid, accountType } = request.data || {};
    if (!targetUid || !["shop", "agent", "rider", "driver", "restaurant", "tailor"].includes(accountType)) {
      throw new HttpsError("invalid-argument", "targetUid ও accountType (shop/agent/rider/driver/restaurant/tailor) দিতে হবে।");
    }

    // 🔐 যার লগইন মুছতে হবে — দোকানের মালিকের uid দোকানের আইডি থেকে আলাদা হতে পারে
    const authUids = new Set([targetUid]);
    if (accountType === "shop") {
      const sd = await db.collection("shops").doc(targetUid).get();
      if (sd.exists && sd.data().ownerUid) authUids.add(sd.data().ownerUid);
      await db.recursiveDelete(db.collection("shops").doc(targetUid));
    } else if (accountType === "restaurant") {
      // 🍽️ রেস্টুরেন্ট — মেনু, বিল সব সাবকালেকশনসহ
      await db.recursiveDelete(db.collection("restaurants").doc(targetUid));
    } else if (accountType === "tailor") {
      // 🧵 সেলাই ঘর — দোকান, ডিজাইনগুলো (আলাদা ঘরে থাকে) সব
      await db.recursiveDelete(db.collection("tailors").doc(targetUid));
      const ds = await db.collection("tailorDesigns").where("tailorId", "==", targetUid).limit(500).get();
      await Promise.all(ds.docs.map((d) => db.recursiveDelete(d.ref)));
    } else if (accountType === "agent") {
      await db.recursiveDelete(db.collection("agents").doc(targetUid));
    } else if (accountType === "rider") {
      await db.recursiveDelete(db.collection("riders").doc(targetUid));
    } else if (accountType === "driver") {
      await db.recursiveDelete(db.collection("transportDrivers").doc(targetUid));
    }
    // 💰 ক্রেডিট/সাবস্ক্রিপশনের খাতা আর এজেন্টের স্টকও
    await db.recursiveDelete(db.collection("billing").doc(targetUid)).catch(() => {});
    if (accountType === "agent") await db.recursiveDelete(db.collection("agentStock").doc(targetUid)).catch(() => {});

    for (const uid of authUids) {
      await db.collection("users").doc(uid).delete().catch(() => {});
      try {
        await getAuth().deleteUser(uid);
      } catch (e) {
        if (e.code !== "auth/user-not-found") {
          throw new HttpsError("internal", "Firestore ডেটা মুছে গেছে, কিন্তু Auth অ্যাকাউন্ট মুছতে সমস্যা হয়েছে: " + e.message);
        }
      }
    }
    await db.collection("adminAudit").add({ action: "deleteAccount", byUid: callerUid, targetUid, accountType, at: FieldValue.serverTimestamp() }).catch(() => {});

    return { success: true, deletedUid: targetUid, accountType };
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("deleteAccount ব্যর্থ হয়েছে:", err);
    throw new HttpsError("internal", "ডিলিট করা যায়নি — " + (err && err.message ? err.message : String(err)));
  }
});

// 📧 সুপার-এডমিন ইমেইল-ওভাররাইড — যেসব দোকান-মালিকের ইমেইল ভুল/ভুয়া বা
// পাসওয়ার্ডও ভুলে গেছেন (তাই নিজে login.html-এর "ইমেইল পরিবর্তন" ফর্ম
// ব্যবহার করতে পারবেন না), তাদের জন্য সুপার-এডমিন সরাসরি (Admin SDK দিয়ে,
// ক্লায়েন্ট SDK থেকে অন্য কারো ইমেইল বদলানো সম্ভব না বলে) ইমেইল ঠিক করে
// দিতে পারবেন। সুপার-এডমিন এখানে দোকানদারের পরিচয় ইতিমধ্যে (ফোনে/সরাসরি)
// যাচাই করে নিয়েছেন ধরে নেওয়া হয় — তাই emailVerified সরাসরি true করে
// দেওয়া হচ্ছে, দোকানদারকে আবার লিংকে ক্লিক করতে হবে না।
exports.adminUpdateShopOwnerEmail = onCall(async (request) => {
  try {
    const callerUid = request.auth && request.auth.uid;
    if (!callerUid) {
      throw new HttpsError("unauthenticated", "লগইন করা নেই।");
    }

    const superAdminDoc = await db.collection("superadmins").doc(callerUid).get();
    if (!superAdminDoc.exists) {
      throw new HttpsError("permission-denied", "শুধু সুপার অ্যাডমিন এই কাজ করতে পারবেন।");
    }

    const { shopId, newEmail } = request.data || {};
    const normalizedEmail = String(newEmail || "").trim().toLowerCase();
    if (!shopId || !normalizedEmail || !normalizedEmail.includes("@")) {
      throw new HttpsError("invalid-argument", "shopId ও সঠিক newEmail দিতে হবে।");
    }

    const shopDoc = await db.collection("shops").doc(shopId).get();
    if (!shopDoc.exists) {
      throw new HttpsError("not-found", "এই দোকান খুঁজে পাওয়া যায়নি।");
    }
    const ownerUid = shopDoc.data().ownerUid || shopId;

    await getAuth().updateUser(ownerUid, { email: normalizedEmail, emailVerified: true });

    // uid অপরিবর্তিত থাকায় দোকানের সব ডেটা একই একাউন্টেই থেকে যায় — শুধু
    // users/shops/members ডকুমেন্টের ইমেইল ফিল্ড সিঙ্ক করে দেওয়া হচ্ছে
    await db.collection("users").doc(ownerUid).update({ email: normalizedEmail }).catch(() => {});
    await db.collection("shops").doc(shopId).update({ ownerEmail: normalizedEmail, updatedAt: FieldValue.serverTimestamp() }).catch(() => {});
    await db.collection("shops").doc(shopId).collection("members").doc(ownerUid).update({ email: normalizedEmail }).catch(() => {});

    return { success: true, shopId, ownerUid, newEmail: normalizedEmail };
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("adminUpdateShopOwnerEmail ব্যর্থ হয়েছে:", err);
    if (err.code === "auth/email-already-exists") {
      throw new HttpsError("already-exists", "এই ইমেইল দিয়ে আগে থেকেই অন্য একটা একাউন্ট আছে।");
    }
    throw new HttpsError("internal", "ইমেইল পরিবর্তন করা যায়নি — " + (err && err.message ? err.message : String(err)));
  }
});

// ⏱️ গ্রাহকের "ভেবে দেখার" ১ মিনিট শেষ হলে অর্ডারটা বিক্রেতার কাছে
// ছেড়ে দেওয়া — status "holding" থেকে "pending"।
//
// কেন সার্ভারে, গ্রাহকের ফোনে নয়: ফোনে টাইমার চালালে গ্রাহক অ্যাপ বন্ধ
// করে দিলে, নেট চলে গেলে, বা ফোন ঘুমিয়ে পড়লে অর্ডারটা চিরকাল আটকে
// থাকত — দোকান কোনোদিন জানতই না। সার্ভারে থাকলে গ্রাহক যা-ই করুন,
// এক মিনিট পরে অর্ডার ঠিকই পৌঁছে যায়।
//
// প্রতি মিনিটে একবার চলে, তাই অপেক্ষা ৬০ থেকে ১২০ সেকেন্ড হতে পারে।
// গ্রাহককে "প্রায় ১ মিনিট" বলাই সৎ, "ঠিক ৬০ সেকেন্ড" নয়।
/* ==================== 🚚 ডেলিভারি চার্জ (delivery-pricing.js) ====================
   ১) quoteDelivery — চেকআউটের আগে ক্রেতার অ্যাপ জিজ্ঞেস করে "চার্জ কত?"
   ২) releaseHeldOrders — অর্ডারের ১ মিনিট holding শেষে সার্ভার নিজে আবার হিসাব
      করে চার্জটা অর্ডারে সিল করে দেয়। ফোন থেকে আসা কোনো চার্জ গোনা হয় না।
   সিল করা হিসাব থাকে orderDeliveryCharges/{orderCode_customerUid}-এ — পরে
   এজেন্ট চার্জ বদলালেও এই অর্ডারের হিসাব আর বদলায় না। */
const makeDeliveryPricing = require("./delivery-pricing");
const deliveryPricing = makeDeliveryPricing({ db, haversineKm, getRoadDistanceKm });
const TRIAL_MAX_ITEMS = 5;        // 🛍️ Try & Buy — একবারে সর্বোচ্চ পণ্য
const TRIAL_MAX_TOTAL = 10000;    // 🛍️ Try & Buy — মোট দামের সীমা (ঝুঁকি কমাতে)
const ROUTE_RETRY_WINDOW_MS = 5 * 60 * 1000; // Google না পেলে ৫ মিনিট পর্যন্ত আবার চেষ্টা

exports.quoteDelivery = onCall({ secrets: [googleMapsApiKey] }, async (request) => {
  // যে কেউ (অতিথিও, anonymous লগইনে) জিজ্ঞেস করতে পারেন — তবে লগইন ছাড়া না,
  // নইলে বাইরের কেউ বারবার ডেকে Google-এর বিল বাড়াতে পারত
  if (!request.auth) throw new HttpsError("unauthenticated", "লগইন দরকার");
  const data = request.data || {};
  const lat = Number(data.lat), lng = Number(data.lng);
  const ids = Array.isArray(data.sourceIds) ? data.sourceIds.slice(0, 20) : [];
  try {
    return await deliveryPricing.computeQuote(ids, { lat, lng }, new Date(), Array.isArray(data.items) ? data.items.slice(0, 100) : []);
  } catch (e) {
    console.error(JSON.stringify({ event: "QUOTE_FAILED", error: String(e && e.message || e) }));
    throw new HttpsError("internal", "চার্জ হিসাব করা যায়নি");
  }
});

/* এক রসিদের (একই orderCode + customerUid) সব পণ্যের জন্য একবার হিসাব করে সিল।
   ফেরত দেয় প্রতিটা অর্ডার-নথির জন্য কী লিখতে হবে, বা null = এখন ছেড়ো না। */
async function sealDeliveryForReceipt(docs, now) {
  const first = docs[0].data();
  const orderCode = first.orderCode || docs[0].id;
  const custUid = first.customerUid || "guest";
  const chargeId = `${orderCode}_${custUid}`.replace(/[\/]/g, "_").slice(0, 300);
  const dest = { lat: first.deliveryLat, lng: first.deliveryLng };
  const createdAt = (first.createdAt && first.createdAt.toDate) ? first.createdAt.toDate() : now;
  const sourceIds = docs.map((d) => d.data().shopId).filter(Boolean);

  let quote;
  try {
    quote = await deliveryPricing.computeQuote(sourceIds, dest, createdAt,
      docs.map((d) => ({ shopId: d.data().shopId, productId: d.data().productId })));
  } catch (e) {
    quote = { ok: false, status: "error", groups: [], totalCharge: 0, error: String(e && e.message || e) };
  }

  // 🛍️ Try & Buy — গ্রাহক চাইলেও সার্ভার নিজে যাচাই করে (একই দোকান, ≤৫টা, মোট ≤সীমা,
  //    সব পণ্যে দোকানদারের চালু করা tryBuy)। যাচাই পাশ না করলে সাধারণ অর্ডারই থাকে।
  let trial = false;
  try {
    if (first.trialRequested === true && first.deliveryMode !== "pickup" && docs.length <= TRIAL_MAX_ITEMS) {
      const all = docs.map((d) => d.data());
      const oneShop = new Set(all.map((o) => o.shopId)).size === 1;
      const total = all.reduce((s, o) => s + (Number(o.price) || 0) * (Number(o.qty) || 1), 0);
      if (oneShop && total > 0 && total <= TRIAL_MAX_TOTAL && !all.some((o) => o.isPrivate || !o.productId)) {
        const checks = await Promise.all(all.map(async (o) => {
          const p = await db.collection("shops").doc(String(o.shopId)).collection("publicStock").doc(String(o.productId)).get();
          return p.exists && p.data().tryBuy === true;
        }));
        trial = checks.every(Boolean);
      }
    }
  } catch (e) { trial = false; }

  // Google সাময়িক না পেলে কিছুক্ষণ holding-এই রেখে আবার চেষ্টা
  const releaseAtMs = (first.releaseAt && first.releaseAt.toMillis) ? first.releaseAt.toMillis() : now.getTime();
  if (quote.status === "route_unavailable" && now.getTime() - releaseAtMs < ROUTE_RETRY_WINDOW_MS) return null;

  // প্রতিটা দলের চার্জ দলের প্রথম পণ্যের নথিতে বসে, বাকিগুলোতে ০ —
  // তাই সব নথি যোগ করলে চার্জ একবারই আসে, দুইবার না
  const holderOf = {};
  const perDoc = {};
  docs.forEach((d) => {
    const sid = d.data().shopId;
    const g = quote.groups.find((x) => x.sourceIds.includes(sid));
    const delivery = {
      chargeId, status: g ? g.status : quote.status,
      groupKey: g ? g.groupKey : null, charge: 0, sealedAt: FieldValue.serverTimestamp(),
      mode: g && g.mode ? g.mode : "rider",   // দলের সব পণ্যেই থাকে, শুধু চার্জ-ধারকে নয়
    };
    if (g && g.status === "ok" && !holderOf[g.groupKey]) {
      holderOf[g.groupKey] = d.id;
      Object.assign(delivery, {
        charge: g.total, distanceCharge: g.distanceCharge, nightSurcharge: g.nightSurcharge,
        distanceMeters: g.distanceMeters, approximate: g.approximate,
      });
      if (g.freeDelivery) Object.assign(delivery, { freeDelivery: true, originalCharge: g.originalCharge, riderCharge: g.riderTotal });
    }
    perDoc[d.id] = delivery;
  });

  const snapshot = {
    orderCode, customerUid: custUid, status: quote.status, ok: !!quote.ok,
    groups: quote.groups.map((g) => Object.assign({}, g, { chargedOnOrderId: holderOf[g.groupKey] || null })),
    totalCharge: quote.totalCharge || 0,
    destination: (typeof dest.lat === "number" && typeof dest.lng === "number") ? dest : null,
    sourceIds: [...new Set(sourceIds)], orderIds: docs.map((d) => d.id),
    pricedAt: createdAt, calculatedAt: FieldValue.serverTimestamp(),
    timezone: quote.timezone || "Asia/Dhaka",
    clientShownCharge: typeof first.clientDeliveryCharge === "number" ? first.clientDeliveryCharge : null,
    trial, // 🛍️ শুধু সার্ভার লেখে — trialSettle এটা দেখেই বিশ্বাস করে
  };
  if (quote.error) snapshot.error = quote.error;
  return { chargeId, snapshot, perDoc, trial };
}

exports.releaseHeldOrders = onSchedule({ schedule: "every 1 minutes", secrets: [googleMapsApiKey] }, async () => {
  const now = new Date();
  const snap = await db.collection("orderRequests")
    .where("status", "==", "holding")
    .where("releaseAt", "<=", now)
    .limit(200)
    .get();

  if (snap.empty) return;

  // রসিদ ধরে ভাগ — একই orderCode + customerUid = এক রসিদ
  const receipts = {};
  snap.docs.forEach((d) => {
    const o = d.data();
    const key = (o.orderCode || d.id) + "|" + (o.customerUid || "guest");
    (receipts[key] = receipts[key] || []).push(d);
  });

  // একসাথে লেখা — একটা ছেড়ে আরেকটা বাদ পড়লে এক রসিদের অর্ধেক
  // দোকানে যেত, বাকি অর্ধেক আটকে থাকত
  const batch = db.batch();
  let released = 0, waiting = 0;
  for (const docs of Object.values(receipts)) {
    let sealed = null;
    // ইতিমধ্যে সিল হয়ে থাকলে (আগের চালানোয় লেখা হয়েছিল) আবার হিসাব না
    const alreadySealed = docs.every((d) => d.data().delivery && d.data().delivery.chargeId);
    if (!alreadySealed) {
      try {
        sealed = await sealDeliveryForReceipt(docs, now);
      } catch (e) {
        console.error(JSON.stringify({ event: "DELIVERY_SEAL_FAILED", error: String(e && e.message || e) }));
        sealed = undefined; // হিসাব ভাঙলেও অর্ডার আটকে রাখা হবে না
      }
      if (sealed === null) { waiting += docs.length; continue; }
    }
    if (sealed) {
      batch.set(db.collection("orderDeliveryCharges").doc(sealed.chargeId), sealed.snapshot, { merge: true });
    }
    for (const d of docs) {
      const upd = { status: "pending", releasedAt: FieldValue.serverTimestamp() };
      if (sealed) upd.delivery = sealed.perDoc[d.id];
      if (sealed) upd.trial = !!sealed.trial; // 🛍️ শুধু সার্ভারের যাচাই — গ্রাহকের পাঠানো ফিল্ড মুছে যায়
      // 💰 অর্ডার-ফি চালু থাকলে গ্রাহকের তথ্য গ্রহণ পর্যন্ত লুকানো (billing.js)
      try {
        const hide = await __billing.maskOnRelease(d, batch, sealed ? sealed.perDoc[d.id] : (d.data().delivery || null));
        if (hide) Object.assign(upd, hide);
      } catch (e) { console.warn(JSON.stringify({ event: "BILLING_MASK_FAILED", error: String(e && e.message || e) })); }
      batch.set(d.ref, upd, { merge: true });
      released++;
    }
  }
  if (released) await batch.commit();
  console.log(JSON.stringify({ event: "HELD_ORDERS_RELEASED", count: released, waitingForRoute: waiting }));
});

/* 🛍️ Try & Buy — গ্রাহক পণ্য হাতে পেয়ে প্রতিটা পণ্যে "রাখব"/"ফেরত" জানায়।
   সার্ভার বিল বানায়: রাখা পণ্যের দাম + আসার ডেলিভারি + (কিছু ফেরত গেলে) ফেরতের ডেলিভারি।
   রাখা পণ্য → delivered, ফেরত পণ্য → cancelled (trialReturned)। একবারই চলে। */
exports.trialSettle = onCall(async (request) => {
  if (!request.auth) throw new HttpsError("unauthenticated", "লগইন দরকার");
  const uid = request.auth.uid;
  const data = request.data || {};
  const orderCode = String(data.orderCode || "").slice(0, 80);
  const decisions = (data.decisions && typeof data.decisions === "object") ? data.decisions : {};
  if (!orderCode) throw new HttpsError("invalid-argument", "অর্ডার নম্বর নেই");

  const snap = await db.collection("orderRequests")
    .where("customerUid", "==", uid).where("orderCode", "==", orderCode).get();
  if (snap.empty) throw new HttpsError("not-found", "অর্ডার পাওয়া যায়নি");
  const docs = snap.docs;

  const chargeId = docs.map((d) => d.data().delivery && d.data().delivery.chargeId).find(Boolean);
  if (!chargeId) throw new HttpsError("failed-precondition", "এটা Try & Buy অর্ডার না");
  const csRef = db.collection("orderDeliveryCharges").doc(chargeId);
  const cs = await csRef.get();
  if (!cs.exists || cs.data().trial !== true || cs.data().customerUid !== uid) {
    throw new HttpsError("failed-precondition", "এটা Try & Buy অর্ডার না");
  }
  if (cs.data().trialBill) return { ok: true, already: true, bill: cs.data().trialBill }; // আগেই হয়ে গেছে

  if (!docs.every((d) => d.data().status === "shipped")) {
    throw new HttpsError("failed-precondition", "পণ্য হাতে পাওয়ার পর (পথে থাকা অবস্থায়) সিদ্ধান্ত দিন");
  }
  let keptTotal = 0, oneWay = 0, returned = 0, kept = 0;
  for (const d of docs) {
    const dec = decisions[d.id];
    if (dec !== "keep" && dec !== "return") throw new HttpsError("invalid-argument", "প্রতিটা পণ্যে রাখব/ফেরত বাছুন");
    const o = d.data();
    if (dec === "keep") { keptTotal += (Number(o.price) || 0) * (Number(o.qty) || 1); kept++; } else returned++;
    if (o.delivery && typeof o.delivery.charge === "number") oneWay += o.delivery.charge;
  }
  const r2 = (n) => Math.round(n * 100) / 100;
  const returnFee = returned > 0 ? oneWay : 0;   // কিছু ফেরত গেলে ফেরতের পথের চার্জ আসার চার্জের সমান
  const bill = {
    keptCount: kept, returnedCount: returned,
    itemsTotal: r2(keptTotal), deliveryFee: r2(oneWay), returnFee: r2(returnFee),
    total: r2(keptTotal + oneWay + returnFee),
  };
  const returnNames = docs.filter((d) => decisions[d.id] === "return").map((d) => String(d.data().productName || "পণ্য").slice(0, 60));
  const batch = db.batch();
  for (const d of docs) {
    const keep = decisions[d.id] === "keep";
    const upd = { trialDecision: keep ? "keep" : "return", trialBill: bill, trialDecidedAt: FieldValue.serverTimestamp() };
    if (keep) { upd.status = "delivered"; upd.deliveredAt = FieldValue.serverTimestamp(); }
    else {
      upd.status = "cancelled"; upd.cancelledAt = FieldValue.serverTimestamp();
      upd.cancelledBy = "trial_return"; upd.cancelReason = "Try & Buy — গ্রাহক ফেরত দিয়েছেন";
      upd.trialReturned = true; upd.trialReturnPending = true; // দোকানে ফেরত পৌঁছানো বাকি
    }
    // রাইডারের "টাকা নিন / ফেরত নিন" কার্ড — রসিদের প্রথম নথিতে একবারই
    if (d.id === docs[0].id) Object.assign(upd, { trialHolder: true, trialCollectPending: true, trialReturnNames: returnNames, trialCollected: false, trialReturnedToShop: false });
    batch.set(d.ref, upd, { merge: true });
  }
  batch.set(csRef, { trialBill: bill, trialSettledAt: FieldValue.serverTimestamp() }, { merge: true });
  await batch.commit();
  console.log(JSON.stringify({ event: "TRIAL_SETTLED", orderCode, kept, returned, total: bill.total }));
  return { ok: true, bill };
});

// 🔔 অর্ডারের অবস্থা বদলালে গ্রাহককে জানানো — "পথে আছে", "পৌঁছে গেছে",
// "বাতিল"। আগে শুধু "গ্রহণ করা হয়েছে" পর্যন্ত খবর যেত, তারপর গ্রাহক
// অন্ধকারে থাকতেন — অ্যাপ খুলে নিজে না দেখলে জানার উপায় ছিল না।
//
// "preparing" এখানে ইচ্ছে করেই বাদ — ওটা onOrderConfirmed আগে থেকেই
// পাঠায়। দুই জায়গা থেকে পাঠালে গ্রাহক একই কথা দুইবার পেতেন।
const OO_CUSTOMER_MSG = {
  shipped:   { title: "🛵 আপনার অর্ডার পথে আছে", verb: "পাঠিয়ে দিয়েছে — শীঘ্রই পৌঁছে যাবে।" },
  delivered: { title: "🎉 অর্ডার পৌঁছে গেছে",    verb: "আপনার অর্ডার পৌঁছে দিয়েছে। ধন্যবাদ!" },
  cancelled: { title: "❌ অর্ডার বাতিল হয়েছে",   verb: "দুঃখিত, অর্ডারটি নিতে পারেনি।" },
};

/* 💰 রাইডার হিসাব খাতা — রাইডার ডেলিভারি দিলে ক্রেতার কাছ থেকে পণ্যের দাম নগদে নেয়।
   সেই টাকা দোকানের পাওনা (রাইডার ডেলিভারি চার্জ নিজে রাখে, তাই শুধু পণ্যের দাম)।
   সার্ভার একবারই riderOwesShop বসায় — রাইডার/দোকান এটা বদলাতে পারে না (rules)।
   দোকানদার "বুঝে পেয়েছি" চাপলে riderSettled=true হয়। */
exports.riderCashLedger = onDocumentUpdated(
  "orderRequests/{orderId}",
  async (event) => {
    try {
      const before = event.data.before.data();
      const after = event.data.after.data();
      if (!before || !after) return;
      if (after.status !== "delivered" || before.status === "delivered") return;
      if (!after.assignedRiderId || after.selfDelivery === true) return;   // রাইডার ছাড়া → ক্যাশ হাতবদল নেই
      if (typeof after.riderOwesShop === "number") return;                  // আগেই বসানো
      const amount = (Number(after.price) || 0) * (Number(after.qty) || 1);
      if (!(amount > 0)) return;
      await event.data.after.ref.set({
        riderOwesShop: amount, riderSettled: false, riderOwesAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    } catch (e) {
      console.error("riderCashLedger failed:", e);
    }
  }
);

exports.notifyCustomerOrderStatus = onDocumentUpdated(
  "orderRequests/{orderId}",
  async (event) => {
    try {
      const before = event.data.before.data();
      const after = event.data.after.data();
      if (!before || !after) return;
      if (before.status === after.status) return;

      const msg = OO_CUSTOMER_MSG[after.status];
      if (!msg) return;                 // অন্য অবস্থায় কিছু পাঠানোর নেই
      if (!after.customerUid) return;   // কে অর্ডার করেছে জানা নেই
      if (after.trialReturned === true) return; // 🛍️ Try & Buy-তে ফেরত দেওয়া — "দোকান নেয়নি" বার্তা ভুল হতো

      const seller = await sellerDisplayName(after.shopId);
      await sendOrderPushToCustomer(
        after.customerUid,
        msg.title,
        `${seller} ${msg.verb}`,
        {
          type: "order-status",
          // একই গ্রাহক + একই অবস্থা = একটাই নোটিফিকেশন
          orderId: `${after.customerUid}-${after.status}`,
        }
      );
    } catch (err) {
      console.error("notifyCustomerOrderStatus ব্যর্থ:", err);
    }
  }
);

// 🍽️🔔 রেস্টুরেন্টে নতুন অনলাইন অর্ডার এলে ফোনে পুশ নোটিফিকেশন।
//
// কেন দরকার: রান্নাঘরে কেউ পর্দার দিকে তাকিয়ে থাকেন না। POS খোলা
// থাকলে পাতাটা নিজেই ঘণ্টা বাজায়, কিন্তু অ্যাপ বন্ধ থাকলে অর্ডার
// চুপচাপ পড়ে থাকত আর গ্রাহক বসে থাকতেন।
//
// ⚠️ বাজারের চেকআউট প্রতিটা খাবারের জন্য আলাদা ডকুমেন্ট বানায়। তিনটা
//    খাবার অর্ডার করলে এই ফাংশনটা তিনবার চলত, ফোনে তিনটা নোটিফিকেশন
//    যেত। তাই একই গ্রাহকের অর্ডারে একটাই tag ব্যবহার করা হচ্ছে —
//    ফোন তখন আগেরটা বদলে দেয়, তিনবার বাজে না।
exports.notifyRestaurantNewOrder = onDocumentWritten(
  "orderRequests/{orderId}",
  async (event) => {
    try {
      const before = event.data.before.exists ? event.data.before.data() : null;
      const after = event.data.after.exists ? event.data.after.data() : null;
      if (!after || !after.shopId) return;

      // ⏱️ অর্ডার প্রথমে "holding" অবস্থায় বসে — গ্রাহকের ভেবে দেখার
      //    ১ মিনিট। রেস্টুরেন্ট জানবে তখনই, যখন সেটা সত্যিই "pending"
      //    হয়। আগে তৈরি হওয়ামাত্রই জানানো হতো — তাহলে গ্রাহক বাতিল
      //    করলেও রেস্টুরেন্টের ফোন বেজে যেত, রাঁধুনি রান্না শুরু করে দিতেন।
      if (after.status !== "pending") return;
      if (before && before.status === "pending") return;   // আগেই জানানো হয়েছে

      const rSnap = await db.collection("restaurants").doc(after.shopId).get();
      if (!rSnap.exists) return;   // দোকানের অর্ডার — এটা এই ফাংশনের কাজ নয়

      const token = rSnap.data().fcmToken;
      if (!token) return;

      const item = after.productName || "খাবার";
      const qty = Number(after.qty) || 1;

      await hbMessaging().send({
        token,
        notification: {
          title: "🔔 নতুন অর্ডার এসেছে!",
          body: `${item} ×${qty} — ${after.customerName || "গ্রাহক"}`,
        },
        data: {
          type: "restaurant-order",
          orderId: String(after.customerUid || event.params.orderId),
          shopId: String(after.shopId),
        },
        webpush: { headers: { Urgency: "high" }, fcmOptions: { link: `${APP_DOMAIN}/restaurant-pos.html` } }, // ⚠️ আগে "/restaurant-pos.html" ছিল — Firebase পুরো https ঠিকানা ছাড়া পুশ পাঠাতেই রাজি হয় না, তাই রেস্টুরেন্টে নতুন অর্ডারের পুশ কখনো যেত না
      });
    } catch (err) {
      if (err && (err.code === "messaging/registration-token-not-registered" ||
                  err.code === "messaging/invalid-registration-token")) {
        const a = event.data.after.exists ? event.data.after.data() : null;
        if (a && a.shopId) {
          await db.collection("restaurants").doc(a.shopId)
                  .update({ fcmToken: FieldValue.delete() }).catch(() => {});
        }
        return;
      }
      console.error("notifyRestaurantNewOrder ব্যর্থ:", err);
    }
  }
);

// 🔑 সুপার অ্যাডমিন যেকোনো একাউন্টের পাসওয়ার্ড বদলে দেন।
//
// কেন এটা দরকার: দোকানদার, রাইডার, ড্রাইভার আর রেস্টুরেন্ট — সবাই মোবাইল
// নম্বর দিয়ে নিবন্ধন করে। ভেতরে Firebase-এর জন্য একটা বানানো ইমেইল তৈরি হয়
// (rider_01…@honeybee-riders.app)। ওই ডোমেইনে কোনো চিঠি যায় না, তাই
// "পাসওয়ার্ড ভুলে গেছেন" লিংক কোনোদিনই কাজ করবে না — অ্যাপ "পাঠানো হয়েছে"
// বললেও মেইল কোথাও পৌঁছায় না। পাসওয়ার্ড ভুলে গেলে মালিক নিজের ব্যবসার
// ভেতরে আর ঢুকতেই পারতেন না। এই ফাংশনটা সেই একমাত্র উদ্ধারের পথ।
//
// ⚠️ ক্লায়েন্ট (ব্রাউজার) থেকে অন্য কারো পাসওয়ার্ড বদলানো সম্ভব নয় — শুধু
//    Admin SDK পারে। তাই এটা Cloud Function-ই হতে হবে।
exports.adminResetPassword = onCall(async (request) => {
  try {
    const callerUid = request.auth && request.auth.uid;
    if (!callerUid) {
      throw new HttpsError("unauthenticated", "লগইন করা নেই।");
    }

    const superAdminDoc = await db.collection("superadmins").doc(callerUid).get();
    const isSuper = superAdminDoc.exists;
    // 🧑‍💼 সুপার এডমিন না হলে — শুধু সক্রিয় এজেন্ট, এবং শুধু নিজের অধীনের রাইডার/ড্রাইভার/রেস্টুরেন্ট/সেলাই ঘরের জন্য
    let agentDoc = null;
    if (!isSuper) {
      const ad = await db.collection("agents").doc(callerUid).get();
      if (!ad.exists || (ad.data().status && ad.data().status !== "active")) {
        throw new HttpsError("permission-denied", "শুধু সুপার অ্যাডমিন বা এজেন্ট এই কাজ করতে পারবেন।");
      }
      agentDoc = ad.data();
    }

    const { targetUid, accountType, newPassword } = request.data || {};
    const pass = String(newPassword || "");

    if (!targetUid) {
      throw new HttpsError("invalid-argument", "কার পাসওয়ার্ড বদলাবেন সেটা দিতে হবে।");
    }
    if (pass.length < 6) {
      throw new HttpsError("invalid-argument", "পাসওয়ার্ড অন্তত ৬ অক্ষরের হতে হবে।");
    }

    // যে ঘরে একাউন্টটা আছে সেখানে সত্যিই ডকুমেন্টটা আছে কিনা মিলিয়ে নেওয়া
    // হচ্ছে — যাতে ভুল uid দিলে অন্য কারো পাসওয়ার্ড বদলে না যায়।
    const COLLECTION = {
      shop: "shops", rider: "riders", restaurant: "restaurants",
      agent: "agents", transport_driver: "transportDrivers", tailor: "tailors"
    };
    const col = COLLECTION[accountType];
    if (!col) {
      throw new HttpsError("invalid-argument", "accountType ঠিক নেই।");
    }

    const snap = await db.collection(col).doc(targetUid).get();
    if (!snap.exists) {
      throw new HttpsError("not-found", "এই একাউন্ট খুঁজে পাওয়া যায়নি।");
    }

    // 🧑‍💼 এজেন্ট: নিজের অধীনের (assignedAgentId, না থাকলে একই বাজারের) রাইডার/ড্রাইভার/রেস্টুরেন্ট/সেলাই ঘর ছাড়া কারো না
    if (!isSuper) {
      if (!["rider", "transport_driver", "restaurant", "tailor"].includes(accountType)) {
        throw new HttpsError("permission-denied", "এজেন্ট শুধু রাইডার, ড্রাইভার, রেস্টুরেন্ট আর সেলাই ঘরের পাসওয়ার্ড বদলাতে পারেন।");
      }
      const t = snap.data() || {};
      const mine = t.assignedAgentId === callerUid || (!t.assignedAgentId && t.marketId && t.marketId === agentDoc.marketId);
      if (!mine) {
        throw new HttpsError("permission-denied", "এই একাউন্ট আপনার অধীনে নয়।");
      }
    }

    // দোকানের ক্ষেত্রে মালিকের uid আলাদা হতে পারে
    const authUid = (col === "shops" && snap.data().ownerUid) ? snap.data().ownerUid : targetUid;

    await getAuth().updateUser(authUid, { password: pass });

    // কে, কার, কখন পাসওয়ার্ড বদলেছে — হিসাব রাখা হচ্ছে। পাসওয়ার্ডটা
    // কোথাও লেখা হয় না, শুধু ঘটনাটা লেখা হয়।
    await db.collection("adminAudit").add({
      action: "resetPassword",
      byRole: isSuper ? "superadmin" : "agent",
      byUid: callerUid,
      targetUid: authUid,
      accountType,
      at: FieldValue.serverTimestamp()
    }).catch(() => {});

    return { success: true, targetUid: authUid };
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("adminResetPassword ব্যর্থ হয়েছে:", err);
    if (err.code === "auth/user-not-found") {
      throw new HttpsError("not-found", "Firebase Authentication-এ এই ব্যবহারকারী নেই।");
    }
    throw new HttpsError("internal", "পাসওয়ার্ড বদলানো যায়নি — " + (err && err.message ? err.message : String(err)));
  }
});

// 📦 "প্রস্তুত হচ্ছে" ট্যাবে একটা কাস্টমারের পুরো রসিদ (একাধিক প্রোডাক্ট/orderRequests
// ডকুমেন্ট) প্যাকেজিং শেষ হলে দোকানদার একবার এই callable-টা ডাকেন (প্রতিটা
// প্রোডাক্টের জন্য আলাদা আলাদা না — নাহলে কাস্টমার একই কথায় ৩-৪টা নোটিফিকেশন
// পেতেন) যাতে কাস্টমার ঠিক একটাই "প্যাকেজিং শেষ" পুশ নোটিফিকেশন পান।
exports.notifyOrderPackagingDone = onCall(async (request) => {
  try {
    const callerUid = request.auth && request.auth.uid;
    if (!callerUid) throw new HttpsError("unauthenticated", "লগইন করা নেই।");

    const { shopId, customerUid, itemCount } = request.data || {};
    if (!shopId || !customerUid) {
      throw new HttpsError("invalid-argument", "shopId ও customerUid দিতে হবে।");
    }

    // 🔒 কলারকে অবশ্যই এই shopId-র মালিক অথবা স্টাফ (members) হতে হবে —
    // নাহলে যে কেউ যেকোনো কাস্টমারকে ইচ্ছামতো নোটিফিকেশন পাঠাতে পারতো
    const shopDoc = await db.collection("shops").doc(shopId).get();
    if (!shopDoc.exists) throw new HttpsError("not-found", "দোকান পাওয়া যায়নি।");
    const shopData = shopDoc.data();
    const isOwner = shopData.ownerUid === callerUid || shopId === callerUid;
    let isStaff = isOwner;
    if (!isStaff) {
      const memberDoc = await db.collection("shops").doc(shopId).collection("members").doc(callerUid).get();
      isStaff = memberDoc.exists;
    }
    if (!isStaff) throw new HttpsError("permission-denied", "এই দোকানের স্টাফ না।");

    const shopName = shopData.name || shopData.shopName || "দোকান";
    const n = Number(itemCount) || 1;
    await sendFcmToMessengerUser(
      customerUid,
      "📦 প্যাকেজিং শেষ",
      `${shopName} আপনার ${n > 1 ? n + "টা প্রোডাক্টের " : ""}অর্ডার প্যাকেজিং শেষ করেছে — এখন পাঠানোর অপেক্ষায়।`,
      { type: "order-packaging-done", shopId }
    );

    return { success: true };
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    console.error("notifyOrderPackagingDone ব্যর্থ হয়েছে:", err);
    throw new HttpsError("internal", "নোটিফিকেশন পাঠানো যায়নি — " + (err && err.message ? err.message : String(err)));
  }
});

async function dispatchTripToNearestDriver(tripId, tripData, excludeDriverIds) {
  if (tripData.pickupLat == null || tripData.pickupLng == null) {
    console.log("পিকআপ লোকেশন নেই — trip dispatch স্কিপ করা হচ্ছে");
    return null;
  }

  const driversSnap = await db.collection("transportDrivers")
    .where("status", "==", "active")
    .where("isVerified", "==", true)
    .where("driverStatus", "==", "online")
    .get();

  let candidates = driversSnap.docs
    .filter((d) => !excludeDriverIds.includes(d.id))
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((d) => d.liveLocation && d.liveLocation.lat != null);

  if (candidates.length === 0) {
    console.log("কোনো অনলাইন ড্রাইভার পাওয়া যায়নি");
    return null;
  }

  candidates.forEach((d) => {
    d.distanceKm = haversineKm(tripData.pickupLat, tripData.pickupLng, d.liveLocation.lat, d.liveLocation.lng);
  });
  candidates = candidates.filter((d) => d.distanceKm <= TRIP_MAX_KM); // 📏 ৪ কিমির বেশি দূরের চালক বাদ
  if (candidates.length === 0) {
    console.log(`পিকআপ থেকে ${TRIP_MAX_KM} কিমির মধ্যে কোনো অনলাইন ড্রাইভার নেই`);
    return null;
  }
  candidates.sort((a, b) => a.distanceKm - b.distanceKm);
  const nearest = candidates[0];

  const roadDist = await getRoadDistanceKm(tripData.pickupLat, tripData.pickupLng, tripData.dropLat, tripData.dropLng);
  const distanceKm = Math.round(roadDist.distanceKm * 10) / 10;
  const estimatedFare = Math.round((30 + distanceKm * 15) * 100) / 100;
  const driverEarning = Math.round(estimatedFare * 0.8 * 100) / 100;

  const expiresAt = Timestamp.fromMillis(Date.now() + 60 * 1000);
  const offerRef = await db.collection("tripOffers").add({
    tripId,
    driverId: nearest.id,
    status: "pending",
    pickupAddress: tripData.pickupAddress || null,
    dropAddress: tripData.dropAddress || null,
    distanceKm, estimatedFare, driverEarning,
    createdAt: FieldValue.serverTimestamp(),
    expiresAt,
  });

  await db.collection("trips").doc(tripId).set({
    offeredDriverIds: FieldValue.arrayUnion(nearest.id),
    currentOfferId: offerRef.id,
    distanceKm, estimatedFare, driverEarning,
  }, { merge: true });

  console.log(`ট্রিপ অফার পাঠানো হয়েছে — driverId: ${nearest.id}, দূরত্ব: ${nearest.distanceKm.toFixed(1)} কিমি`);
  return offerRef.id;
}

exports.onTripRequested = onDocumentCreated(
  { document: "trips/{tripId}", secrets: [googleMapsApiKey] },
  async (event) => {
    const tripId = event.params.tripId;
    const tripData = event.data.data();
    if (tripData.status !== "requested") return;
    await dispatchTripToNearestDriver(tripId, tripData, []);
  }
);

exports.onTripOfferResolved = onDocumentUpdated(
  { document: "tripOffers/{offerId}", secrets: [googleMapsApiKey] },
  async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();
    if (before.status === after.status) return;
    if (after.status !== "rejected" && after.status !== "expired") return;

    const tripSnap = await db.collection("trips").doc(after.tripId).get();
    if (!tripSnap.exists) return;
    const tripData = tripSnap.data();
    if (tripData.status !== "requested") return;

    const excludeIds = tripData.offeredDriverIds || [];
    await dispatchTripToNearestDriver(after.tripId, tripData, excludeIds);
  }
);

exports.onTripOfferAccepted = onDocumentUpdated(
  "tripOffers/{offerId}",
  async (event) => {
    const before = event.data.before.data();
    const after = event.data.after.data();
    if (before.status === after.status || after.status !== "accepted") return;

    await db.collection("trips").doc(after.tripId).set({
      driverId: after.driverId,
      status: "accepted",
    }, { merge: true });
  }
);

exports.checkExpiredTripOffers = onSchedule("every 2 minutes", async () => {
  const now = Timestamp.now();
  const expiredSnap = await db.collection("tripOffers")
    .where("status", "==", "pending")
    .where("expiresAt", "<", now)
    .get();
  if (expiredSnap.empty) return;
  await Promise.all(expiredSnap.docs.map((doc) => doc.ref.update({ status: "expired" })));
  console.log(`${expiredSnap.size}টা মেয়াদোত্তীর্ণ ট্রিপ অফার আপডেট করা হয়েছে`);
});

/* ==================== 🔔 Honey Bee Transport Media Phase 7 — trips/{tripId} আপডেট নোটিফিকেশন ====================
   honey-bee-bazar.html-এর "গন্তব্য দিয়ে বুক করুন" ফ্লো (দরকষাকষি ও নির্দিষ্ট
   ভাড়া দুটোই) সম্পূর্ণ ক্লায়েন্ট-সাইড Firestore write দিয়ে চলে — কোনো
   Cloud Function কল করে না। তাই ট্রিপের status/waitingList বদলালেই এই
   ট্রিগারটা চলে এবং প্রয়োজনে পুশ পাঠায় — বিদ্যমান কোনো ক্লায়েন্ট কোড
   ছোঁয়া লাগেনি, সম্পূর্ণ additive। */
exports.onTripStatusNotify = onDocumentUpdated(
  "trips/{tripId}",
  async (event) => {
    const tripId = event.params.tripId;
    const before = event.data.before.data();
    const after = event.data.after.data();

    // ১. নতুন ভাড়া অফার এসেছে (দরকষাকষি ফ্লো, waitingList বেড়েছে) — যাত্রীকে জানানো
    const beforeCount = (before.waitingList || []).length;
    const afterCount = (after.waitingList || []).length;
    if (afterCount > beforeCount && after.passengerId) {
      await sendFcmToCustomer(
        after.passengerId,
        "💰 নতুন ভাড়া অফার এসেছে!",
        `আপনার "${after.destination || "ট্রিপ"}" বুকিং-এ একজন ড্রাইভার ভাড়া অফার করেছেন।`,
        { type: "trip-offer", tripId }
      );
    }

    // ২. ট্রিপ কনফার্ম হয়েছে (দরকষাকষিতে যাত্রীর বাছাই অথবা নির্দিষ্ট
    // ভাড়ায় ড্রাইভারের সরাসরি accept) — যাত্রী ও ড্রাইভার দুজনকেই জানানো
    if (before.status !== "confirmed" && after.status === "confirmed" && after.confirmedDriver) {
      if (after.passengerId) {
        await sendFcmToCustomer(
          after.passengerId,
          "✅ ড্রাইভার নিশ্চিত হয়েছে!",
          `${after.confirmedDriver.driverName || "আপনার ড্রাইভার"} আপনার ট্রিপ গ্রহণ করেছেন — কল করে যোগাযোগ করতে পারবেন।`,
          { type: "trip-confirmed", tripId }
        );
      }
      if (after.confirmedDriver.driverId) {
        // ⚠️ যাত্রীর "trip-confirmed"-এর থেকে ইচ্ছাকৃতভাবে আলাদা type —
        // firebase-messaging-sw.js এই দুটোকে ভিন্ন অ্যাপে (Bazar vs Rider
        // Mode) রাউট করে, তাই একই type ব্যবহার করলে ভুল অ্যাপ খুলে যেত
        await sendFcmToTransportDriver(
          after.confirmedDriver.driverId,
          "🚗 ট্রিপ কনফার্ম হয়েছে!",
          "আপনার ট্রিপ নিশ্চিত হয়েছে — যাত্রীর কাছে যাওয়ার জন্য প্রস্তুত হোন।",
          { type: "trip-confirmed-driver", tripId }
        );
      }
    }
  }
);

/* 📢 Transport Media পোস্টে নতুন মন্তব্য এলে পোস্টের মালিককে জানানো —
   নিজের পোস্টে নিজে মন্তব্য করলে পুশ পাঠানো হয় না */
exports.onTransportMediaCommentNotify = onDocumentCreated(
  "transportMediaPosts/{postId}/comments/{commentId}",
  async (event) => {
    const postId = event.params.postId;
    const commentData = event.data.data();
    if (!commentData.uid) return;

    const postDoc = await db.collection("transportMediaPosts").doc(postId).get();
    if (!postDoc.exists) return;
    const post = postDoc.data();
    if (!post.authorId || post.authorId === commentData.uid) return;

    await sendFcmToTransportDriver(
      post.authorId,
      `💬 ${commentData.name || "একজন"} মন্তব্য করেছেন`,
      (commentData.text || "").slice(0, 100),
      { type: "tm-comment", postId }
    );
  }
);

/* ==================== 🚩 রিপোর্ট-করা পোস্ট সরানো হলে পরিষ্কার-কাজ ====================
   Transport Media পোস্টের ছবি "vehicle-images"/product-image ফ্লোর মতো
   imageIndex-এ রেজিস্টার হয় না (postId-ভিত্তিক পাথ, একবারই আপলোড হয়) —
   তাই cleanupOrphanImages (Step 6) এগুলো কখনো ধরবে না, এখানেই এক্সপ্লিসিটলি
   মুছতে হবে। driver নিজে "removed" করুক বা agent/superadmin moderation-এর
   মাধ্যমে করুক — দুই ক্ষেত্রেই ছবি মুছে ফেলা হয় (orphan storage কমাতে)।
   reviewedBy ফিল্ড সেট থাকলে বোঝা যায় এটা moderator-এর কাজ — তখন এই
   পোস্টের ওপর বাকি থাকা পেন্ডিং রিপোর্টগুলোও "resolved" করে দেওয়া হয়,
   যাতে একই পোস্টের একাধিক রিপোর্ট এজেন্ট/সুপারঅ্যাডমিনের কিউতে আলাদা
   আলাদা করে ঝুলে না থাকে। */
exports.onTransportMediaPostRemoved = onDocumentUpdated(
  "transportMediaPosts/{postId}",
  async (event) => {
    const postId = event.params.postId;
    const before = event.data.before.data();
    const after = event.data.after.data();
    if (before.status === after.status) return;
    if (after.status !== "removed") return;

    if (after.imageUrl && after.authorId) {
      try {
        const file = getStorage().bucket().file(`transport-media-images/${after.authorId}/${postId}.webp`);
        const [exists] = await file.exists();
        if (exists) await file.delete();
        console.log(JSON.stringify({ event: "TM_POST_IMAGE_DELETED", postId }));
      } catch (e) {
        console.warn(JSON.stringify({ event: "TM_POST_IMAGE_DELETE_FAILED", postId, error: String(e && e.message || e) }));
      }
    }

    if (after.reviewedBy) {
      try {
        const reportsSnap = await db.collection("transportMediaReports")
          .where("postId", "==", postId)
          .where("status", "==", "pending")
          .get();
        await Promise.all(reportsSnap.docs.map((d) => d.ref.set({
          status: "resolved",
          reviewedAt: FieldValue.serverTimestamp(),
          reviewedBy: after.reviewedBy
        }, { merge: true })));
      } catch (e) {
        console.warn(JSON.stringify({ event: "TM_REPORT_AUTO_RESOLVE_FAILED", postId, error: String(e && e.message || e) }));
      }
    }
  }
);

/* ==================== 🗑️ ৭ দিনের বেশি পুরনো হিস্ট্রি স্বয়ংক্রিয়ভাবে মুছে ফেলা ====================
   প্রতিদিন একবার চলে — সম্পন্ন হয়ে যাওয়া ট্রিপ, ডেলিভারি, ও রাস্তা থেকে
   পিক-আপের রেকর্ড ৭ দিনের পুরনো হয়ে গেলে Firestore থেকে স্থায়ীভাবে মুছে
   দেওয়া হয় (স্টোরেজ খরচ বাঁচাতে ও ডেটাবেজ পরিষ্কার রাখতে)।
   ⚠️ Step 18 — deploy-ফোল্ডারের পুরনো ভার্সনে এই ফাংশনটা ছিল, working
   copy-তে ছিল না — হারিয়ে না যায় সেজন্য অপরিবর্তিতভাবে ফিরিয়ে আনা হলো। */
exports.cleanupOldHistory = onSchedule("every 24 hours", async () => {
  const sevenDaysAgo = Timestamp.fromMillis(Date.now() - 7 * 24 * 60 * 60 * 1000);
  let totalDeleted = 0;

  // ১. সম্পন্ন ডেলিভারি অফার
  const oldDeliveries = await db.collection("deliveryOffers")
    .where("status", "==", "delivered")
    .where("createdAt", "<", sevenDaysAgo)
    .get();
  await Promise.all(oldDeliveries.docs.map((doc) => doc.ref.delete()));
  totalDeleted += oldDeliveries.size;

  // ২. সম্পন্ন গন্তব্য-ভিত্তিক ট্রিপ
  const oldTrips = await db.collection("trips")
    .where("status", "==", "completed")
    .where("createdAt", "<", sevenDaysAgo)
    .get();
  await Promise.all(oldTrips.docs.map((doc) => doc.ref.delete()));
  totalDeleted += oldTrips.size;

  // ৩. রাস্তা থেকে পিক-আপ করা যাত্রী (Zero Interaction) — created_at দিয়ে চেক
  const oldPickups = await db.collection("passenger_waiting_queue")
    .where("status", "in", ["PICKED_UP", "COMPLETED"])
    .where("created_at", "<", sevenDaysAgo)
    .get();
  await Promise.all(oldPickups.docs.map((doc) => doc.ref.delete()));
  totalDeleted += oldPickups.size;

  // ৪-৭. 👀 "গ্রাহক কী দেখছেন"-এর হিসাব — ৭ দিনের বেশি পুরনো হলে মুছে যায়
  //   সুপার-এডমিন: activeSessions (lastHeartbeat)
  //   POS: shopVisits, productViews (timestamp)
  //   সেলাই ঘর: tailorDesignViews (lastAt — শেষবার দেখার সময়; ৭ দিনে আর না দেখলে মোছে)
  //   একটা মাত্র ফিল্ডে "<" খোঁজা, তাই আলাদা index লাগে না। একবারে ৪০০টা করে মোছে,
  //   অনেক জমে থাকলে প্রতিদিন কিছু কিছু করে শেষ হবে (একদিনে সর্বোচ্চ ~৮০০০টা প্রতি ঘর)।
  const VIEW_LOGS = [
    ["activeSessions", "lastHeartbeat"],
    ["shopVisits", "timestamp"],
    ["productViews", "timestamp"],
    ["tailorDesignViews", "lastAt"],
  ];
  for (const [col, field] of VIEW_LOGS) {
    let removed = 0;
    try {
      for (let round = 0; round < 20; round++) {
        const snap = await db.collection(col).where(field, "<", sevenDaysAgo).limit(400).get();
        if (snap.empty) break;
        const batch = db.batch();
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        removed += snap.size;
        if (snap.size < 400) break;
      }
    } catch (e) {
      console.error(`👀 ${col} পরিষ্কার করা যায়নি:`, e.message || e);
    }
    if (removed) console.log(`👀 ${col}: ৭ দিনের পুরনো ${removed}টা মুছে ফেলা হয়েছে`);
    totalDeleted += removed;
  }

  // 📄 প্রেসক্রিপশন — expireAt (কোর্স শেষ + ৩ দিন, উত্তর না এলে ১০ দিন) পার হলে
  //    Storage-এর ছবি আর Firestore-এর নথি (খাওয়ার নিয়মসহ) দুটোই মুছে ফেলা হয়
  try {
    let rxRemoved = 0;
    const bucket = getStorage().bucket();
    for (let round = 0; round < 10; round++) {
      const snap = await db.collection("prescriptions").where("expireAt", "<", Timestamp.now()).limit(200).get();
      if (snap.empty) break;
      await Promise.all(snap.docs.map(async (d) => {
        const path = d.data().photoPath;
        if (path && /^prescriptions\//.test(path)) {
          await bucket.file(path).delete().catch((e) => { if (e.code !== 404) console.warn("📄 ছবি মোছা যায়নি", path, e.message || e); });
        }
      }));
      const batch = db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      rxRemoved += snap.size;
      if (snap.size < 200) break;
    }
    if (rxRemoved) console.log(`📄 মেয়াদ শেষ ${rxRemoved}টা প্রেসক্রিপশন (ছবি + নিয়ম) মুছে ফেলা হয়েছে`);
  } catch (e) {
    console.error("📄 প্রেসক্রিপশন পরিষ্কার করা যায়নি:", e.message || e);
  }

  console.log(`🗑️ ৭ দিনের পুরনো ${totalDeleted}টা হিস্ট্রি রেকর্ড মুছে ফেলা হয়েছে`);
});

/* ==================== 📊 বাজারের রিপোর্ট (bazarStats) — ৭ দিনের পুরনো নিজে থেকে মোছা ====================
   "কোন অংশে গ্রাহক বেশি" হিসাবের নথির নামই তারিখ (যেমন 2026-10-31, বাংলাদেশ সময়)।
   তাই নামের তুলনা করেই পুরনোগুলো বেছে নেওয়া যায় — আলাদা index লাগে না।
   এডমিন প্যানেলে "আজ" ও "৭ দিন" রিপোর্ট দেখা যায়, তাই ৭ দিন পর্যন্ত সব থাকে;
   তার আগেরগুলোই শুধু মোছে। প্রতিদিন একবার চলে, একবারে ৪০০টা করে (বছরের শেষেও দিনে ১টাই মুছবে)।
   ⚠️ অন্য কোনো কালেকশনে হাত দেয় না। */
exports.cleanupOldBazarStats = onSchedule("every 24 hours", async () => {
  const dhakaNow = new Date(Date.now() + 6 * 3600000);
  const cutoffKey = new Date(dhakaNow.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  let removed = 0;
  try {
    for (let round = 0; round < 10; round++) {
      const snap = await db.collection("bazarStats")
        .where("__name__", "<", db.collection("bazarStats").doc(cutoffKey))
        .limit(400).get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      removed += snap.size;
      if (snap.size < 400) break;
    }
  } catch (e) {
    console.error("📊 bazarStats পরিষ্কার করা যায়নি:", e.message || e);
  }
  if (removed) console.log(`📊 bazarStats: ${cutoffKey}-এর আগের ${removed}টা দিনের হিসাব মুছে ফেলা হয়েছে`);
});

/* ==================== 🔑 লগইন রিপোর্ট (loginLogs) — ৭ দিন পর নিজে থেকে মোছা ====================
   loginLogs/{দিন}_{uid}-এর day ফিল্ড (ঢাকার তারিখ, "YYYY-MM-DD") কাটঅফের আগের হলে মুছে যায়।
   একটাই ফিল্ডে "<" খোঁজা, তাই আলাদা index লাগে না। ⚠️ শুধু loginLogs কালেকশনে হাত দেয়। */
exports.cleanupOldLoginLogs = onSchedule("every 24 hours", async () => {
  const dhakaNow = new Date(Date.now() + 6 * 3600000);
  const cutoffKey = new Date(dhakaNow.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  let removed = 0;
  try {
    for (let round = 0; round < 10; round++) {
      const snap = await db.collection("loginLogs").where("day", "<", cutoffKey).limit(400).get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      removed += snap.size;
      if (snap.size < 400) break;
    }
  } catch (e) {
    console.error("🔑 loginLogs পরিষ্কার করা যায়নি:", e.message || e);
  }
  if (removed) console.log(`🔑 loginLogs: ${cutoffKey}-এর আগের ${removed}টা এন্ট্রি মুছে ফেলা হয়েছে`);
});

/* ==================== 🧹 ট্রিপ ও বুকিং হিস্ট্রি — ৭ দিন পর নিজে থেকে মোছা ====================
   যাত্রীর "আমার ট্রিপ হিস্ট্রি" (trips), "আমার বুকিং" (transportBookings) আর ড্রাইভার অ্যাপের "আগের বুকিং" — সবই এই দুই কালেকশন থেকে আসে।
   • trips: শেষ হওয়া (completed/cancelled/expired) আর ৭ দিনের পুরনো searching/waiting_selection মোছা হয়।
     ⚠️ হিসেবে যায় না: ড্রাইভারের আগাম-বুকিং/সময়সূচির এন্ট্রি (hasSchedule:true)।
   • transportBookings: শেষ হওয়া (completed/declined/cancelled) মোছা হয় শেষ বদলানোর ৭ দিন পর; পুরনো pending মোছা হয়;
     accepted হলে — যাত্রার সময় বসানো থাকলে সেই সময়ের ৭ দিন পর, না থাকলে বুকিংয়ের ৭ দিন পর। ভবিষ্যতের বুকিং কখনো মোছা হয় না।
   • চ্যাট (লেখা/ভয়েস) আর private নম্বর সাবকালেকশনসহ পুরোটা মোছে (recursiveDelete)।
   • আয়ের হিসাব (dailyEarnings) আর রেটিং আলাদা জায়গায় — এগুলোতে হাত পড়ে না। */
const HISTORY_KEEP_DAYS = 7;
exports.cleanupOldTripAndBookingHistory = onSchedule("every 24 hours", async () => {
  const cutoffMs = Date.now() - HISTORY_KEEP_DAYS * 86400000;
  const cutoff = Timestamp.fromMillis(cutoffMs);
  const ms = (v) => (v && typeof v.toMillis === "function") ? v.toMillis() : 0;
  const TRIP_DONE = new Set(["completed", "cancelled", "expired"]);
  const TRIP_STALE = new Set(["searching", "waiting_selection"]);
  const BK_DONE = new Set(["completed", "declined", "cancelled"]);
  const tripGone = (d) => d.hasSchedule !== true &&
    (TRIP_DONE.has(d.status) ? Math.max(ms(d.updatedAt), ms(d.createdAt)) < cutoffMs : TRIP_STALE.has(d.status));
  const bookingGone = (d) => {
    if (BK_DONE.has(d.status)) return Math.max(ms(d.updatedAt), ms(d.createdAt)) < cutoffMs;
    if (d.status === "accepted") return d.tripAt ? ms(d.tripAt) < cutoffMs : ms(d.createdAt) < cutoffMs;
    return d.status === "pending"; // পুরনো (createdAt কাটঅফের আগের — নিচের কোয়েরিতেই সীমা)
  };
  async function sweep(col, gone) {
    let removed = 0, last = null;
    for (let page = 0; page < 10; page++) {
      let q = db.collection(col).where("createdAt", "<", cutoff).orderBy("createdAt").limit(300);
      if (last) q = q.startAfter(last);
      const snap = await q.get();
      if (snap.empty) break;
      for (const d of snap.docs) {
        try { if (gone(d.data())) { await db.recursiveDelete(d.ref); removed++; } }
        catch (e) { console.error(`🧹 ${col}/${d.id} মোছা যায়নি:`, e.message || e); }
      }
      last = snap.docs[snap.docs.length - 1];
      if (snap.size < 300) break;
    }
    return removed;
  }
  try {
    const t = await sweep("trips", tripGone);
    const b = await sweep("transportBookings", bookingGone);
    if (t || b) console.log(`🧹 ${HISTORY_KEEP_DAYS} দিনের পুরনো হিস্ট্রি মোছা হয়েছে — ট্রিপ ${t}টা, বুকিং ${b}টা`);
  } catch (e) {
    console.error("🧹 ট্রিপ/বুকিং হিস্ট্রি পরিষ্কার করা যায়নি:", e.message || e);
  }
});

/* ==================== 📝 মতামত (feedback) — ৯০ দিন পর নিজে থেকে মোছা ====================
   feedback/{id}-এর createdAt (সার্ভারের সময়) ৯০ দিনের পুরনো হলে মুছে যায়।
   একটা মাত্র ফিল্ডে "<" খোঁজা, তাই আলাদা index লাগে না। প্রতিদিন একবার, একবারে ৪০০টা করে।
   ⚠️ শুধু feedback কালেকশনে হাত দেয়। */
exports.cleanupOldFeedback = onSchedule("every 24 hours", async () => {
  const cutoff = Timestamp.fromMillis(Date.now() - 90 * 86400000);
  let removed = 0;
  try {
    for (let round = 0; round < 10; round++) {
      const snap = await db.collection("feedback").where("createdAt", "<", cutoff).limit(400).get();
      if (snap.empty) break;
      const batch = db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      removed += snap.size;
      if (snap.size < 400) break;
    }
  } catch (e) {
    console.error("📝 feedback পরিষ্কার করা যায়নি:", e.message || e);
  }
  if (removed) console.log(`📝 feedback: ৯০ দিনের পুরনো ${removed}টা উত্তর মুছে ফেলা হয়েছে`);
});

/* ==================== 🔐 Honey Messenger — প্রাইভেসি মোডের মেসেজ অটো-মুছে ফেলা ====================
   প্রতি মিনিটে চলে — যেসব মেসেজে expiresAt (মেসেজ পাঠানোর ১ মিনিট পর)
   অতিক্রান্ত হয়ে গেছে, সেগুলো স্থায়ীভাবে মুছে ফেলা হয়। collectionGroup
   দিয়ে সব চ্যাটের messages সাব-কালেকশন একসাথে চেক করা হয়।
   ⚠️ Step 18 — deploy-ফোল্ডারের পুরনো ভার্সনে এই ফাংশনটাও ছিল, working
   copy-তে ছিল না — অপরিবর্তিতভাবে ফিরিয়ে আনা হলো। */
exports.cleanupExpiredPrivacyMessages = onSchedule("every 1 minutes", async () => {
  const now = Timestamp.now();
  const expiredSnap = await db.collectionGroup("messages")
    .where("expiresAt", "<", now)
    .get();
  if (expiredSnap.empty) return;
  await Promise.all(expiredSnap.docs.map((doc) => doc.ref.delete()));
  console.log(`🔐 প্রাইভেসি মোডের ${expiredSnap.size}টা মেয়াদোত্তীর্ণ মেসেজ মুছে ফেলা হয়েছে`);
});

/* ==================== 🐞 লগইন বাগ-ফিক্স — সার্ভার-সাইড অটো-লক ====================
   আগে login.html-এর recordFailedLogin() ক্লায়েন্ট থেকেই সরাসরি
   shops/{shopId}.status = "blocked" লেখার চেষ্টা করতো। কিন্তু ব্যর্থ-
   লগইনের মুহূর্তে ব্যবহারকারী সাধারণত unauthenticated থাকেন (সাইন-ইনই
   তো ব্যর্থ হয়েছে), আর firestore.rules-এ ওই রাইট isSignedIn() দাবি
   করে — তাই সেই রাইট প্রায়ই নীরবে ব্যর্থ হতো, অথচ ক্লায়েন্ট UI-তে
   "একাউন্ট ব্লক হয়ে গেছে" মেসেজ দেখানো হতো, বাস্তবে ডকুমেন্ট ব্লক না
   হওয়া সত্ত্বেও (loginAttempts কাউন্টার আর আসল status ফিল্ড আলাদা হয়ে
   যেত)। এছাড়া driver/rider রোলের ইমেইলের জন্য userData.shopId
   undefined থাকায় সেই রাইট crash করারও ঝুঁকি ছিল।

   এখন পুরো এনফোর্সমেন্টটা এখানে, Admin SDK দিয়ে (rules বাইপাস করে) —
   তাই ক্লায়েন্টের auth অবস্থা নির্বিশেষে নির্ভরযোগ্যভাবে কাজ করবে, আর
   সঠিক কালেকশনেই (role অনুযায়ী shops/transportDrivers/riders) লেখা
   হবে। শুধু users.email ফিল্ড থাকা একাউন্টের জন্যই কাজ করে (shop-owner/
   sub-user) — driver/rider সাইন-আপে users.email সেট হয় না (ফোন-ভিত্তিক
   সিন্থেটিক ইমেইল দিয়ে লগইন করেন), তাদের জন্য role-ভিত্তিক
   status/isVerified চেক login.html-এই সরাসরি হয়, এই ফাংশনের উপর
   নির্ভর করে না। */
exports.onFailedLoginThreshold = onDocumentWritten(
  "loginAttempts/{emailKey}",
  async (event) => {
    if (!event.data.after.exists) return; // ডকুমেন্ট ডিলিট হয়েছে (সফল লগইনের পর clearFailedLogin) — কিছু করার নেই
    const after = event.data.after.data();
    const count = after.count || 0;
    const MAX_FAILED_ATTEMPTS = 5; // login.html/firebase-init.js-এর ধ্রুবকের সাথে মিলিয়ে
    if (count < MAX_FAILED_ATTEMPTS) return;
    if (after.autoLockApplied) return; // একবার লক করা হয়ে থাকলে বারবার একই রাইট করার দরকার নেই

    // ডকুমেন্ট আইডি-ই normalize করা (trim+lowercase) ইমেইল — firebase-init.js-এর
    // normalizeLoginEmail()-এর সাথে মিলিয়ে
    const email = event.params.emailKey;
    try {
      const userQuery = await db.collection("users").where("email", "==", email).limit(1).get();
      if (userQuery.empty) return; // এই ইমেইলে কোনো shop-owner/sub-user একাউন্ট নেই — নিরাপদে কিছুই করা হলো না

      const userDoc = userQuery.docs[0];
      const userData = userDoc.data();
      const uid = userDoc.id;
      const blockedReason = "অতিরিক্ত ভুল পাসওয়ার্ড (auto-lock)";
      const blockedAt = FieldValue.serverTimestamp();

      if (userData.role === "transport_driver") {
        await db.collection("transportDrivers").doc(uid).set({ status: "blocked", blockedReason, blockedAt }, { merge: true });
      } else if (userData.role === "rider") {
        await db.collection("riders").doc(uid).set({ status: "blocked", blockedReason, blockedAt }, { merge: true });
      } else if (userData.shopId) {
        await db.collection("shops").doc(userData.shopId).set({ status: "blocked", blockedReason, blockedAt }, { merge: true });
      } else {
        return; // চেনা role/shopId নেই — নিরাপদে কিছুই করা হলো না
      }

      await event.data.after.ref.set({ autoLockApplied: true }, { merge: true });
      console.log(JSON.stringify({ event: "LOGIN_AUTOLOCK_APPLIED", email, role: userData.role || null }));
    } catch (e) {
      console.error(JSON.stringify({ event: "LOGIN_AUTOLOCK_FAILED", email, error: String(e && e.message || e) }));
    }
  }
);

/* ==================== 💬 ড্রাইভার-প্যাসেঞ্জার ইন-অ্যাপ চ্যাট ====================
   ⚠️ sendFcmToMessengerUser()-এর থেকে ইচ্ছাকৃতভাবে সম্পূর্ণ আলাদা —
   trips/{tripId}/chat সাবকালেকশন, Honey Messenger-এর messengerChats-এর
   সাথে কোনো সম্পর্ক নেই। parent trips ডকুমেন্ট থেকেই passengerId ও
   confirmedDriver.driverId পাওয়া যায় বলে আলাদা কোনো "participants"
   অ্যারে/লুকআপের দরকার নেই। প্রাপককে (প্রেরক বাদে অন্যজনকে) পুশ পাঠানো
   হয় — sendFcmToCustomer/sendFcmToTransportDriver দুটোই আগে থেকেই আছে
   (ট্রিপ-স্ট্যাটাস নোটিফিকেশনের জন্য তৈরি হয়েছিল), এখানে পুনর্ব্যবহার
   করা হচ্ছে। type আলাদা করে "trip-chat-passenger"/"trip-chat-driver" —
   firebase-messaging-sw.js-এ ট্যাপ করলে সঠিক অ্যাপে (Bazar/POS) পাঠানোর
   জন্য (onTripStatusNotify-এর trip-confirmed/trip-confirmed-driver
   বিভাজনের সাথে মিলিয়ে)। */
exports.onTripChatMessageCreated = onDocumentCreated(
  "trips/{tripId}/chat/{messageId}",
  async (event) => {
    const tripId = event.params.tripId;
    const messageData = event.data.data();
    const senderId = messageData.senderId;
    if (!senderId) return;

    const tripDoc = await db.collection("trips").doc(tripId).get();
    if (!tripDoc.exists) return;
    const trip = tripDoc.data();
    const passengerId = trip.passengerId;
    const driverId = trip.confirmedDriver && trip.confirmedDriver.driverId;
    if (!passengerId || !driverId) return;

    const body = (messageData.text || "").slice(0, 100);

    if (senderId === passengerId && driverId) {
      // প্যাসেঞ্জার পাঠিয়েছেন — ড্রাইভারকে জানানো
      await sendFcmToTransportDriver(
        driverId,
        `💬 ${trip.passengerName || "যাত্রী"}`,
        body,
        { type: "trip-chat-driver", tripId }
      );
    } else if (senderId === driverId && passengerId) {
      // ড্রাইভার পাঠিয়েছেন — প্যাসেঞ্জারকে জানানো
      const driverName = (trip.confirmedDriver && trip.confirmedDriver.driverName) || "ড্রাইভার";
      await sendFcmToCustomer(
        passengerId,
        `💬 ${driverName}`,
        body,
        { type: "trip-chat-passenger", tripId }
      );
    }
  }
);

/* ==================== 🕉️ সনাতনী পঞ্জিকা — সম্পূর্ণ গাণিতিক হিসাব (API-মুক্ত) ====================
   এখানকার সব কিছুই — তিথি, পক্ষ, নক্ষত্র, যোগ, করণ, সূর্যোদয়, সূর্যাস্ত,
   রাহুকাল — জ্যোতির্বৈজ্ঞানিক সূত্র দিয়ে হিসাব হয়। কোনো এক্সটার্নাল API,
   কোনো API key, কোনো মাসিক খরচ, কোনো দৈনিক লিমিট নেই।

   ⚠️ honey-bee-bazar.html-এও ঠিক এই একই সূত্রগুলো আছে (hbGetPanchang ইত্যাদি)।
   একটা বদলালে অন্যটাও বদলাতে হবে, নাহলে অ্যাপ আর নোটিফিকেশনে দুই রকম তিথি
   দেখাবে। (একই ফাইলে রাখা যায় না — একটা ব্রাউজারে চলে, আরেকটা সার্ভারে।)

   নির্ভুলতা: তিথি/নক্ষত্র/যোগ/করণ Lahiri অয়নাংশ ধরে হিসাব — প্রচলিত ছাপা
   পঞ্জিকার সাথে সাধারণত মিলে যায়, তবে তিথি বদলের ঠিক মুহূর্ত নিয়ে সামান্য
   পার্থক্য থাকতে পারে। সূর্যোদয়/সূর্যাস্ত প্রমিত সূত্রে (refraction ধরে
   -0.833°) — বাস্তবের সাথে সাধারণত ১-২ মিনিটের মধ্যে থাকে। */

function panNorm360(x){ x = x % 360; return x < 0 ? x + 360 : x; }
function panJulianDay(date){ return date.getTime() / 86400000 + 2440587.5; }
function panJdToDate(jd){ return new Date((jd - 2440587.5) * 86400000); }
const PAN_RAD = Math.PI / 180;

// ---- সূর্যের দ্রাঘিমাংশ (Meeus, অধ্যায় ২৫) ----
// পার্থিব সময় (TT) ও UTC-র পার্থক্য — ২০২৬-এর জন্য প্রায় ৭২ সেকেন্ড
const PAN_DELTA_T_DAYS = 72 / 86400;
function panSunLonTropical(jd){
  const T = (jd + PAN_DELTA_T_DAYS - 2451545.0) / 36525;
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = panNorm360(357.52911 + 35999.05029 * T - 0.0001537 * T * T) * PAN_RAD;
  const C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M)
          + (0.019993 - 0.000101 * T) * Math.sin(2 * M)
          + 0.000289 * Math.sin(3 * M);
  return panNorm360(L0 + C);
}

// ---- চন্দ্রের দ্রাঘিমাংশ (Meeus, অধ্যায় ৪৭ — ELP-2000/82 সংক্ষিপ্ত রূপ) ----
// [D, M, M', F, সহগ (১০⁻⁶ ডিগ্রিতে)]
const PAN_MOON_TERMS = [
  [0,0,1,0,6288774],[2,0,-1,0,1274027],[2,0,0,0,658314],[0,0,2,0,213618],
  [0,1,0,0,-185116],[0,0,0,2,-114332],[2,0,-2,0,58793],[2,-1,-1,0,57066],
  [2,0,1,0,53322],[2,-1,0,0,45758],[0,1,-1,0,-40923],[1,0,0,0,-34720],
  [0,1,1,0,-30383],[2,0,0,-2,15327],[0,0,1,2,-12528],[0,0,1,-2,10980],
  [4,0,-1,0,10675],[0,0,3,0,10034],[4,0,-2,0,8548],[2,1,-1,0,-7888],
  [2,1,0,0,-6766],[1,0,-1,0,-5163],[1,1,0,0,4987],[2,-1,1,0,4036],
  [2,0,2,0,3994],[4,0,0,0,3861],[2,0,-3,0,3665],[0,1,-2,0,-2689],
  [2,0,-1,2,-2602],[2,-1,-2,0,2390],[1,0,1,0,-2348],[2,-2,0,0,2236],
  [0,1,2,0,-2120],[0,2,0,0,-2069],[2,-2,-1,0,2048],[2,0,1,-2,-1773],
  [2,0,0,2,-1595],[4,-1,-1,0,1215],[0,0,2,2,-1110],[3,0,-1,0,-892],
  [2,1,1,0,-810],[4,-1,-2,0,759],[0,2,-1,0,-713],[2,2,-1,0,-700],
  [2,1,-2,0,691],[2,-1,0,-2,596],[4,0,1,0,549],[0,0,4,0,537],
  [4,-1,0,0,520],[1,0,-2,0,-487],[2,1,0,-2,-399],[0,0,2,-2,-381],
  [1,1,1,0,351],[3,0,-2,0,-340],[4,0,-3,0,330],[2,-1,2,0,327],
  [0,2,1,0,-323],[1,1,-1,0,299],[2,0,3,0,294],
];
function panMoonLonTropical(jd){
  const T = (jd + PAN_DELTA_T_DAYS - 2451545.0) / 36525;
  const T2 = T*T, T3 = T2*T, T4 = T3*T;
  const Lp = panNorm360(218.3164477 + 481267.88123421*T - 0.0015786*T2 + T3/538841 - T4/65194000);
  const D  = panNorm360(297.8501921 + 445267.1114034*T - 0.0018819*T2 + T3/545868 - T4/113065000);
  const M  = panNorm360(357.5291092 + 35999.0502909*T - 0.0001536*T2 + T3/24490000);
  const Mp = panNorm360(134.9633964 + 477198.8675055*T + 0.0087414*T2 + T3/69699 - T4/14712000);
  const F  = panNorm360(93.2720950 + 483202.0175233*T - 0.0036539*T2 - T3/3526000 + T4/863310000);
  const A1 = panNorm360(119.75 + 131.849*T);
  const A2 = panNorm360(53.09 + 479264.290*T);
  const E = 1 - 0.002516*T - 0.0000074*T2;

  let sigmaL = 0;
  for (let i = 0; i < PAN_MOON_TERMS.length; i++) {
    const t = PAN_MOON_TERMS[i];
    const arg = (t[0]*D + t[1]*M + t[2]*Mp + t[3]*F) * PAN_RAD;
    const am = t[1] < 0 ? -t[1] : t[1];
    const e = am === 1 ? E : (am === 2 ? E * E : 1);
    sigmaL += t[4] * e * Math.sin(arg);
  }
  // শুক্র ও বৃহস্পতির প্রভাব এবং পৃথিবীর চ্যাপ্টা ভাবের সংশোধন
  sigmaL += 3958 * Math.sin(A1 * PAN_RAD) + 1962 * Math.sin((Lp - F) * PAN_RAD) + 318 * Math.sin(A2 * PAN_RAD);
  return panNorm360(Lp + sigmaL / 1000000);
}

function panAyanamsaLahiri(year){ return 23.85 + (year - 2000) * 0.0137; }

const PAN_TITHI_LIGHT = ["প্রতিপদ","দ্বিতীয়া","তৃতীয়া","চতুর্থী","পঞ্চমী","ষষ্ঠী","সপ্তমী","অষ্টমী","নবমী","দশমী","একাদশী","দ্বাদশী","ত্রয়োদশী","চতুর্দশী","পূর্ণিমা"];
const PAN_TITHI_DARK = ["প্রতিপদ","দ্বিতীয়া","তৃতীয়া","চতুর্থী","পঞ্চমী","ষষ্ঠী","সপ্তমী","অষ্টমী","নবমী","দশমী","একাদশী","দ্বাদশী","ত্রয়োদশী","চতুর্দশী","অমাবস্যা"];
const PAN_NAKSHATRA = ["অশ্বিনী","ভরণী","কৃত্তিকা","রোহিণী","মৃগশিরা","আর্দ্রা","পুনর্বসু","পুষ্যা","আশ্লেষা","মঘা","পূর্বাফাল্গুনী","উত্তরাফাল্গুনী","হস্তা","চিত্রা","স্বাতী","বিশাখা","অনুরাধা","জ্যেষ্ঠা","মূলা","পূর্বাষাঢ়া","উত্তরাষাঢ়া","শ্রবণা","ধনিষ্ঠা","শতভিষা","পূর্বভাদ্রপদ","উত্তরভাদ্রপদ","রেবতী"];
const PAN_YOGA = ["বিষ্কম্ভ","প্রীতি","আয়ুষ্মান","সৌভাগ্য","শোভন","অতিগণ্ড","সুকর্মা","ধৃতি","শূল","গণ্ড","বৃদ্ধি","ধ্রুব","ব্যাঘাত","হর্ষণ","বজ্র","সিদ্ধি","ব্যতীপাত","বরীয়ান","পরিঘ","শিব","সিদ্ধ","সাধ্য","শুভ","শুক্ল","ব্রহ্ম","ঐন্দ্র","বৈধৃতি"];
const PAN_KARANA_REPEAT = ["বব","বালব","কৌলব","তৈতিল","গর","বণিজ","বিষ্টি"];

// শুধু তিথি+পক্ষ (রিমাইন্ডার ফাংশনের জন্য যথেষ্ট)
function panGetTithi(dateUtc){
  const jd = panJulianDay(dateUtc);
  const diff = panNorm360(panMoonLonTropical(jd) - panSunLonTropical(jd));
  const tithiIdx = Math.floor(diff / 12);
  return {
    tithiName: tithiIdx < 15 ? PAN_TITHI_LIGHT[tithiIdx] : PAN_TITHI_DARK[tithiIdx - 15],
    paksha: tithiIdx < 15 ? "শুক্লপক্ষ" : "কৃষ্ণপক্ষ",
  };
}

// তিথি + নক্ষত্র + যোগ + করণ
function panGetFullPanchang(dateUtc){
  const jd = panJulianDay(dateUtc);
  const sunT = panSunLonTropical(jd);
  const moonT = panMoonLonTropical(jd);
  const diff = panNorm360(moonT - sunT);

  const tithiIdx = Math.floor(diff / 12);
  const tithiName = tithiIdx < 15 ? PAN_TITHI_LIGHT[tithiIdx] : PAN_TITHI_DARK[tithiIdx - 15];
  const paksha = tithiIdx < 15 ? "শুক্লপক্ষ" : "কৃষ্ণপক্ষ";

  const karanaIdx = Math.floor(diff / 6);
  let karanaName;
  if (karanaIdx === 0) karanaName = "কিংস্তুঘ্ন";
  else if (karanaIdx >= 57) karanaName = ["শকুনি","চতুষ্পদ","নাগ"][karanaIdx - 57];
  else karanaName = PAN_KARANA_REPEAT[(karanaIdx - 1) % 7];

  const ayan = panAyanamsaLahiri(dateUtc.getUTCFullYear());
  const sunSid = panNorm360(sunT - ayan);
  const moonSid = panNorm360(moonT - ayan);
  const nakIdx = Math.floor(moonSid / (360 / 27)) % 27;
  const yogaIdx = Math.floor(panNorm360(sunSid + moonSid) / (360 / 27)) % 27;

  return {
    tithi: tithiName,
    paksha,
    nakshatra: PAN_NAKSHATRA[nakIdx],
    yoga: PAN_YOGA[yogaIdx],
    karana: karanaName,
  };
}

/* সূর্যোদয়/সূর্যাস্ত — প্রমিত "sunrise equation"। dateStr ওই জায়গার স্থানীয়
   তারিখ (YYYY-MM-DD), lon পূর্ব-ধনাত্মক (ঢাকা = +90.41)। ফেরত আসে UTC Date। */
function panSunTimes(dateStr, lat, lon){
  const jdMid = panJulianDay(new Date(dateStr + "T00:00:00Z"));
  const n = Math.round(jdMid - 2451545.0 + 0.0008);
  const Jstar = n - lon / 360;
  const M = panNorm360(357.5291 + 0.98560028 * Jstar);
  const C = 1.9148 * Math.sin(M * PAN_RAD) + 0.0200 * Math.sin(2 * M * PAN_RAD) + 0.0003 * Math.sin(3 * M * PAN_RAD);
  const lambda = panNorm360(M + C + 180 + 102.9372);
  const Jtransit = 2451545.0 + Jstar + 0.0053 * Math.sin(M * PAN_RAD) - 0.0069 * Math.sin(2 * lambda * PAN_RAD);
  const delta = Math.asin(Math.sin(lambda * PAN_RAD) * Math.sin(23.4397 * PAN_RAD));
  const cosOmega = (Math.sin(-0.833 * PAN_RAD) - Math.sin(lat * PAN_RAD) * Math.sin(delta)) /
                   (Math.cos(lat * PAN_RAD) * Math.cos(delta));
  // মেরু অঞ্চলে কোনো কোনো দিন সূর্য ওঠে/ডোবে না — তখন সময় দেওয়া হয় না
  if (cosOmega > 1 || cosOmega < -1) return { sunrise: null, sunset: null };
  const omegaDeg = Math.acos(cosOmega) / PAN_RAD;
  return {
    sunrise: panJdToDate(Jtransit - omegaDeg / 360),
    sunset: panJdToDate(Jtransit + omegaDeg / 360),
  };
}

// "+06:00" → 360 মিনিট
function panParseTzOffsetMinutes(tz){
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(String(tz || "").trim());
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

// UTC Date → ওই জায়গার স্থানীয় সময়, "6:10 AM" ফরম্যাটে
function panFmtLocalTime(dateUtc, tzOffsetMinutes){
  if (!dateUtc) return null;
  const d = new Date(dateUtc.getTime() + tzOffsetMinutes * 60000);
  const h = d.getUTCHours(), mi = d.getUTCMinutes();
  const suffix = h >= 12 ? "PM" : "AM";
  let h12 = h % 12; if (h12 === 0) h12 = 12;
  return h12 + ":" + String(mi).padStart(2, "0") + " " + suffix;
}

/* ⏱️ শুভ/অশুভ সময় (মুহূর্ত) — সবই সূর্যোদয়-সূর্যাস্ত আর বার থেকে নির্ধারিত
   প্রচলিত নিয়ম। এখানে কোনো আনুমানিকতা নেই — দিনটাকে নির্দিষ্ট সংখ্যক ভাগে
   ভাগ করে বার অনুযায়ী ভাগ বেছে নেওয়া, ব্যস।

   রাহুকাল/যমগণ্ড/গুলিক — দিন ৮ ভাগ। অভিজিৎ মুহূর্ত — দিন ১৫ ভাগের ৮ম ভাগ
   (দুপুরের আশেপাশে), সাধারণত দিনের সবচেয়ে শুভ সময় ধরা হয়। */
const PAN_RAHU_SEGMENT_BY_WEEKDAY = [7, 1, 6, 4, 5, 3, 2];      // রবি→শনি (০-ভিত্তিক)
const PAN_YAMAGANDA_SEGMENT_BY_WEEKDAY = [4, 3, 2, 1, 0, 6, 5];
const PAN_GULIKA_SEGMENT_BY_WEEKDAY = [6, 5, 4, 3, 2, 1, 0];

function panDaySegment(sunrise, sunset, totalParts, index, tzOffsetMinutes){
  if (!sunrise || !sunset) return null;
  const segMs = (sunset.getTime() - sunrise.getTime()) / totalParts;
  const start = new Date(sunrise.getTime() + index * segMs);
  const end = new Date(start.getTime() + segMs);
  return panFmtLocalTime(start, tzOffsetMinutes) + " - " + panFmtLocalTime(end, tzOffsetMinutes);
}
function panRahuKaal(sunrise, sunset, weekday, tzOffsetMinutes){
  return panDaySegment(sunrise, sunset, 8, PAN_RAHU_SEGMENT_BY_WEEKDAY[weekday], tzOffsetMinutes);
}
function panMuhurats(sunrise, sunset, weekday, tzOffsetMinutes){
  return {
    abhijit: panDaySegment(sunrise, sunset, 15, 7, tzOffsetMinutes),
    rahuKaal: panRahuKaal(sunrise, sunset, weekday, tzOffsetMinutes),
    yamaganda: panDaySegment(sunrise, sunset, 8, PAN_YAMAGANDA_SEGMENT_BY_WEEKDAY[weekday], tzOffsetMinutes),
    gulika: panDaySegment(sunrise, sunset, 8, PAN_GULIKA_SEGMENT_BY_WEEKDAY[weekday], tzOffsetMinutes),
  };
}

/* 🌕 চান্দ্র মাস — পরবর্তী অমাবস্যার সময় সূর্য কোন রাশিতে, তা দিয়ে মাসের নাম
   (amanta রীতি — honey-bee-bazar.html-এর hbGetPanchang-ও ঠিক এই নিয়মেই চলে) */
const PAN_HINDU_MONTHS = ["চৈত্র","বৈশাখ","জ্যৈষ্ঠ","আষাঢ়","শ্রাবণ","ভাদ্রপদ","আশ্বিন","কার্তিক","অগ্রহায়ণ","পৌষ","মাঘ","ফাল্গুন"];
function panDiffAt(jd){ return panNorm360(panMoonLonTropical(jd) - panSunLonTropical(jd)); }
function panFindNextNewMoon(jdNow){
  let step = 0.5, jd1 = jdNow, d1 = panDiffAt(jd1);
  for (let i = 0; i < 200; i++) {
    const jd2 = jd1 + step, d2 = panDiffAt(jd2);
    if (d2 < d1 - 180) {
      let lo = jd1, hi = jd2;
      for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (panDiffAt(mid) < 180) hi = mid; else lo = mid; }
      return hi;
    }
    jd1 = jd2; d1 = d2;
  }
  return jdNow;
}
function panHinduMonth(dateUtc){
  const nm = panFindNextNewMoon(panJulianDay(dateUtc));
  const sunSid = panNorm360(panSunLonTropical(nm) - panAyanamsaLahiri(dateUtc.getUTCFullYear()));
  return PAN_HINDU_MONTHS[Math.floor(sunSid / 30) % 12];
}

/* 🌸 উৎসবের তালিকা — (চান্দ্র মাস + পক্ষ + তিথি + আচারের সময়) নিয়মে, তাই
   প্রতি বছর নিজে থেকেই ঠিক তারিখে পড়ে, কোনো বছরভিত্তিক তালিকা হাতে আপডেট
   করতে হয় না।

   🕐 "আচারের সময়" কেন দরকার: প্রতিটা উৎসবের নিয়ম আলাদা। বিজয়া দশমী অপরাহ্ণের
   আচার, কালী পূজা ও শিবরাত্রি নিশীথের (মধ্যরাতের), ভাই ফোঁটা ও রাখি সকালের,
   ছট পূজা সন্ধ্যার। তাই শুধু "ওই দিনে তিথিটা আছে কি না" দেখলে হয় না — দিনের
   কোন সময়ে আছে সেটাই আসল। দুর্গা পূজার নবমী-দশমীর মধ্যে এক দিনের পার্থক্য
   এখান থেকেই আসে।

   ✅ ২০২৬ সালের প্রকাশিত তারিখের সাথে মিলিয়ে দেখা হয়েছে — নিচের ১৭টা উৎসবের
   প্রতিটাই মিলেছে (সরস্বতী পূজা, শিবরাত্রি, দোল, রাম নবমী, অক্ষয় তৃতীয়া,
   রাখি, জন্মাষ্টমী, গণেশ চতুর্থী, মহালয়া, দুর্গা পূজার পাঁচ দিন, কালী পূজা,
   ভাই ফোঁটা, ছট পূজা)। */
const PAN_OBSERVE_WINDOWS = {
  sunrise:  [[5, 30], [7, 0]],      // প্রাতঃকাল
  noon:     [[10, 30], [13, 30]],   // মধ্যাহ্ন
  aparahna: [[13, 30], [16, 0]],    // অপরাহ্ণ
  pradosh:  [[17, 30], [20, 0]],    // প্রদোষ (সন্ধ্যা)
  midnight: [[23, 0], [24, 30]],    // নিশীথ
};

const PAN_FESTIVALS = [
  { month:"মাঘ",      paksha:"শুক্লপক্ষ", tithi:"পঞ্চমী",    at:"sunrise",  name:"সরস্বতী পূজা (বসন্ত পঞ্চমী)" },
  { month:"মাঘ",      paksha:"কৃষ্ণপক্ষ", tithi:"চতুর্দশী",  at:"midnight", name:"মহা শিবরাত্রি" },
  { month:"ফাল্গুন",  paksha:"শুক্লপক্ষ", tithi:"পূর্ণিমা",  at:"sunrise",  name:"দোল পূর্ণিমা" },
  { month:"চৈত্র",    paksha:"শুক্লপক্ষ", tithi:"নবমী",      at:"noon",     name:"রাম নবমী" },
  { month:"বৈশাখ",    paksha:"শুক্লপক্ষ", tithi:"তৃতীয়া",   at:"noon",     name:"অক্ষয় তৃতীয়া" },
  { month:"আষাঢ়",    paksha:"শুক্লপক্ষ", tithi:"দ্বিতীয়া", at:"noon",     name:"রথযাত্রা" },
  { month:"শ্রাবণ",   paksha:"শুক্লপক্ষ", tithi:"পূর্ণিমা",  at:"sunrise",  name:"রাখি পূর্ণিমা / ঝুলন" },
  { month:"শ্রাবণ",   paksha:"কৃষ্ণপক্ষ", tithi:"অষ্টমী",    at:"midnight", name:"জন্মাষ্টমী" },
  { month:"ভাদ্রপদ",  paksha:"শুক্লপক্ষ", tithi:"চতুর্থী",   at:"noon",     name:"গণেশ চতুর্থী" },
  { month:"ভাদ্রপদ",  paksha:"কৃষ্ণপক্ষ", tithi:"অমাবস্যা",  at:"noon",     name:"মহালয়া" },
  { month:"আশ্বিন",   paksha:"শুক্লপক্ষ", tithi:"ষষ্ঠী",     at:"noon",     name:"দুর্গা পূজা — মহাষষ্ঠী" },
  { month:"আশ্বিন",   paksha:"শুক্লপক্ষ", tithi:"সপ্তমী",    at:"noon",     name:"দুর্গা পূজা — মহাসপ্তমী" },
  { month:"আশ্বিন",   paksha:"শুক্লপক্ষ", tithi:"অষ্টমী",    at:"noon",     name:"দুর্গা পূজা — মহাষ্টমী" },
  { month:"আশ্বিন",   paksha:"শুক্লপক্ষ", tithi:"নবমী",      at:"noon",     name:"দুর্গা পূজা — মহানবমী" },
  { month:"আশ্বিন",   paksha:"শুক্লপক্ষ", tithi:"দশমী",      at:"aparahna", name:"বিজয়া দশমী" },
  { month:"আশ্বিন",   paksha:"শুক্লপক্ষ", tithi:"পূর্ণিমা",  at:"midnight", name:"কোজাগরী লক্ষ্মী পূজা" },
  { month:"আশ্বিন",   paksha:"কৃষ্ণপক্ষ", tithi:"অমাবস্যা",  at:"midnight", name:"কালী পূজা / দীপাবলি" },
  { month:"কার্তিক",  paksha:"শুক্লপক্ষ", tithi:"দ্বিতীয়া", at:"sunrise",  name:"ভাই ফোঁটা" },
  { month:"কার্তিক",  paksha:"শুক্লপক্ষ", tithi:"ষষ্ঠী",     at:"pradosh",  name:"ছট পূজা" },
];

// স্থানীয় তারিখ + ঘণ্টা-মিনিট → আসল UTC মুহূর্ত
function panLocalMoment(dateStr, tzOffsetMinutes, hour, minute){
  return new Date(new Date(dateStr + "T00:00:00Z").getTime() - tzOffsetMinutes * 60000 + (hour * 60 + minute) * 60000);
}

/* তিথি সময়ের সাথে একমুখী এগোয়, আর একটা জানালা (সর্বোচ্চ ~৩ ঘণ্টা) কখনোই
   একটার বেশি তিথি-সন্ধিক্ষণ ধরতে পারে না — তাই জানালার শুরু ও শেষ, এই দুটো
   মুহূর্ত দেখলেই ভেতরের সব তিথি জানা হয়ে যায় */
function panTithiInWindow(dateStr, tzOffsetMinutes, kind, tithiName, paksha){
  const w = PAN_OBSERVE_WINDOWS[kind];
  const a = panGetTithi(panLocalMoment(dateStr, tzOffsetMinutes, w[0][0], w[0][1]));
  const b = panGetTithi(panLocalMoment(dateStr, tzOffsetMinutes, w[1][0], w[1][1]));
  return (a.tithiName === tithiName && a.paksha === paksha) || (b.tithiName === tithiName && b.paksha === paksha);
}

function panFestivalsForLocalDate(dateStr, tzOffsetMinutes){
  const prevStr = new Date(new Date(dateStr + "T00:00:00Z").getTime() - 86400000).toISOString().slice(0, 10);
  const month = panHinduMonth(panLocalMoment(dateStr, tzOffsetMinutes, 12, 0));
  const out = [];
  for (const fv of PAN_FESTIVALS) {
    if (fv.month !== month) continue;
    if (!panTithiInWindow(dateStr, tzOffsetMinutes, fv.at, fv.tithi, fv.paksha)) continue;
    // আগের দিনেও একই সময়ে তিথিটা থাকলে আজকেরটা "প্রথম দিন" নয়
    if (panTithiInWindow(prevStr, tzOffsetMinutes, fv.at, fv.tithi, fv.paksha)) continue;
    out.push(fv);
  }
  return out;
}

/* বিশেষ দিন — উৎসব + নিয়মিত তিথিভিত্তিক দিন, দুটোই */
function panEventsForLocalDate(dateStr, tzOffsetMinutes){
  const events = panFestivalsForLocalDate(dateStr, tzOffsetMinutes)
    .map((fv)=> ({ name: fv.name, description: "স্থানীয় পঞ্জিকা মিলিয়ে নিন।" }));
  const noonUtc = panLocalMoment(dateStr, tzOffsetMinutes, 12, 0);
  const p = panGetTithi(noonUtc);
  if (p.tithiName === "একাদশী") events.push({ name: "একাদশী", description: p.paksha + " একাদশী — উপবাস, বিষ্ণু পূজা ও দানের দিন।" });
  else if (p.tithiName === "পূর্ণিমা") events.push({ name: "পূর্ণিমা", description: "পূর্ণিমা তিথি।" });
  else if (p.tithiName === "অমাবস্যা") events.push({ name: "অমাবস্যা", description: "অমাবস্যা তিথি — পিতৃ তর্পণের দিন।" });
  else if (p.tithiName === "ত্রয়োদশী") events.push({ name: "প্রদোষ", description: "প্রদোষ — শিব পূজার শুভ সময়।" });
  return events;
}

/* ==================== 🕉️ getPanchangData — ক্লায়েন্টের "আজ" কার্ড ও দিনের বিস্তারিত ====================
   ক্লায়েন্ট পাঠায় { date, latitude, longitude, timezone, cityKey, city, country }।
   আগে এখানে Vedika API কল হতো; এখন পুরোটাই উপরের গণিতে হিসাব হয়, তাই কোনো
   API key বা নেটওয়ার্ক কল লাগে না। ফেরতের শেপ আগের মতোই রাখা হয়েছে, যাতে
   honey-bee-bazar.html-এ কোনো পরিবর্তন করতে না হয়।

   panchangDays ক্যাশ রাখা হচ্ছে আগের মতোই — এখন খরচ বাঁচানোর জন্য নয়, বরং
   একই শহরের সবাই একই ফল দেখে সেটা নিশ্চিত করতে ও ভবিষ্যতে অ্যাডমিন চাইলে
   কোনো দিনের তথ্য নিজে সংশোধন করে রাখতে পারবেন বলে। */
exports.getPanchangData = onCall(async (request) => {
  const data = request.data || {};
  const date = typeof data.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.date)
    ? data.date
    : new Date().toISOString().slice(0, 10);
  const latitude = Number(data.latitude);
  const longitude = Number(data.longitude);
  const timezone = typeof data.timezone === "string" && data.timezone ? data.timezone : "+00:00";
  const cityKey = (typeof data.cityKey === "string" && data.cityKey.trim())
    ? data.cityKey.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "_")
    : null;
  const cityLabel = typeof data.city === "string" && data.city.trim() ? data.city.trim() : null;
  const country = typeof data.country === "string" && data.country.trim() ? data.country.trim() : null;

  if (!cityKey || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new HttpsError("invalid-argument", "cityKey, latitude, longitude দরকার — সঠিকভাবে পাঠানো হয়নি।");
  }

  const docId = `${cityKey}_${date}`;
  const cacheRef = db.collection("panchangDays").doc(docId);

  // আগে সেভ করা থাকলে সেটাই (অ্যাডমিন কিছু সংশোধন করে থাকলে তা-ও এখানেই থাকবে)
  try {
    const cacheDoc = await cacheRef.get();
    if (cacheDoc.exists) {
      const cached = cacheDoc.data();
      return {
        source: "cache", cityKey, date,
        city: cached.city || cityLabel, country: cached.country || country,
        tithi: cached.tithi, paksha: cached.paksha, nakshatra: cached.nakshatra,
        yoga: cached.yoga, karana: cached.karana, hinduMonth: cached.hinduMonth || null,
        sunrise: cached.sunrise, sunset: cached.sunset,
        moonrise: cached.moonrise || null, moonset: cached.moonset || null,
        rahuKaal: cached.rahuKaal,
        abhijit: cached.abhijit || null, yamaganda: cached.yamaganda || null, gulika: cached.gulika || null,
        events: cached.events || [],
      };
    }
  } catch (e) {
    console.warn(JSON.stringify({ event: "PANCHANG_CACHE_READ_FAILED", error: String((e && e.message) || e) }));
  }

  const tzOffsetMinutes = panParseTzOffsetMinutes(timezone);
  // তিথি দিনের মাঝেও বদলায় — দিনটার প্রতিনিধি সময় হিসেবে স্থানীয় দুপুর ১২টা ধরা হচ্ছে
  const localNoonUtc = new Date(new Date(date + "T12:00:00Z").getTime() - tzOffsetMinutes * 60000);
  const pan = panGetFullPanchang(localNoonUtc);
  const sun = panSunTimes(date, latitude, longitude);
  const weekday = new Date(date + "T12:00:00Z").getUTCDay();

  const muhurats = panMuhurats(sun.sunrise, sun.sunset, weekday, tzOffsetMinutes);
  const computed = {
    tithi: pan.tithi,
    paksha: pan.paksha,
    nakshatra: pan.nakshatra,
    yoga: pan.yoga,
    karana: pan.karana,
    hinduMonth: panHinduMonth(localNoonUtc),
    sunrise: panFmtLocalTime(sun.sunrise, tzOffsetMinutes),
    sunset: panFmtLocalTime(sun.sunset, tzOffsetMinutes),
    // চন্দ্রোদয়/চন্দ্রাস্ত এখনো হিসাব করা হয় না (অ্যাপে কোথাও দেখানোও হয় না)
    moonrise: null,
    moonset: null,
    rahuKaal: muhurats.rahuKaal,
    abhijit: muhurats.abhijit,       // ⏱️ দিনের সবচেয়ে শুভ সময়
    yamaganda: muhurats.yamaganda,   // অশুভ
    gulika: muhurats.gulika,         // অশুভ
    events: panEventsForLocalDate(date, tzOffsetMinutes),
  };

  try {
    await cacheRef.set({
      cityKey, date, city: cityLabel, country,
      latitude, longitude, timezone,
      ...computed,
      source: "local-calc",
      fetchedAt: FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.warn(JSON.stringify({ event: "PANCHANG_CACHE_WRITE_FAILED", error: String((e && e.message) || e) }));
  }

  return { source: "live", cityKey, date, city: cityLabel, country, ...computed };
});

/* ==================== 🔔 পঞ্জিকা রিমাইন্ডার নোটিফিকেশন (Phase 3) ====================
   একাদশী/পূর্ণিমা/অমাবস্যার ঠিক আগের দিন সকাল ৮টায় (ব্যবহারকারীর নিজের টাইমজোন
   অনুযায়ী) পুশ নোটিফিকেশন যায়। তিথি বের করতে উপরের একই গণিতই (panGetTithi)
   ব্যবহার হয়, তাই অ্যাপে যা দেখা যায় নোটিফিকেশনেও ঠিক সেটাই যায় — কোনো API
   কল বা খরচ নেই। */

// ব্যবহারকারীর টাইমজোনে "এখন" কত — tzOffsetMinutes হলো UTC থেকে কত মিনিট এগিয়ে
// (ঢাকা = ৩৬০, রিয়াদ = ১৮০)
function panLocalParts(nowUtc, tzOffsetMinutes){
  const offsetMs = tzOffsetMinutes * 60000;
  const localMs = nowUtc.getTime() + offsetMs;        // ব্যবহারকারীর ওয়াল-ক্লক (UTC হিসেবে পড়তে হবে)
  const localMidnightMs = Math.floor(localMs / 86400000) * 86400000; // আজ স্থানীয় ১২টা রাত
  // তিথি দিনের মাঝেও বদলায়, তাই প্রতিটি দিনের প্রতিনিধি সময় স্থানীয় দুপুর ১২টা
  const noonOf = (dayOffset)=> new Date(localMidnightMs + dayOffset * 86400000 + 12 * 3600000 - offsetMs);
  const keyOf = (dayOffset)=> new Date(localMs + dayOffset * 86400000).toISOString().slice(0, 10);
  return {
    hour: new Date(localMs).getUTCHours(),
    dateKey: keyOf(0),
    todayNoonUtc: noonOf(0),
    tomorrowNoonUtc: noonOf(1),
    tomorrowDateKey: keyOf(1),
    // উৎসবের খবর দুদিন আগে যায় — প্রস্তুতির জন্য, আর আমাদের তিথির হিসাব এক
    // দিন এদিক-ওদিক হলেও "কবে" প্রশ্নটা তখন আর জরুরি থাকে না
    dayAfterNoonUtc: noonOf(2),
    dayAfterDateKey: keyOf(2),
  };
}

const PAN_REMINDER_HOUR = 8; // ব্যবহারকারীর স্থানীয় সকাল ৮টা

/* প্রতি ঘণ্টায় একবার চলে — প্রতিটি সাবস্ক্রাইবারের নিজের টাইমজোনে যখন সকাল ৮টা,
   তখনই তার রিমাইন্ডার যায় (ঢাকা ও রিয়াদ — দুই জায়গার ব্যবহারকারীর জন্যই সঠিক
   সময়ে)। একই দিনে দুইবার যাতে না যায়, তাই customers/{uid}-এ lastSentDate রাখা হয়। */
exports.panchangDailyReminder = onSchedule("every 60 minutes", async () => {
  const nowUtc = new Date();
  let subs;
  try {
    subs = await db.collection("customers").where("panchangNotifyEnabled", "==", true).get();
  } catch (e) {
    console.error(JSON.stringify({ event: "PANCHANG_REMINDER_QUERY_FAILED", error: String((e && e.message) || e) }));
    return;
  }
  if (subs.empty) return;

  const CONFIRM_LINE = " (স্থানীয় পঞ্জিকা মিলিয়ে নিন)";
  let sent = 0;

  for (const doc of subs.docs) {
    try {
      const c = doc.data() || {};
      const prefs = c.panchangNotify || {};
      if (!c.fcmToken) continue;

      const tzOffsetMinutes = Number.isFinite(Number(prefs.tzOffsetMinutes)) ? Number(prefs.tzOffsetMinutes) : 360;
      const local = panLocalParts(nowUtc, tzOffsetMinutes);
      if (local.hour !== PAN_REMINDER_HOUR) continue;

      const lastSent = prefs.lastSent || {};
      const messages = []; // { kind, title, body, dateKey }

      // ১) আগামীকালের তিথি — একাদশী / পূর্ণিমা / অমাবস্যা
      const tomorrow = panGetTithi(local.tomorrowNoonUtc);
      if (tomorrow.tithiName === "একাদশী" && prefs.ekadashi) {
        messages.push({ kind: "ekadashi", title: "🌸 আগামীকাল একাদশী",
          body: "আগামীকাল " + tomorrow.paksha + " একাদশী — উপবাস ও পূজার প্রস্তুতি নিয়ে রাখুন।" + CONFIRM_LINE,
          dateKey: local.tomorrowDateKey });
      } else if (tomorrow.tithiName === "পূর্ণিমা" && prefs.moon) {
        messages.push({ kind: "moon", title: "🌕 আগামীকাল পূর্ণিমা",
          body: "আগামীকাল পূর্ণিমা তিথি।" + CONFIRM_LINE, dateKey: local.tomorrowDateKey });
      } else if (tomorrow.tithiName === "অমাবস্যা" && prefs.moon) {
        messages.push({ kind: "moon", title: "🌑 আগামীকাল অমাবস্যা",
          body: "আগামীকাল অমাবস্যা তিথি।" + CONFIRM_LINE, dateKey: local.tomorrowDateKey });
      }

      // ২) উৎসব — দুদিন আগে প্রস্তুতির খবর ("আজই করুন" বলা হয় না, কারণ
      //    আমাদের তিথির হিসাব এক দিন এদিক-ওদিক হতে পারে)
      if (prefs.festival) {
        const fests = panFestivalsForLocalDate(local.dayAfterDateKey, tzOffsetMinutes);
        if (fests.length) {
          const names = fests.map((fv)=> fv.name).join(", ");
          messages.push({ kind: "festival", title: "🎉 সামনে " + fests[0].name,
            body: names + " — কয়েক দিনের মধ্যেই। প্রস্তুতি নিয়ে রাখুন।" + CONFIRM_LINE,
            dateKey: local.dayAfterDateKey });
        }
      }

      // ৩) আজকের শুভ সময় — সূর্যোদয়/সূর্যাস্ত থেকে হিসাব, তাই একদম নির্ভুল
      if (prefs.shubho) {
        const lat = Number.isFinite(Number(prefs.latitude)) ? Number(prefs.latitude) : 23.8103;
        const lon = Number.isFinite(Number(prefs.longitude)) ? Number(prefs.longitude) : 90.4125;
        const sun = panSunTimes(local.dateKey, lat, lon);
        const weekday = new Date(local.dateKey + "T12:00:00Z").getUTCDay();
        const m = panMuhurats(sun.sunrise, sun.sunset, weekday, tzOffsetMinutes);
        if (m.abhijit) {
          messages.push({ kind: "shubho", title: "⏱️ আজকের শুভ সময়",
            body: "অভিজিৎ মুহূর্ত " + m.abhijit + " · রাহুকাল " + m.rahuKaal + " · যমগণ্ড " + m.yamaganda,
            dateKey: local.dateKey });
        }
      }

      for (const msg of messages) {
        if (lastSent[msg.kind] === local.dateKey) continue; // এই ধরনের রিমাইন্ডার আজ আগেই গেছে
        const ok = await sendFcmToCustomer(doc.id, msg.title, msg.body, {
          type: "panchang-reminder", dateKey: msg.dateKey, kind: msg.kind,
        });
        // পাঠানো হোক বা টোকেন মরা থাকুক — আজ আর একই ধরনের চেষ্টা করার দরকার নেই
        await doc.ref.update({ ["panchangNotify.lastSent." + msg.kind]: local.dateKey }).catch(()=>{});
        if (ok) sent++;
      }
    } catch (e) {
      console.warn(JSON.stringify({ event: "PANCHANG_REMINDER_ONE_FAILED", customerUid: doc.id, error: String((e && e.message) || e) }));
    }
  }
  if (sent > 0) console.log(JSON.stringify({ event: "PANCHANG_REMINDERS_SENT", count: sent }));
});

/* ==================== 🔔 Transport Media বুকিং — পুশ নোটিফিকেশন (অক্টোবর ২০২৬) ====================
   transportBookings/{bid} বদলালে:
     · নতুন অনুরোধ (pending)         → চালকের ফোনে  → চাপলে honey-bee-driver.html#bookings
     · যাত্রী বাতিল করলে             → চালকের ফোনে
     · গ্রহণ / না / যাত্রা শেষ        → যাত্রীর ফোনে → চাপলে honey-bee-transport.html?page=bookings
   টোকেন: চালক → transportDrivers/{uid}.fcmToken, যাত্রী → customers/{uid}.fcmToken
   ⚠️ আগের নোটিফিকেশন ফাংশনগুলো ছোঁয়া হয়নি — এটা সম্পূর্ণ আলাদা। */
const TM_DRIVER_URL = `${APP_DOMAIN}/honey-bee-driver.html#bookings`;
// যাত্রী Bazar-এর ভিতরেই Transport Media ব্যবহার করেন — তাই নোটিফিকেশনে চাপ দিলে Bazar খুলে সরাসরি "আমার বুকিং"
const TM_PASSENGER_URL = `${APP_DOMAIN}/honey-bee-bazar.html?screen=tmbookings`;

async function tmPush(col, uid, title, body, data, link, withActions) {
  try {
    const snap = await db.collection(col).doc(uid).get();
    const token = snap.exists ? snap.data().fcmToken : null;
    if (!token) return false;
    // withActions — শুধু data পাঠানো হয়, যাতে firebase-messaging-sw.js নিজে
    // "✅ গ্রহণ করুন / ❌ বাতিল করুন" বোতামসহ নোটিফিকেশন দেখাতে পারে
    // সবসময় শুধু data পাঠানো হয় — firebase-messaging-sw.js নিজে নোটিফিকেশন দেখায়,
    // তাই ডাবল নোটিফিকেশন হয় না আর চাপ দিলে ঠিক পাতাটাই খোলে
    await hbMessaging().send({
      token,
      data: Object.assign({}, data, { link, title, body }, withActions ? { actions: "1" } : {}),
      webpush: { headers: { Urgency: "high" } },
    });
    return true;
  } catch (e) {
    console.warn(JSON.stringify({ event: "TM_BOOKING_FCM_FAILED", col, uid, error: String(e && e.message || e) }));
    if (e && e.code === "messaging/registration-token-not-registered") {
      await db.collection(col).doc(uid).update({ fcmToken: FieldValue.delete() }).catch(() => {});
    }
    return false;
  }
}

exports.onTransportBookingNotify = onDocumentWritten("transportBookings/{bid}", async (event) => {
  const before = event.data.before.exists ? event.data.before.data() : null;
  const after = event.data.after.exists ? event.data.after.data() : null;
  if (!after) return;
  if (before && before.status === after.status) return; // শুধু অবস্থা বদলালে
  const bid = event.params.bid;
  const route = `${after.from || ""} → ${after.to || ""}`.trim();
  const what = after.seats > 0 ? `${after.seats}টা আসন` : "মালামাল";
  const dData = { type: "tm-booking-driver", bookingId: bid };
  const pData = { type: "tm-booking-passenger", bookingId: bid };

  if (!before && after.status === "pending") {
    await tmPush("transportDrivers", after.driverId, `🎫 নতুন বুকিং — ${after.passengerName || "একজন যাত্রী"}`,
      `👤 ${after.passengerName || "একজন যাত্রী"} · ${route} (${what})`, dData, TM_DRIVER_URL, true);
    return;
  }
  if (after.status === "cancelled") {
    await tmPush("transportDrivers", after.driverId, "✕ যাত্রী বুকিং বাতিল করেছেন",
      `${after.passengerName || "যাত্রী"} — ${route}`, dData, TM_DRIVER_URL);
    return;
  }
  const drv = after.driverName || "চালক";
  const msg = {
    accepted: [`✅ ${drv} আপনার বুকিং গ্রহণ করেছেন`, `${route} (${what}) — চালক শিগগিরই কল করবেন। চাপ দিয়ে দেখুন।`],
    declined: [`❌ ${drv} আপনার বুকিং বাতিল করেছেন`, `${route} — এই গাড়ি এখন নিতে পারছে না। চাপ দিয়ে অন্য গাড়ি দেখুন।`],
    completed: ["🏁 যাত্রা শেষ — চালককে রেটিং দিন", `${route} — আপনার মতামত অন্য যাত্রীদের সাহায্য করবে।`],
  }[after.status];
  if (msg) await tmPush("customers", after.passengerId, msg[0], msg[1], pData, TM_PASSENGER_URL);
});

/* ==================== 🔔 অর্ডার-খবরের পুশ হাব (অক্টোবর ২০২৬) ====================
   দোকান, রেস্টুরেন্ট আর রাইডারের মধ্যে যা যা খবর আদান-প্রদান হয়, অ্যাপ বন্ধ
   থাকলেও সেগুলোর পুশ নোটিফিকেশন যায়। সব পুশ শুধু "data" হিসেবে যায় —
   firebase-messaging-sw.js নিজে দেখায় (title/body/link/tag data-তেই থাকে),
   তাই ডাবল নোটিফিকেশন হয় না আর চাপ দিলে ঠিক অ্যাপটাই খোলে।
   ⚠️ আগের পুশগুলো (গ্রাহক, রেস্টুরেন্টের নতুন অর্ডার, রাইডারের অফার) যেমন
      ছিল তেমনই আছে — এটা শুধু যেগুলো একদমই যেত না সেগুলো যোগ করে।        */
const SHOP_POS_URL = `${APP_DOMAIN}/shop-ledger-app.html?open=orders`;
const RESTAURANT_POS_URL = `${APP_DOMAIN}/restaurant-pos.html`;
const RIDER_APPS = ["shop-ledger-app.html", "delivery-man-app.html"];
function riderAppUrl(r) {
  const app = r && RIDER_APPS.includes(r.fcmApp) ? r.fcmApp : "shop-ledger-app.html";
  return `${APP_DOMAIN}/${app}`;
}
function hubData(o) {
  const d = {};
  Object.keys(o).forEach((k) => { if (o[k] != null) d[k] = String(o[k]); });
  return d;
}
const DEAD_TOKEN = (e) => e && (e.code === "messaging/registration-token-not-registered" || e.code === "messaging/invalid-registration-token");

// 🏪 দোকানের সব ডিভাইস (মালিক + স্টাফ) — shops/{shopId}/pushTokens/{uid}
async function pushToShop(shopId, payload) {
  const snap = await db.collection("shops").doc(shopId).collection("pushTokens").get();
  const docs = snap.docs.filter((d) => d.data() && d.data().token);
  if (!docs.length) return false;
  const tokens = docs.map((d) => d.data().token);
  const res = await hbMessaging().sendEachForMulticast({
    tokens, data: hubData(Object.assign({ link: SHOP_POS_URL }, payload)), webpush: { headers: { Urgency: "high" } },
  });
  await Promise.all(res.responses.map((r, i) => (!r.success && DEAD_TOKEN(r.error)) ? docs[i].ref.delete().catch(() => {}) : null));
  return res.successCount > 0;
}
async function pushToRestaurant(rid, payload) {
  const snap = await db.collection("restaurants").doc(rid).get();
  const token = snap.exists ? snap.data().fcmToken : null;
  if (!token) return false;
  try {
    await hbMessaging().send({ token, data: hubData(Object.assign({ link: RESTAURANT_POS_URL }, payload)), webpush: { headers: { Urgency: "high" } } });
    return true;
  } catch (e) {
    if (DEAD_TOKEN(e)) await snap.ref.update({ fcmToken: FieldValue.delete() }).catch(() => {});
    return false;
  }
}
async function pushToRiderHub(riderId, payload) {
  const snap = await db.collection("riders").doc(riderId).get();
  const token = snap.exists ? snap.data().fcmToken : null;
  if (!token) return false;
  try {
    await hbMessaging().send({ token, data: hubData(Object.assign({ link: riderAppUrl(snap.data()) }, payload)), webpush: { headers: { Urgency: "high" } } });
    return true;
  } catch (e) {
    if (DEAD_TOKEN(e)) await snap.ref.update({ fcmToken: FieldValue.delete() }).catch(() => {});
    return false;
  }
}
// বিক্রেতা রেস্টুরেন্ট না দোকান — সেই অনুযায়ী তার ফোনে পাঠানো
async function pushToSeller(shopId, payload) {
  const r = await db.collection("restaurants").doc(shopId).get();
  if (r.exists) return pushToRestaurant(shopId, payload);
  return pushToShop(shopId, payload);
}

/* 📄 প্রেসক্রিপশনের খবর —
   ১) গ্রাহকের ছবি আপলোড শেষ হলে (photoReady) → ফার্মেসির সব ফোনে
   ২) ফার্মেসি দাম/নিয়ম পাঠালে বা "নিতে পারব না" বললে → গ্রাহকের ফোনে
   নোটিফিকেশনে কখনো ওষুধের নাম থাকে না — লক-স্ক্রিনে কেউ দেখে ফেললেও কিছু বোঝা যাবে না। */
exports.onPrescriptionNotify = onDocumentWritten("prescriptions/{rxId}", async (event) => {
  try {
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after) return;
    const b = event.data.before.exists ? event.data.before.data() : {};
    const rxId = event.params.rxId;
    if (after.photoReady === true && b.photoReady !== true && after.status === "new" && after.shopId) {
      await pushToShop(after.shopId, {
        type: "shop-new-rx", tag: `rx-${rxId}`, link: `${APP_DOMAIN}/pharmacy.html#rx`,
        title: "📄 নতুন প্রেসক্রিপশন এসেছে",
        body: `${after.customerName || "একজন গ্রাহক"} প্রেসক্রিপশন পাঠিয়েছেন — দেখে ওষুধ, দাম আর নিয়ম লিখে দিন।`,
      });
    }
    if (after.status !== b.status && after.customerUid && (after.status === "quoted" || after.status === "rejected")) {
      const quoted = after.status === "quoted";
      await sendOrderPushToCustomer(after.customerUid,
        quoted ? "📄 প্রেসক্রিপশনের উত্তর এসেছে" : "📄 প্রেসক্রিপশন নিয়ে ফার্মেসির খবর",
        quoted ? "ফার্মেসি ওষুধ, দাম আর খাওয়ার নিয়ম পাঠিয়েছে — দেখে নিন।" : "ফার্মেসি এই প্রেসক্রিপশন নিতে পারছে না — কারণ দেখে নিন।",
        { type: "rx", orderId: `rx-${rxId}`, link: `${BAZAR_APP_URL}?screen=pharmacy` });
    }
  } catch (e) {
    console.error("onPrescriptionNotify ব্যর্থ:", e);
  }
});

exports.onGroceryListNotify = onDocumentWritten("groceryLists/{glId}", async (event) => {
  try {
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after) return;
    const b = event.data.before.exists ? event.data.before.data() : {};
    const glId = event.params.glId;
    if (!event.data.before.exists && after.status === "new" && after.shopId) {
      await pushToShop(after.shopId, {
        type: "shop-new-grocery", tag: `gl-${glId}`, link: `${APP_DOMAIN}/shop-ledger-app.html`,
        title: "📝 নতুন মুদি লিস্ট এসেছে",
        body: `${after.customerName || "একজন গ্রাহক"} লিস্ট পাঠিয়েছেন — দাম বসিয়ে পাঠান।`
      });
    }
    if (after.status !== b.status && after.customerUid && (after.status === "quoted" || after.status === "rejected")) {
      const quoted = after.status === "quoted";
      await sendOrderPushToCustomer(after.customerUid,
        quoted ? "📝 লিস্টের দাম এসেছে" : "📝 দোকান লিস্টটা দিতে পারছে না",
        quoted ? `${after.shopName || "দোকান"} মোট ৳${Number(after.total) || 0} পাঠিয়েছে — দেখে নিন।` : "দোকানদারের নোট দেখুন।",
        { type: "grocery", orderId: `gl-${glId}`, link: `${BAZAR_APP_URL}` });
    }
  } catch (e) {
    console.error("onGroceryListNotify ব্যর্থ:", e);
  }
});

exports.onOrderPushHub = onDocumentWritten("orderRequests/{orderId}", async (event) => {
  try {
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after || !after.shopId) return;
    const b = event.data.before.exists ? event.data.before.data() : {};
    const orderId = event.params.orderId;
    const qty = Number(after.qty) || 1;
    const item = `${after.productName || "প্রোডাক্ট"}${qty > 1 ? " ×" + qty : ""}`;
    const who = after.customerName || "গ্রাহক";
    const receipt = `${after.customerUid || "g"}-${after.orderCode || orderId}`;
    const jobs = [];

    // ১) দোকানে নতুন অর্ডার (রেস্টুরেন্টেরটা notifyRestaurantNewOrder আগে থেকেই পাঠায়)
    if (after.status === "pending" && b.status !== "pending") {
      const isRest = (await db.collection("restaurants").doc(after.shopId).get()).exists;
      if (!isRest) {
        jobs.push(pushToShop(after.shopId, { type: "shop-new-order", tag: `shop-new-${receipt}`,
          title: "🔔 নতুন অর্ডার এসেছে!", body: `${item} — ${who}। চাপ দিয়ে গ্রহণ করুন।` }));
      }
    }

    // ২) রাইডার বসানো হলো
    if (after.assignedRiderId && after.assignedRiderId !== b.assignedRiderId && b.dispatchState !== "batched") {
      let auto = false;
      if (b.dispatchState === "offer_sent" && b.currentOfferId) {
        const off = await db.collection("deliveryOffers").doc(b.currentOfferId).get().catch(() => null);
        auto = !!(off && off.exists && off.data().riderId === after.assignedRiderId);
      }
      const riderName = after.assignedRiderName || "রাইডার";
      if (auto) {
        // রাইডার নিজে অফার নিয়েছেন → দোকান/রেস্টুরেন্টকে জানানো
        jobs.push(pushToSeller(after.shopId, { type: "shop-rider-assigned", tag: `shop-rider-${receipt}`,
          title: `🛵 রাইডার ${riderName} অর্ডার নিয়েছেন`, body: `${item} (${who}) — মাল তুলতে আসছেন, প্রস্তুত রাখুন।` }));
      } else {
        // দোকান/রেস্টুরেন্ট হাতে রাইডার বেছে দিয়েছে → রাইডারকে জানানো
        const seller = await sellerDisplayName(after.shopId);
        jobs.push(pushToRiderHub(after.assignedRiderId, { type: "rider-assigned", tag: `rider-new-${receipt}`, orderId,
          title: "🚚 নতুন ডেলিভারি এসাইন হয়েছে", body: `${seller} থেকে ${item} — দোকানে গিয়ে মাল তুলুন।` }));
      }
    }

    // ৩) কোনো রাইডার পাওয়া যায়নি
    if (after.dispatchState === "waiting_for_rider" && b.dispatchState !== "waiting_for_rider") {
      jobs.push(pushToSeller(after.shopId, { type: "shop-no-rider", tag: `shop-norider-${receipt}`,
        title: "⚠️ এখন কোনো রাইডার পাওয়া যায়নি", body: `${item} (${who}) — অর্ডারে গিয়ে নিজে রাইডার বেছে দিন বা নিজে পাঠান।` }));
    }

    // ৪) রাইডার মাল তুলে নিয়েছেন
    if (after.pickedUp === true && b.pickedUp !== true) {
      jobs.push(pushToSeller(after.shopId, { type: "shop-picked-up", tag: `shop-pick-${receipt}`,
        title: "📦 রাইডার মাল তুলে নিয়েছেন", body: `${after.assignedRiderName || "রাইডার"} — ${item} নিয়ে ${who}-এর কাছে রওনা দিয়েছেন।` }));
    }

    // ৫) পৌঁছে গেছে (রাইডার/গ্রাহক জানালে — দোকান নিজে চাপলে নিজেকে আর জানানো হয় না)
    if (after.status === "delivered" && b.status && b.status !== "delivered" && after.assignedRiderId) {
      jobs.push(pushToSeller(after.shopId, { type: "shop-delivered", tag: `shop-done-${receipt}`,
        title: "✅ অর্ডার পৌঁছে গেছে", body: `${item} — ${who} বুঝে পেয়েছেন।` }));
    }

    // ৬) রাইডার বসানোর পরে অর্ডার বাতিল
    if (after.status === "cancelled" && b.status && b.status !== "cancelled" && after.assignedRiderId && after.trialReturned !== true) { // 🛍️ Try & Buy ফেরতে রাইডারকে "আর যেতে হবে না" বলা ভুল
      const seller = await sellerDisplayName(after.shopId);
      jobs.push(pushToRiderHub(after.assignedRiderId, { type: "rider-cancelled", tag: `rider-cancel-${receipt}`, orderId,
        title: "❌ ডেলিভারি বাতিল হয়েছে", body: `${seller}-এর ${item} অর্ডারটি বাতিল — আর যেতে হবে না।` }));
    }

    if (jobs.length) await Promise.all(jobs.map((j) => j.catch((e) => console.warn("ORDER_HUB_PUSH_FAILED", String(e && e.message || e)))));
  } catch (err) {
    console.error("onOrderPushHub ব্যর্থ:", err);
  }
});

// 📞 পুরনো "রাইডার ডাকুন" (deliveryCalls) — রাইডার সাড়া দিলে দোকানকে জানানো
exports.onDeliveryCallAnswered = onDocumentUpdated("shops/{shopId}/deliveryCalls/{callId}", async (event) => {
  try {
    const b = event.data.before.data() || {}, a = event.data.after.data() || {};
    if (!a.assignedRiderId || a.assignedRiderId === b.assignedRiderId) return;
    const r = await db.collection("riders").doc(a.assignedRiderId).get();
    const name = (r.exists && r.data().name) || "একজন রাইডার";
    await pushToShop(event.params.shopId, { type: "shop-call-answered", tag: `shop-call-${event.params.callId}`,
      title: `🛵 ${name} আপনার ডাকে সাড়া দিয়েছেন`, body: "রাইডার দোকানে আসছেন — মাল প্রস্তুত রাখুন।" });
  } catch (err) {
    console.error("onDeliveryCallAnswered ব্যর্থ:", err);
  }
});

/* ==================== 🚕 গন্তব্য-ভিত্তিক ট্রিপ — এক এক করে ৫ জনকে, ৪০ সেকেন্ড করে (অক্টোবর ২০২৬) ====================
   আগে Bazar-এর "গন্তব্য দিয়ে বুক করুন" ট্রিপ একসাথে সব অনলাইন চালক/রাইডারের ফোনে
   বাজত। এখন Bazar ট্রিপ বানানোর সময় dispatch.pending:true লেখে; এখানে কাছের ৫
   জনের লাইন বানানো হয় (Transport Mode চালু রাইডার + এজেন্টের যোগ করা ড্রাইভার)।
   একবারে একজন — শুধু তাঁর অ্যাপে দেখায় আর শুধু তাঁর ফোনে পুশ যায়। ৪০ সেকেন্ডে সাড়া
   না দিলে/Reject করলে/অফার দিলে পরের জন। অ্যাপগুলো নিজেরাই সময় ধরে এগিয়ে নেয়;
   সবার অ্যাপ বন্ধ থাকলে নিচের প্রতি-মিনিটের পাহারাদার এগিয়ে দেয়।
   "আবার খুঁজুন" চাপলে আগের জনদের বাদ দিয়ে নতুন ৫ জন। */
const TRIP_TURN_MS = 40 * 1000;
const TRIP_QUEUE_SIZE = 5;
const TRIP_MAX_KM = 4; // 📏 যাত্রীর পিকআপ থেকে ৪ কিমির বেশি দূরের চালক/রাইডার এই ট্রিপের অফার পাবে না (আগে ২৫ ছিল)

/* 🚕 গাড়ির ধরন মিলিয়ে ড্রাইভার বাছা — যাত্রী CNG বাছলে শুধু CNG চালকের কাছে, ইজিবাইক বাছলে শুধু ইজিবাইক চালকের কাছে।
   যাত্রীর ফর্মে ধরন বাছা বাধ্যতামূলক। বাছাইয়ের ধরন (trip.vehicleType) → চালকের vehicle.type (transportDrivers) এর তালিকা।
   রাইডার (riders) এর vehicleType লেখা-ভিত্তিক, তাই লেখা দেখে ধরন চেনা হয়; চেনা না গেলে রাইডার বাদ। */
const TRIP_VEHICLE_TYPES = { CNG: ["cng"], EasyBike: ["easy_bike"], Car: ["sedan"], Bike: ["bike"], Bus: ["hiace", "microbus"] };
const WAIT_VEHICLE_TYPES = { AUTO: ["cng"], EASY: ["easy_bike"], CAR: ["sedan"], BIKE: ["bike"], BUS: ["hiace", "microbus"] };
function riderTripType(v) {
  const s = String(v || "").toLowerCase();
  if (/easy|ইজি/.test(s)) return "easy_bike";
  if (/bike|motor|বাইক|মোটর/.test(s)) return "bike";
  if (/cng|auto|সিএনজি|অটো/.test(s)) return "cng";
  if (/car|sedan|কার/.test(s)) return "sedan";
  return "";
}
async function tripBuildQueue(trip, exclude) {
  const ex = new Set(exclude || []);
  const p = trip.pickupLocation || {};
  const hasPickup = p.lat != null && p.lng != null;
  const cands = [];
  const allowedTypes = TRIP_VEHICLE_TYPES[trip && trip.vehicleType] || null; // ধরন না থাকলে (পুরনো ট্রিপ) ছাঁকনি নেই
  const busy = (x) => x.currentStatus === "on_trip" || x.currentStatus === "on_waiting";
  try {
    const rs = await db.collection("riders").where("online", "==", true).get(); // 🔀 ডেলিভারি+যাত্রী এক সাথে
    rs.docs.forEach((d) => { const r = d.data(); if (r.status && r.status !== "active") return; if (r.passengerOff !== false) return; /* 🛵 রাইডার নিজে যাত্রী-রিকোয়েস্ট চালু না করলে (ডিফল্ট বন্ধ) ট্রিপ যায় না */ if (busy(r)) return; if (allowedTypes && !allowedTypes.includes(riderTripType(r.vehicleType))) return; cands.push({ id: d.id, kind: "rider", loc: r.liveLocation }); });
  } catch (e) { console.warn("TRIP_QUEUE_RIDERS_FAILED", String(e && e.message || e)); }
  try {
    const ds = await db.collection("transportDrivers").where("driverStatus", "==", "online").get();
    ds.docs.forEach((d) => { const r = d.data(); if (r.createdByAgent !== true && r.canReceivePassengerRequests !== true) return; if (r.status === "blocked") return; if (busy(r)) return; if (allowedTypes && !allowedTypes.includes((r.vehicle || {}).type)) return; cands.push({ id: d.id, kind: "driver", loc: r.liveLocation }); });
  } catch (e) { console.warn("TRIP_QUEUE_DRIVERS_FAILED", String(e && e.message || e)); }
  const seen = new Set();
  let list = cands.filter((c) => !ex.has(c.id) && !seen.has(c.id) && seen.add(c.id));
  // 💰 ট্রান্সপোর্টে সাবস্ক্রিপশন চালু থাকলে — সাবস্ক্রিপশন ছাড়া চালক ও রাইডার বাদ (ডেলিভারি সবসময় ফ্রি, শুধু যাত্রী ট্রিপে সাবস্ক্রিপশন লাগে)
  try {
    const okDrivers = await __billing.driversWithSub(list.filter((c) => c.kind === "driver").map((c) => c.id));
    if (okDrivers) list = list.filter((c) => c.kind !== "driver" || okDrivers.has(c.id));
    const okRiders = await __billing.ridersWithSub(list.filter((c) => c.kind === "rider").map((c) => c.id));
    if (okRiders) list = list.filter((c) => c.kind !== "rider" || okRiders.has(c.id));
  } catch (e) { console.warn("TRIP_QUEUE_SUB_CHECK_FAILED", String(e && e.message || e)); }
  list.forEach((c) => {
    c.km = (hasPickup && c.loc && c.loc.lat != null) ? haversineKm(p.lat, p.lng, c.loc.lat, c.loc.lng) : null;
  });
  if (hasPickup) list = list.filter((c) => c.km == null || c.km <= TRIP_MAX_KM);
  list.sort((a, b) => (a.km == null ? 1e9 : a.km) - (b.km == null ? 1e9 : b.km));
  return list.slice(0, TRIP_QUEUE_SIZE);
}

// 🔗 চালকের টোকেন যে অ্যাপে নেওয়া (fcmApp) সেই অ্যাপেই নোটিফিকেশন খোলে: ড্রাইভার অ্যাপ → "যাত্রী ট্রিপ" পাতা,
//    নইলে (পুরনো/ডেলিভারি-অ্যাপের ড্রাইভার মোড) আগের মতোই shop-ledger-app
function tripDriverLink(fcmApp) {
  return fcmApp === "honey-bee-driver.html" ? `${APP_DOMAIN}/honey-bee-driver.html#trips` : RIDER_MODE_URL;
}
async function tripPushTurn(tripId, trip, uid, kinds) {
  const title = `🚕 নতুন যাত্রী — গন্তব্য: ${trip.destination || "—"}`;
  const body = `${trip.fareType === "fixed" ? "নির্দিষ্ট ভাড়া " + (trip.proposedFare || "") + " · " : ""}শুধু আপনাকে পাঠানো হয়েছে — ৪০ সেকেন্ডের মধ্যে অ্যাপ খুলে সাড়া দিন।`;
  const payload = { type: "trip-turn", tag: `trip-turn-${tripId}`, tripId, title, body };
  const kind = (kinds && kinds[uid]) || "rider";
  if (kind === "rider") return pushToRiderHub(uid, payload);
  const snap = await db.collection("transportDrivers").doc(uid).get();
  const token = snap.exists ? snap.data().fcmToken : null;
  if (!token) return false;
  try {
    await hbMessaging().send({ token, data: hubData(Object.assign({ link: tripDriverLink(snap.data().fcmApp) }, payload)), webpush: { headers: { Urgency: "high" } } });
    return true;
  } catch (e) {
    if (DEAD_TOKEN(e)) await snap.ref.update({ fcmToken: FieldValue.delete() }).catch(() => {});
    return false;
  }
}

/* ==================== 📡 "I Am Waiting On Road" — কাছের চালকদের ফোনে পুশ ====================
   বাজার থেকে যাত্রী "রাস্তায় অপেক্ষা" চাপলে (passenger_waiting_queue/{id}, status WAITING) ২ কিমির মধ্যের অনলাইন চালকদের
   (যাত্রী-রিকোয়েস্ট চালু + সাবস্ক্রিপশন ঠিক + ট্রিপে ব্যস্ত নন) ফোনে খবর যায় — অ্যাপ বন্ধ থাকলেও স্ট্যাটাস বারে দেখা যায়,
   চাপলে ড্রাইভার অ্যাপের "যাত্রী ট্রিপ" পাতা খোলে। সবচেয়ে কাছের সর্বোচ্চ ১০ জন। ⚠️ যাত্রীর পরিচয়/সঠিক লোকেশন পুশে যায় না। */
const WAITING_PUSH_KM = 2;
const WAITING_PUSH_MAX = 10;
const WAITING_FIRST_N = 2, WAITING_FIRST_MS = 20000;
exports.onWaitingPassengerCreated = onDocumentCreated("passenger_waiting_queue/{pid}", async (event) => {
  try {
    const p = event.data && event.data.data();
    if (!p || p.status !== "WAITING" || !p.location) return;
    const lat = p.location.latitude, lng = p.location.longitude;
    if (lat == null || lng == null) return;
    const wantTypes = (p.transport_types || []).flatMap((t) => WAIT_VEHICLE_TYPES[t] || []); // কিছু না বাছলে সবাই
    const ds = await db.collection("transportDrivers").where("driverStatus", "==", "online").get();
    let cands = [];
    ds.docs.forEach((d) => {
      const r = d.data();
      if (r.createdByAgent !== true && r.canReceivePassengerRequests !== true) return;
      if (r.status === "blocked" || r.currentStatus === "on_trip" || r.currentStatus === "on_waiting") return;
      if (!r.fcmToken || !r.liveLocation || r.liveLocation.lat == null) return;
      if (wantTypes.length && !wantTypes.includes((r.vehicle || {}).type)) return;
      const km = haversineKm(lat, lng, r.liveLocation.lat, r.liveLocation.lng);
      if (km <= WAITING_PUSH_KM) cands.push({ id: d.id, ref: d.ref, token: r.fcmToken, km, app: r.fcmApp });
    });
    if (!cands.length) return;
    try {
      const ok = await __billing.driversWithSub(cands.map((c) => c.id));
      if (ok) cands = cands.filter((c) => ok.has(c.id));
    } catch (e) { console.warn("WAITING_PUSH_SUB_CHECK_FAILED", String(e && e.message || e)); }
    cands.sort((a, b) => a.km - b.km);
    cands = cands.slice(0, WAITING_PUSH_MAX);
    // 🚗 প্রথম ২০ সেকেন্ড শুধু কাছের ২ জন "আমি যাচ্ছি" চাপতে পারবেন; তারপর বাকিদের কাছে যায়, যে আগে চাপে সে পায়
    const first = cands.slice(0, WAITING_FIRST_N), rest = cands.slice(WAITING_FIRST_N);
    if (rest.length) {
      await event.data.ref.update({ exclusive_for: first.map((c) => c.id), exclusive_until: Timestamp.fromMillis(Date.now() + WAITING_FIRST_MS) }).catch(() => {});
    }
    const pushTo = async (list) => Promise.all(list.map(async (c) => {
      const dist = c.km < 1 ? Math.max(50, Math.round(c.km * 1000 / 50) * 50) + " মিটার" : c.km.toFixed(1) + " কিমি";
      try {
        await hbMessaging().send({
          token: c.token,
          data: hubData({ type: "waiting-passenger", tag: `waiting-${event.params.pid}`, title: "📡 কাছে যাত্রী অপেক্ষা করছেন", body: `প্রায় ${dist} দূরে একজন যাত্রী রাস্তায় অপেক্ষা করছেন — অ্যাপ খুলে \"আমি যাচ্ছি\" চাপুন।`, link: tripDriverLink(c.app) }),
          webpush: { headers: { Urgency: "high" } },
        });
      } catch (e) { if (DEAD_TOKEN(e)) await c.ref.update({ fcmToken: FieldValue.delete() }).catch(() => {}); }
    }));
    await pushTo(first);
    if (rest.length) {
      await new Promise((r) => setTimeout(r, WAITING_FIRST_MS + 1000));
      const cur = await event.data.ref.get();
      const d = cur.exists ? cur.data() : null;
      const claimed = d && d.claimed_by && d.claimed_at && d.claimed_at.toMillis() > Date.now() - 5 * 60 * 1000;
      if (d && d.status === "WAITING" && !claimed) await pushTo(rest);
    }
  } catch (e) { console.warn("WAITING_PUSH_FAILED", String(e && e.message || e)); }
});

async function tripAdvance(ref, force) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref); if (!snap.exists) return null;
    const t = snap.data(), d = t.dispatch;
    if (!d || !d.active || d.pending || !Array.isArray(d.queue)) return null;
    const live = (t.status === "searching" || t.status === "waiting_selection") &&
      !(t.sessionExpiresAt && t.sessionExpiresAt.toMillis && t.sessionExpiresAt.toMillis() < Date.now());
    if (!live) { tx.update(ref, { "dispatch.active": false }); return null; }
    if (!force && Date.now() < (Number(d.untilMs) || 0) + 3000) return null;
    const ni = (Number(d.idx) || 0) + 1;
    const upd = { "dispatch.idx": ni, "dispatch.untilMs": Date.now() + TRIP_TURN_MS };
    if (ni >= d.queue.length || (t.waitingList || []).length >= 3) { upd["dispatch.active"] = false; upd["dispatch.exhausted"] = true; }
    tx.update(ref, upd);
    return ni;
  });
}

exports.onTripDispatch = onDocumentWritten("trips/{tripId}", async (event) => {
  try {
    const after = event.data.after.exists ? event.data.after.data() : null;
    if (!after || !after.dispatch) return;
    const before = event.data.before.exists ? event.data.before.data() : {};
    const tripId = event.params.tripId;
    const ref = db.collection("trips").doc(tripId);
    const d = after.dispatch;

    // ১) লাইন বানানো (নতুন ট্রিপ বা "আবার খুঁজুন")
    if (d.pending === true) {
      if (after.status !== "searching" && after.status !== "waiting_selection") return;
      const tried = Array.isArray(d.tried) ? d.tried : [];
      const exclude = tried.concat(after.rejectedDrivers || [], (after.waitingList || []).map((o) => o.driverId));
      const q = await tripBuildQueue(after, exclude);
      const kinds = {}; q.forEach((c) => { kinds[c.id] = c.kind; });
      await ref.update({
        dispatch: {
          pending: false, queue: q.map((c) => c.id), kinds, idx: 0,
          untilMs: Date.now() + TRIP_TURN_MS, active: q.length > 0, exhausted: q.length === 0,
          tried: tried.concat(q.map((c) => c.id)), round: (Number(d.round) || 1),
        },
      });
      console.log(JSON.stringify({ event: "TRIP_QUEUE_BUILT", tripId, size: q.length }));
      return; // এই লেখাটাই আবার এই ফাংশন চালাবে — তখন প্রথম জনকে পুশ যাবে
    }

    // ২) যাঁর পালা এলো, শুধু তাঁকে পুশ
    const bd = before.dispatch || {};
    if (!d.active || !Array.isArray(d.queue)) return;
    const cur = d.queue[d.idx];
    const prev = (!bd.pending && Array.isArray(bd.queue)) ? bd.queue[bd.idx] : null;
    if (!cur || (cur === prev && bd.active)) return;
    await tripPushTurn(tripId, after, cur, d.kinds);
  } catch (err) {
    console.error("onTripDispatch ব্যর্থ:", err);
  }
});

// ⏱️ পাহারাদার — কারো অ্যাপ খোলা না থাকলেও ৪০ সেকেন্ড পেরোলে পরের জনের কাছে যায়
exports.advanceTripDispatch = onSchedule("every 1 minutes", async () => {
  const snap = await db.collection("trips").where("dispatch.active", "==", true).limit(100).get();
  if (snap.empty) return;
  await Promise.all(snap.docs.map((doc) => tripAdvance(doc.ref, false).catch((e) => console.warn("TRIP_ADVANCE_FAILED", doc.id, String(e && e.message || e)))));
});

/* ==================== 🧵 সেলাই ঘর — অর্ডার, রাইডার আর পুশ (অক্টোবর ২০২৬) ====================
   ধাপগুলো (tailorOrders/{id}.status):
     placed → (দর্জি) accepted → (রাইডার নিলেন) collecting → (দর্জিকে দিলেন) stitching
            → (দর্জি) ready → (রাইডার নিলেন) returning → (গ্রাহককে দিলেন) delivered
     placed → declined (দর্জি) / cancelled (গ্রাহক)
   রাইডার দুইবার লাগে: কাপড় আনা (গ্রাহক → দর্জি) আর পোশাক ফেরত (দর্জি → গ্রাহক)।
   দুইবারই বাজারের অর্ডারের মতো — একজন একজন করে সর্বোচ্চ ৫ জন, প্রত্যেকে ৪০ সেকেন্ড।
   ডেলিভারি চার্জ সার্ভারেই হিসাব হয় (গ্রাহক নিজে লিখে কম দিতে পারেন না)।
   Google Maps-এর খরচ নেই — সোজা দূরত্ব (haversine) দিয়ে হিসাব। */
const TAILOR_APP_URL = `${APP_DOMAIN}/tailor-app.html`;
const TAILOR_BAZAR_URL = `${APP_DOMAIN}/honey-bee-bazar.html?screen=tailor`;
// 💰 প্রতি যাত্রা (একদিক): ৩০ + কিমি প্রতি ১২ টাকা, কমপক্ষে ৪০, বেশি হলে ৩০০ — bazar-এর tlrLegCharge()-এর সাথে হুবহু এক
const TAILOR_LEG_BASE = 30, TAILOR_LEG_PER_KM = 12, TAILOR_LEG_MIN = 40, TAILOR_LEG_MAX = 300;
const TAILOR_RIDER_MAX_KM = 25;
function tailorLegCharge(km) {
  if (km == null || !isFinite(km)) return TAILOR_LEG_MIN;
  return Math.min(TAILOR_LEG_MAX, Math.max(TAILOR_LEG_MIN, Math.round(TAILOR_LEG_BASE + TAILOR_LEG_PER_KM * km)));
}

// 🧵 দর্জির ফোনে — টোকেন tailors/{id}/private/push-এ (দোকানের নথি সবাই পড়তে পারে, তাই টোকেন আলাদা ঘরে)
async function pushToTailor(tailorId, payload) {
  try {
    const ref = db.collection("tailors").doc(tailorId).collection("private").doc("push");
    const snap = await ref.get();
    const token = snap.exists ? snap.data().token : null;
    if (!token) return false;
    try {
      await hbMessaging().send({ token, data: hubData(Object.assign({ link: TAILOR_APP_URL }, payload)), webpush: { headers: { Urgency: "high" } } });
      return true;
    } catch (e) {
      if (DEAD_TOKEN(e)) await ref.delete().catch(() => {});
      return false;
    }
  } catch (e) {
    console.warn(JSON.stringify({ event: "TAILOR_PUSH_FAILED", tailorId, error: String(e && e.message || e) }));
    return false;
  }
}

async function dispatchTailorLeg(orderId, o, excludeRiderIds) {
  const ref = db.collection("tailorOrders").doc(orderId);
  const leg = o.status === "ready" ? "return" : "pickup";
  const exclude = excludeRiderIds || [];
  const setDispatch = (d) => ref.set({ dispatch: d }, { merge: true });
  if (exclude.length >= MAX_RIDERS_PER_ORDER) {
    await setDispatch({ leg, state: "waiting_for_rider", offered: exclude, offerId: null });
    return null;
  }
  const custLoc = o.customerLoc && o.customerLoc.lat != null ? o.customerLoc : null;
  const tlLoc = o.tailorLoc && o.tailorLoc.lat != null ? o.tailorLoc : null;
  const from = leg === "pickup" ? custLoc : tlLoc;
  const to = leg === "pickup" ? tlLoc : custLoc;

  const snap = await riderEligibilityQuery().get();
  const cands = snap.docs
    .filter((d) => !exclude.includes(d.id))
    .map((d) => {
      const r = { id: d.id, ...d.data() };
      r.km = (from && r.liveLocation && r.liveLocation.lat != null)
        ? haversineKm(from.lat, from.lng, r.liveLocation.lat, r.liveLocation.lng) : null;
      return r;
    })
    // কাপড় যেখান থেকে তুলতে হবে তার ২৫ কিমির মধ্যে; লোকেশন না থাকলে শুধু তখনই নেওয়া হয় যখন জায়গাটাই অজানা
    .filter((r) => from ? (r.km != null && r.km <= TAILOR_RIDER_MAX_KM) : true)
    .sort((a, b) => (a.km == null ? Infinity : a.km) - (b.km == null ? Infinity : b.km));

  if (!cands.length) {
    console.log(JSON.stringify({ event: "TAILOR_NO_RIDER", orderId, leg }));
    await setDispatch({ leg, state: "waiting_for_rider", offered: exclude, offerId: null });
    return null;
  }
  const r = cands[0];
  const legCharge = typeof o.legCharge === "number" ? o.legCharge : TAILOR_LEG_MIN;
  const offerRef = await db.collection("deliveryOffers").add({
    tailorOrderId: orderId, leg, riderId: r.id, status: "pending",
    jobKind: "tailor",
    jobLabel: leg === "pickup" ? "🧵 সেলাই — গ্রাহকের কাপড় দর্জির কাছে" : "🧵 সেলাই — তৈরি পোশাক গ্রাহকের কাছে",
    pickupName: leg === "pickup" ? `👤 ${o.customerName || "গ্রাহক"} (কাপড় আনুন)` : `🧵 ${o.tailorName || "সেলাই ঘর"}`,
    pickupIsRestaurant: false,
    pickupAddress: leg === "pickup" ? (o.customerAddress || null) : (o.tailorAddress || null),
    orderCode: o.orderCode || null,
    deliveryCharge: legCharge,
    pickupLat: from ? from.lat : null, pickupLng: from ? from.lng : null,
    dropLat: to ? to.lat : null, dropLng: to ? to.lng : null,
    dropAddress: leg === "pickup" ? `🧵 ${o.tailorName || "সেলাই ঘর"}${o.tailorAddress ? " — " + o.tailorAddress : ""}` : `👤 ${o.customerName || "গ্রাহক"}${o.customerAddress ? " — " + o.customerAddress : ""}${o.source === "walkin" && o.customerPhone ? " · 📞 " + o.customerPhone : ""}`,
    distanceKm: r.km != null ? Math.round(r.km * 10) / 10 : null,
    createdAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + OFFER_TIMEOUT_SECONDS * 1000),
  });
  await setDispatch({ leg, state: "offer_sent", offered: exclude.concat([r.id]), offerId: offerRef.id });
  console.log(JSON.stringify({ event: "TAILOR_OFFER_CREATED", orderId, leg, riderId: r.id, offerId: offerRef.id }));
  await sendFcmToRider(r.id, "🧵 সেলাইয়ের কাপড় নিতে ইচ্ছুক?",
    `${leg === "pickup" ? "গ্রাহক → দর্জি" : "দর্জি → গ্রাহক"}${o.orderCode ? " · " + o.orderCode : ""} · চার্জ ৳${legCharge} — ৪০ সেকেন্ডের মধ্যে সাড়া দিন`,
    { offerId: offerRef.id, tailorOrderId: orderId });
  return offerRef.id;
}

// রাইডার "না" বললেন / ৪০ সেকেন্ড পেরোল → পরের জন (onOfferResolved থেকে ডাকা হয়)
async function tailorOfferResolved(offerId, offer) {
  const snap = await db.collection("tailorOrders").doc(offer.tailorOrderId).get();
  if (!snap.exists) return;
  const o = snap.data(), d = o.dispatch || {};
  if (d.offerId !== offerId || d.state !== "offer_sent") return; // পুরনো অফার — এর মধ্যে অন্য কিছু ঘটে গেছে
  if (o.status !== "accepted" && o.status !== "ready") return;
  await dispatchTailorLeg(offer.tailorOrderId, o, d.offered || []);
}

// রাইডার "হ্যাঁ" বললেন → এই অর্ডারটা তাঁর (একসাথে দুইজন নিলেও একজনই পাবেন)
async function tailorOfferAccepted(offerId, offer, offerRef) {
  const ref = db.collection("tailorOrders").doc(offer.tailorOrderId);
  const rd = await db.collection("riders").doc(offer.riderId).get();
  const rider = rd.exists ? rd.data() : {};
  const ok = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists) return false;
    const o = s.data(), d = o.dispatch || {};
    if (d.offerId !== offerId || d.state === "assigned") return false;
    const leg = d.leg === "return" ? "return" : "pickup";
    if (leg === "pickup" && o.status !== "accepted") return false;
    if (leg === "return" && o.status !== "ready") return false;
    if (leg === "return" && (o.deliveryMode === "self" || o.deliveryMode === "pick")) return false; // গ্রাহক নিজে নেবেন বলে বদলে দিয়েছেন
    tx.set(ref, {
      status: leg === "pickup" ? "collecting" : "returning",
      riderId: offer.riderId, riderName: rider.name || "রাইডার", riderPhone: rider.phone || null,
      pickedUp: false,
      [leg + "RiderId"]: offer.riderId,
      [leg + "AssignedAt"]: FieldValue.serverTimestamp(),
      dispatch: Object.assign({}, d, { state: "assigned" }),
    }, { merge: true });
    return true;
  });
  if (!ok) {
    console.log(JSON.stringify({ event: "TAILOR_ASSIGN_BLOCKED", orderId: offer.tailorOrderId, riderId: offer.riderId }));
    await offerRef.update({ status: "cancelled" }).catch(() => {});
  }
}

exports.onTailorOrderWritten = onDocumentWritten("tailorOrders/{id}", async (event) => {
  const id = event.params.id;
  const before = event.data.before.exists ? event.data.before.data() : null;
  const after = event.data.after.exists ? event.data.after.data() : null;
  if (!after) return;
  const ref = event.data.after.ref;
  const code = after.orderCode ? after.orderCode + " · " : "";
  const toCust = (t, b) => sendOrderPushToCustomer(after.customerUid, t, b, { type: "tailor-order", orderId: id, link: TAILOR_BAZAR_URL })
    .catch(() => false);
  const toTailor = (t, b) => pushToTailor(after.tailorId, { type: "tailor-order", title: t, body: b, tag: "tailor-" + id });
  try {
    // 🏪 দোকানে আসা গ্রাহকের অর্ডার — দর্জি নিজে বানান (status: ready), শুধু ফেরত যাত্রা লাগে।
    //    রাইডার নেবেন: বাকি মজুরি (dueAmount) + ডেলিভারি চার্জ। চার্জ দর্জি ঠিক করেন, সার্ভার ৪০-৩০০-এর মধ্যে রাখে।
    if (!before && after.source === "walkin") {
      const ts = await db.collection("tailors").doc(after.tailorId).get();
      const t = ts.exists ? ts.data() : {};
      const tLoc = t.storeLocation && t.storeLocation.lat != null ? { lat: t.storeLocation.lat, lng: t.storeLocation.lng } : null;
      const asked = Math.round(Number(after.walkinCharge || 0));
      const legCharge = Math.min(TAILOR_LEG_MAX, Math.max(TAILOR_LEG_MIN, asked || TAILOR_LEG_MIN));
      const due = Math.max(0, Math.round(Number(after.dueAmount || 0)));
      const orderCode = "S" + String(Math.floor(1000 + Math.random() * 9000));
      const fields = {
        orderCode, tailorLoc: tLoc, tailorName: t.name || "সেলাই ঘর",
        tailorPhone: t.phone || null, tailorAddress: [t.address, t.area].filter(Boolean).join(", ") || null,
        distanceKm: null, legCharge, deliveryCharge: legCharge, stitchTotal: due, total: due + legCharge,
      };
      await ref.set(fields, { merge: true });
      if (!tLoc) {
        await ref.set({ dispatch: { leg: "return", state: "waiting_for_rider", offered: [], offerId: null } }, { merge: true });
        return;
      }
      await dispatchTailorLeg(id, Object.assign({}, after, fields), []);
      return;
    }

    // 🆕 নতুন অর্ডার — দর্জির লোকেশন/ঠিকানা আর চার্জ সার্ভার নিজে বসায়
    if (!before) {
      const ts = await db.collection("tailors").doc(after.tailorId).get();
      const t = ts.exists ? ts.data() : {};
      const tLoc = t.storeLocation && t.storeLocation.lat != null ? { lat: t.storeLocation.lat, lng: t.storeLocation.lng } : null;
      const cLoc = after.customerLoc && after.customerLoc.lat != null ? after.customerLoc : null;
      const km = (tLoc && cLoc) ? haversineKm(tLoc.lat, tLoc.lng, cLoc.lat, cLoc.lng) : null;
      const dm = after.deliveryMode;
      const custBrings = dm === "self" || dm === "drop"; // গ্রাহক নিজে কাপড় দোকানে দেবেন — আনার রাইডার নেই
      const custTakes = dm === "self" || dm === "pick";  // গ্রাহক নিজে দোকান থেকে নেবেন — ফেরতের রাইডার নেই
      const nLegs = (custBrings ? 0 : 1) + (custTakes ? 0 : 1);
      const selfMode = dm === "self"; // 🚶 গ্রাহক নিজে দোকানে দেবেন-নেবেন — রাইডার নেই, চার্জ নেই
      const legCharge = nLegs ? tailorLegCharge(km) : 0;
      const stitch = Math.round(Number(after.price || 0) * Number(after.qty || 1));
      const orderCode = "S" + String(Math.floor(1000 + Math.random() * 9000));
      await ref.set({
        orderCode, tailorLoc: tLoc, tailorName: t.name || after.tailorName || "সেলাই ঘর",
        tailorPhone: t.phone || null, tailorAddress: [t.address, t.area].filter(Boolean).join(", ") || null,
        distanceKm: km != null ? Math.round(km * 10) / 10 : null,
        // 🛵 আনা-নেওয়া দুটোই রাইডার হলে এখন শুধু কাপড় আনার চার্জ ধরা হয়; ফেরতের চার্জ পোশাক তৈরি হলে যোগ হয়
        // (তখন কোন রাইডার যাবে তা ঠিক হয়, দূরত্ব/সময় বদলাতে পারে)
        legCharge, deliveryCharge: legCharge * (dm === "rider" ? 1 : nLegs), stitchTotal: stitch,
        total: stitch + legCharge * (dm === "rider" ? 1 : nLegs), returnLegDeferred: dm === "rider",
      }, { merge: true });
      await toTailor("🧵 নতুন সেলাই অর্ডার!", `${orderCode} · ${after.customerName || "গ্রাহক"} — ${after.designTitle || "ডিজাইন"} × ${after.qty || 1}. চাপ দিয়ে গ্রহণ করুন।`);
      return;
    }

    const st = after.status;

    // 🔀 তৈরি হওয়ার পর গ্রাহক ফেরত নেওয়ার ধরন বদলালেন — "রাইডার দিয়ে পাঠান" ↔ "আমি নিজে নেব"
    const rc = after.returnChange, brc = before.returnChange;
    const msT = (x) => (x && x.toMillis ? x.toMillis() : 0);
    if (rc && rc.at && msT(rc.at) !== msT(brc && brc.at) && st === "ready" && before.status === "ready") {
      const dm = after.deliveryMode;
      const wasTake = dm === "self" || dm === "pick";
      const stitch = Number(after.stitchTotal != null ? after.stitchTotal : Math.round(Number(after.price || 0) * Number(after.qty || 1)));
      const clear = { returnChange: FieldValue.delete() };
      if (rc.to === "rider" && wasTake) {
        const cLoc = rc.loc && typeof rc.loc.lat === "number" && typeof rc.loc.lng === "number" ? { lat: rc.loc.lat, lng: rc.loc.lng } : (after.customerLoc && after.customerLoc.lat != null ? after.customerLoc : null);
        if (!cLoc) { await ref.set(clear, { merge: true }); return; }
        const tLoc = after.tailorLoc && after.tailorLoc.lat != null ? after.tailorLoc : null;
        const km = tLoc ? haversineKm(tLoc.lat, tLoc.lng, cLoc.lat, cLoc.lng) : null;
        const legCharge = typeof after.legCharge === "number" && after.legCharge > 0 ? after.legCharge : tailorLegCharge(km);
        const newMode = dm === "self" ? "drop" : "rider";
        const nLegs = newMode === "rider" ? 2 : 1;
        const addr = typeof rc.addr === "string" && rc.addr.trim() ? rc.addr.trim().slice(0, 150) : (after.customerAddress || "");
        const fields = {
          deliveryMode: newMode, customerLoc: cLoc, customerAddress: addr,
          distanceKm: km != null ? Math.round(km * 10) / 10 : (after.distanceKm || null),
          legCharge, deliveryCharge: legCharge * nLegs, total: stitch + legCharge * nLegs,
        };
        await ref.set(Object.assign({}, fields, clear), { merge: true });
        await toTailor("🛵 গ্রাহক রাইডারে পাঠাতে বলেছেন", `${code}গ্রাহক ব্যস্ত — তৈরি পোশাক রাইডার নিয়ে যাবেন। প্যাকেট তৈরি রাখুন`);
        await dispatchTailorLeg(id, Object.assign({}, after, fields), []);
      } else if (rc.to === "self" && !wasTake) {
        const newMode = dm === "drop" ? "self" : "pick";
        const legCharge = typeof after.legCharge === "number" ? after.legCharge : 0;
        const nLegs = newMode === "pick" ? 1 : 0;
        // চলতি রাইডার-অফার থাকলে বাতিল
        const oid = after.dispatch && after.dispatch.offerId;
        if (oid) await db.collection("deliveryOffers").doc(oid).set({ status: "cancelled" }, { merge: true }).catch(() => {});
        await ref.set(Object.assign({
          deliveryMode: newMode, dispatch: { leg: "return", state: "none", offered: [], offerId: null },
          deliveryCharge: legCharge * nLegs, total: stitch + legCharge * nLegs,
        }, clear), { merge: true });
        await toTailor("🚶 গ্রাহক নিজে নিতে আসবেন", `${code}রাইডার লাগবে না — গ্রাহক নিজে পোশাক নিয়ে যাবেন`);
      } else {
        await ref.set(clear, { merge: true });
      }
      return;
    }
    if (after.handoverAsk && !before.handoverAsk && st === before.status) {
      await toCust("🤝 পোশাক পেয়েছেন তো?", `${code}${after.tailorName || "দর্জি"} জানিয়েছেন পোশাক আপনার হাতে দিয়েছেন — অ্যাপে "হ্যাঁ, পেয়েছি" চাপুন`);
      return;
    }
    if (after.comingAt && msT(after.comingAt) !== msT(before.comingAt) && st === before.status) {
      const bringing = st === "accepted";
      const planTxt = { today: "আজই", tomorrow: "আজ আসবেন না — কাল", later: "কয়েকদিন পরে" }[after.comingPlan] || "";
      const what = bringing ? "কাপড় নিয়ে" : "পোশাক নিতে";
      await toTailor(after.comingPlan === "today" ? "🚶 গ্রাহক আজই আসছেন" : "📅 গ্রাহকের আসার খবর",
        `${code}${after.customerName || "গ্রাহক"} — ${planTxt} ${what} আসবেন${after.comingPlan === "today" && !bringing ? " — প্যাকেট তৈরি রাখুন" : ""}`);
      return;
    }
    if (!rc && brc) return; // returnChange মুছে ফেলার লেখা — আর কিছু করার নেই

    if (st !== before.status) {
      const total = after.total != null ? ` · মোট ৳${after.total}` : "";
      const dm2 = after.deliveryMode;
      const custBrings = dm2 === "self" || dm2 === "drop";
      const custTakes = dm2 === "self" || dm2 === "pick";
      if (st === "accepted" && custBrings) {
        await toCust("✅ দর্জি অর্ডার নিয়েছেন", `${code}${after.tailorName || "সেলাই ঘর"} — কাপড় নিয়ে দোকানে যান${after.tailorAddress ? " (" + after.tailorAddress + ")" : ""}।`);
      } else if (st === "accepted") {
        await toCust("✅ দর্জি অর্ডার নিয়েছেন", `${code}${after.tailorName || "সেলাই ঘর"} — রাইডার শিগগিরই আপনার কাপড় নিতে আসবেন।`);
        await dispatchTailorLeg(id, after, []);
      } else if (st === "declined") {
        await toCust("❌ দর্জি এই অর্ডারটা নিতে পারছেন না", `${code}${after.tailorName || ""}${after.tailorNote ? " — " + after.tailorNote : ""}. অন্য দর্জি দেখুন।`);
      } else if (st === "cancelled") {
        if (after.source === "walkin") return; // দর্জি নিজেই রাইডারে পাঠানো বাতিল করেছেন
        await toTailor("✕ গ্রাহক অর্ডার বাতিল করেছেন", `${code}${after.customerName || "গ্রাহক"} — ${after.designTitle || ""}`);
      } else if (st === "collecting") {
        await toCust("🛵 রাইডার আসছেন কাপড় নিতে", `${code}${after.riderName || "রাইডার"}${after.riderPhone ? " (" + after.riderPhone + ")" : ""} — কাপড় গুছিয়ে রাখুন।`);
        await toTailor("🛵 রাইডার পাওয়া গেছে", `${code}${after.riderName || "রাইডার"} গ্রাহকের কাপড় নিয়ে আসবেন।`);
      } else if (st === "stitching") {
        if (!custBrings) await toTailor("📦 কাপড় পৌঁছেছে — সেলাই শুরু করুন", `${code}${after.customerName || "গ্রাহক"} — ${after.designTitle || ""} × ${after.qty || 1}`);
        await toCust("✂️ কাপড় দর্জির হাতে পৌঁছেছে", `${code}${after.days ? after.days + " দিনের মধ্যে" : "শিগগিরই"} তৈরি হবে — তৈরি হলেই জানাব।`);
        await markTailorLegDone(after);
      } else if (st === "ready" && custTakes) {
        await toCust("🎉 আপনার পোশাক তৈরি!", `${code}দোকান থেকে নিয়ে যান${total}`);
      } else if (st === "ready") {
        let after2 = after;
        let extra = "";
        if (after.returnLegDeferred && typeof after.legCharge === "number") {
          const stitchT = Number(after.stitchTotal != null ? after.stitchTotal : 0);
          const dc = after.legCharge * 2;
          await ref.set({ deliveryCharge: dc, total: stitchT + dc, returnLegDeferred: false }, { merge: true });
          after2 = Object.assign({}, after, { deliveryCharge: dc, total: stitchT + dc, returnLegDeferred: false });
          extra = ` — ফেরতের ডেলিভারি চার্জ ৳${after.legCharge} এখন যোগ হলো (মোট ৳${stitchT + dc})`;
        }
        await toCust("🎉 আপনার পোশাক তৈরি!", `${code}রাইডার শিগগিরই নিয়ে আসবেন${extra || total}`);
        await dispatchTailorLeg(id, after2, []);
      } else if (st === "returning") {
        await toCust("🛵 রাইডার আপনার পোশাক আনতে যাচ্ছেন", `${code}${after.riderName || "রাইডার"}${after.riderPhone ? " (" + after.riderPhone + ")" : ""}${total} — নগদ রাখুন।`);
        await toTailor("🛵 রাইডার পোশাক নিতে আসছেন", `${code}${after.riderName || "রাইডার"} — প্যাকেট তৈরি রাখুন।`);
      } else if (st === "delivered") {
        if (!custTakes) await toTailor("✅ পোশাক গ্রাহকের হাতে পৌঁছেছে", `${code}${after.customerName || "গ্রাহক"}${total}`);
        await toCust("✅ পোশাক পৌঁছে গেছে", `${code}সেলাই ঘর ব্যবহারের জন্য ধন্যবাদ!`);
        if (!custTakes) await markTailorLegDone(after);
      }
      return;
    }

    // 🛵 রাইডার মাল তুলে রওনা দিলেন
    if (!before.pickedUp && after.pickedUp) {
      if (st === "collecting") await toTailor("🛵 কাপড় নিয়ে রওনা দিয়েছেন", `${code}${after.riderName || "রাইডার"} গ্রাহকের কাপড় নিয়ে আসছেন।`);
      if (st === "returning") await toCust("🛵 পোশাক নিয়ে রওনা দিয়েছেন", `${code}${after.riderName || "রাইডার"} আসছেন — মোট ৳${after.total || ""} নগদ রাখুন।`);
      return;
    }

    // 🔁 দর্জি "আবার রাইডার খুঁজুন" চাপলেন
    const ms = (x) => (x && x.toMillis ? x.toMillis() : 0);
    const d = after.dispatch || {}, bd = before.dispatch || {};
    if (ms(after.retryAt) > ms(before.retryAt) && (st === "accepted" || st === "ready") && d.state === "waiting_for_rider") {
      await dispatchTailorLeg(id, after, []);
      return;
    }

    // ⚠️ কাউকে পাওয়া গেল না — দর্জিকে জানানো (একবারই)
    if (d.state === "waiting_for_rider" && bd.state !== "waiting_for_rider") {
      await toTailor("⚠️ এখন কোনো রাইডার পাওয়া যায়নি", `${code}অ্যাপ খুলে "🔁 আবার রাইডার খুঁজুন" চাপুন।`);
    }
  } catch (e) {
    console.error(JSON.stringify({ event: "TAILOR_ORDER_HANDLER_FAILED", id, error: String(e && e.message || e) }));
  }
});

// 💰 যাত্রা শেষ — রাইডারের আজকের আয়ে যোগ হয় (অ্যাপের হিসাব deliveryOffers-এর delivered দেখে)
async function markTailorLegDone(o) {
  const offerId = o.dispatch && o.dispatch.offerId;
  if (!offerId) return;
  await db.collection("deliveryOffers").doc(offerId)
    .set({ status: "delivered", riderIncome: typeof o.legCharge === "number" ? o.legCharge : TAILOR_LEG_MIN, deliveredAt: FieldValue.serverTimestamp() }, { merge: true })
    .catch(() => {});
}

/* 🤝🐝 Honey Bee Org — সংগঠন (আলাদা ফাইল: org.js) */
Object.assign(exports, require("./org")({ db, FieldValue, Timestamp, onCall, HttpsError, onSchedule, onDocumentWritten, getStorage, messaging: hbMessaging }));

/* 💰 আয়ের পথ — ক্রেডিট, সেটিংস, দিনের সারাংশ (আলাদা ফাইল: billing.js) — সব শুরুতে বন্ধ */
const __billing = require("./billing")({ db, FieldValue, Timestamp, onCall, HttpsError, onDocumentCreated, onDocumentWritten });
Object.assign(exports, __billing.exports);

/* 💳 ওয়ালেট/পয়েন্ট — যোগ ও ভাড়া কাটা শুধু সার্ভারে (আলাদা ফাইল: wallet.js) */
Object.assign(exports, require("./wallet")({ db, FieldValue, onCall, HttpsError }));

/* 🌦️ আবহাওয়ার আগাম সতর্কতা — ফোনে নোটিফিকেশন (আলাদা ফাইল: weather.js) */
Object.assign(exports, require("./weather")({ db, FieldValue, onSchedule, getMessaging }));

/* 🕌 নামাজ / সেহরি / ইফতারের নোটিফিকেশন (আলাদা ফাইল: prayer.js) */
Object.assign(exports, require("./prayer")({ db, FieldValue, Timestamp, onSchedule, getMessaging }));

// 🐝 মৌ — দোকান/দর্জি/রেস্টুরেন্টের মালিক অনলাইনে না থাকলে Messenger-এ তাঁর হয়ে উত্তর (functions/mou-shop.js)
exports.mouShopAutoReply = require("./mou-shop")({ db, FieldValue, Timestamp, onDocumentCreated, geminiApiKey }).mouShopAutoReply;
// 🐝 HoneyBeeNote অর্ডারের পুশ + ৩০ দিন পরে মোছা (নতুন ফাইল hb-note.js)
Object.assign(exports, require("./hb-note")({ db, onDocumentWritten, onSchedule, getMessaging }));

/* 🐝 দোকানদারের মৌ (POS-এর "মৌ — দোকানের সহকারী") — ফোন সাধারণ প্রশ্নের উত্তর নিজেই দেয়;
   অন্য রকম প্রশ্ন হলে দোকানের হিসাবের ছোট সারাংশ (facts) পাঠায়। মৌ শুধু সেই
   সারাংশ থেকে উত্তর দেয়, কিছু বানায় না। শুধু Google-লগইন করা মানুষ, আর দৈনিক সীমার ভেতরে। */
exports.mouOwner = onCall({ secrets: [geminiApiKey] }, async (request) => {
  const a = request.auth;
  if (!a || (a.token && a.token.firebase && a.token.firebase.sign_in_provider === "anonymous")) {
    throw new HttpsError("unauthenticated", "লগইন প্রয়োজন");
  }
  const text = request.data && typeof request.data.text === "string" ? request.data.text.trim().slice(0, 300) : "";
  const facts = request.data && typeof request.data.facts === "string" ? request.data.facts.slice(0, 9000) : "";
  if (!text || !facts) throw new HttpsError("invalid-argument", "প্রশ্ন আর হিসাব দুটোই লাগবে");
  // 💸 AI বন্ধ (ডিফল্ট) — ফোনের হিসাব থেকেই যা বলা যায় তা ফোন নিজেই বলে; এখানে শুধু "বন্ধ" জানানো
  if (!(await mouLimits()).aiEnabled) return { off: true };
  let quota = { ok: true };
  try { quota = await mouTakeQuota("owner_" + a.uid, true); } catch (e) { /* সীমা পড়া না গেলেও উত্তর দেওয়া হয় */ }
  if (!quota.ok) return { reply: "আজকের প্রশ্নের সীমা শেষ 🐝 কাল আবার জিজ্ঞেস করবেন।" };
  const apiKey = geminiApiKey.value();
  if (!apiKey) return { reply: "এই মুহূর্তে উত্তর দিতে পারছি না 🐝" };
  const sys = `তুমি "মৌ" — একজন দোকানদারের সহকারী। নিচে তাঁর দোকানের হিসাবের সারাংশ (JSON) আছে।
নিয়ম:
- শুধু এই সারাংশ থেকে উত্তর দেবে। এতে নেই এমন সংখ্যা, নাম বা তথ্য কখনো বানাবে না — না থাকলে বলবে "এই হিসাবটা আমার কাছে নেই"।
- sales.today/yesterday/week(গত ৭ দিন)/month/lastMonth: sales=বিক্রি, profit=লাভ, paid=হাতে এসেছে, bills=বিল, qty=পণ্য সংখ্যা।
- dueTop=সবচেয়ে বেশি বাকি যাঁদের, lowStock=কম স্টক (qty ০ মানে শেষ), expenseToday/expenseMonth=খরচ।
- বাংলায়, ছোট (সর্বোচ্চ ৬ লাইন), টাকা লিখবে "৳" দিয়ে। পরামর্শ চাইলে সারাংশ দেখে সহজ, বাস্তব পরামর্শ দিতে পারো।
- শুধু JSON: {"reply":"..."}

===== দোকানের হিসাব =====
${facts}`;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: "user", parts: [{ text }] }], generationConfig: { temperature: 0.3, responseMimeType: "application/json" } }),
    });
    if (!res.ok) throw new Error(`Gemini ${res.status}`);
    const data = await res.json();
    const raw = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] && data.candidates[0].content.parts[0].text;
    const reply = String((JSON.parse(raw || "{}").reply) || "").trim();
    if (!reply) throw new Error("empty");
    return { reply: reply.slice(0, 900) };
  } catch (e) {
    console.warn(JSON.stringify({ event: "MOU_OWNER_FAILED", error: String(e && e.message || e) }));
    return { reply: "এই মুহূর্তে উত্তর দিতে পারছি না 🐝 একটু পরে আবার চেষ্টা করুন।" };
  }
});


/* ==================== 🪑 টেবিল-অর্ডার (QR) — সার্ভারের পাহারা ====================
   ১) onTableOrderCreated: নতুন অর্ডারের দাম মেনুর সাথে মিলিয়ে verifiedTotal বসায়; না মিললে REJECTED।
      (POS-ও নিজে মেলায় — এটা দ্বিতীয় তালা, POS বন্ধ থাকলেও কাস্টমারের ফোনে ভুল দাম ধরা পড়ে।)
      POS যদি ইতিমধ্যে অর্ডারটা "দাবি" করে ফেলে (printClaimedBy), এই ফাংশন আর REJECT করে না —
      নইলে ছাপার মাঝখানে অবস্থা উল্টে যেত।
   ২) tableOrderWatchdog (প্রতি মিনিটে, ঘড়ির তালিকায়):
      · ৯০ সেকেন্ডের বেশি PLACED থেকে গেলে মালিকের ফোনে একবার পুশ ("অর্ডার ছাপা হচ্ছে না")
      · ২৪ ঘণ্টার পুরনো PLACED → CANCELLED (পরিষ্কার)
   ⚠️ collection-group কুয়েরির জন্য firestore.indexes.json-এর fieldOverrides লাগে (একই deploy-এ যায়)। */
exports.onTableOrderCreated = onDocumentCreated(
  "restaurants/{rid}/tableOrders/{oid}",
  async (event) => {
    try {
      const snap = event.data;
      if (!snap) return;
      const d = snap.data(), ref = snap.ref, rid = event.params.rid;
      if (d.status !== "PLACED") return;
      const reject = async (why) => {
        await db.runTransaction(async (tx) => {
          const s = await tx.get(ref), x = s.data();
          if (!x || x.status !== "PLACED" || x.printClaimedBy) return;
          tx.update(ref, { status: "REJECTED", rejectReason: String(why).slice(0, 120) });
        });
      };
      // একই টেবিলে একসাথে অনেক PLACED অর্ডার — অপব্যবহার ঠেকানো
      const open = await db.collection("restaurants").doc(rid).collection("tableOrders")
        .where("customerUid", "==", d.customerUid).where("status", "==", "PLACED").limit(8).get();
      if (open.size > 5) { await reject("TOO_MANY_OPEN"); return; }

      const fs = await db.collection("restaurants").doc(rid).collection("foods").get();
      const foods = {}; fs.forEach((f) => { foods[f.id] = f.data(); });
      let total = 0;
      for (const it of (Array.isArray(d.items) ? d.items : [])) {
        const f = foods[String(it.id)];
        const qty = Number(it.qty);
        if (!f || f.published !== true || f.available === false || !Number.isInteger(qty) || qty < 1 || qty > 20) { await reject("ITEM_INVALID"); return; }
        const sel = it.selection || {}; let extra = 0;
        if (sel.variant) { const v = (f.variants || []).find((x) => x.name === sel.variant); if (!v) { await reject("VARIANT_INVALID"); return; } extra += Number(v.price) || 0; }
        for (const an of (Array.isArray(sel.addons) ? sel.addons : [])) { const a = (f.addons || []).find((x) => x.name === an); if (!a) { await reject("ADDON_INVALID"); return; } extra += Number(a.price) || 0; }
        const unit = Math.round(((Number(f.price) || 0) + extra) * 100) / 100;
        if (Math.abs(unit - Number(it.unitPrice)) > 0.011) { await reject("PRICE_MISMATCH"); return; }
        total += unit * qty;
      }
      total = Math.round(total * 100) / 100;
      if (Math.abs(total - Number(d.total)) > 0.011) { await reject("TOTAL_MISMATCH"); return; }
      await snap.ref.update({ verifiedTotal: total });
    } catch (err) {
      console.error("onTableOrderCreated ব্যর্থ:", err);
    }
  }
);

exports.tableOrderWatchdog = onSchedule("every 1 minutes", async () => {
  const now = Date.now();
  const qs = await db.collectionGroup("tableOrders").where("status", "==", "PLACED").limit(200).get();
  for (const doc of qs.docs) {
    const d = doc.data();
    const created = d.createdAt && d.createdAt.toMillis ? d.createdAt.toMillis() : now;
    const age = now - created;
    const rid = doc.ref.parent.parent.id;
    if (age > 24 * 3600 * 1000) {
      await doc.ref.update({ status: "CANCELLED", cancelledAt: FieldValue.serverTimestamp() }).catch(() => {});
      continue;
    }
    if (age > 90 * 1000 && !d.pushedAt) {
      await doc.ref.update({ pushedAt: FieldValue.serverTimestamp() }).catch(() => {});
      try {
        const r = await db.collection("restaurants").doc(rid).get();
        const token = r.exists ? r.data().fcmToken : null;
        if (!token) continue;
        await hbMessaging().send({
          token,
          notification: { title: "⚠️ টেবিল-অর্ডার ছাপা হচ্ছে না", body: `টেবিল ${d.tableName || ""} — POS খুলে দেখুন` },
          data: { type: "table-order-stuck", orderId: doc.id },
          webpush: { headers: { Urgency: "high" }, fcmOptions: { link: `${APP_DOMAIN}/restaurant-pos.html` } },
        });
      } catch (e) {
        if (e && (e.code === "messaging/registration-token-not-registered" || e.code === "messaging/invalid-registration-token")) {
          await db.collection("restaurants").doc(rid).update({ fcmToken: FieldValue.delete() }).catch(() => {});
        } else console.warn("tableOrderWatchdog push:", e && e.message);
      }
    }
  }
});

/* ==================== ⏱️ ২টা আসল ঘড়ি (উপরের onSchedule-এর ব্যাখ্যা দেখুন) ==================== */
for (const k of Object.keys(exports)) {
  if (exports[k] && exports[k].__hbJob) { exports[k].name = k; delete exports[k]; }
}
async function hbRunJobs(jobs, label) {
  const t0 = Date.now();
  const res = await Promise.allSettled(jobs.map(async (j) => {
    try { await j.fn(); } catch (e) { console.error(JSON.stringify({ event: "HB_JOB_FAILED", job: j.name, error: String(e && e.message || e) })); }
  }));
  if (Date.now() - t0 > 20000) console.log(JSON.stringify({ event: "HB_TICK_SLOW", label, ms: Date.now() - t0, jobs: jobs.map((j) => j.name) }));
  return res;
}
// প্রতি মিনিটে: ১/২/৫/১৫ মিনিটের কাজ নিজের পালায়; ঘণ্টার কাজ প্রতি ঘণ্টার ৭ মিনিটে
exports.hbTickMinute = onScheduleReal({
  schedule: "every 1 minutes", timeZone: "UTC", timeoutSeconds: 540, memory: "256MiB",
  secrets: [aviationstackApiKey, googleMapsApiKey],
}, async (event) => {
  const t = new Date(event && event.scheduleTime ? event.scheduleTime : Date.now());
  const min = t.getUTCHours() * 60 + t.getUTCMinutes();
  const due = __HB_JOBS.filter((j) => j.every < 1440 && (j.every <= 1 || (j.every >= 60 ? min % j.every === 7 : min % j.every === 0)));
  if (due.length) await hbRunJobs(due, "minute");
});
// দিনে একবার (বাংলাদেশ সময় রাত ৩:১০): পুরনো ছবি/ইতিহাস মোছা
exports.hbTickDaily = onScheduleReal({
  schedule: "every day 03:10", timeZone: "Asia/Dhaka", timeoutSeconds: 540, memory: "512MiB",
}, async () => {
  const due = __HB_JOBS.filter((j) => j.every >= 1440);
  if (due.length) await hbRunJobs(due, "daily");
});
