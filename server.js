/* eslint-disable no-console */
const express = require("express");
const cors = require("cors");
const path = require("path");
const http = require("http");
// [BARIS BARU] Import library yang dibutuhkan
const fs = require("fs");
const turf = require("@turf/turf");
require("dotenv").config(); // Memuat variabel dari file .env

const app = express();

// ====== CONFIG ======
const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || "development";
const IS_PROD = NODE_ENV === "production";

const DIST_DIR = path.join(__dirname, "dist");

// ====== MIDDLEWARES ======
app.disable("x-powered-by");
app.set("etag", false);
app.use(cors({ origin: true, credentials: false }));
app.use(express.json({ limit: "256kb", strict: true }));

if (IS_PROD) {
  app.use(
    express.static(DIST_DIR, {
      index: false,
      maxAge: "1h",
      setHeaders(res) {
        if (res.req.path.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    })
  );
}

// ====== STATE ======
const devices = new Map();
const clients = new Set();

// ====== TAMBAHAN GEOLOCATION & NOTIFIKASI ======
const GEOFENCE_FILE = path.join(__dirname, "geofence.json");

// Setup Twilio Client
const twilioClient = require("twilio")(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN
);

function sendWhatsAppNotification(deviceId) {
  const message = `Peringatan Geofence: Perangkat ${deviceId} telah keluar dari wilayah yang ditentukan pada ${new Date().toLocaleString(
    "id-ID",
    { timeZone: "Asia/Makassar" }
  )}`;
  console.log(`Mencoba mengirim notifikasi WA untuk perangkat: ${deviceId}`);

  twilioClient.messages
    .create({
      from: process.env.TWILIO_WHATSAPP_FROM,
      body: message,
      to: process.env.YOUR_WHATSAPP_NUMBER,
    })
    .then((msg) => console.log("Pesan WhatsApp terkirim:", msg.sid))
    .catch((err) => console.error("Gagal mengirim pesan:", err.message));
}

function checkGeofence(deviceId, gpsData) {
  try {
    if (!fs.existsSync(GEOFENCE_FILE)) return; // Jika file tidak ada, lewati

    const geofenceData = JSON.parse(fs.readFileSync(GEOFENCE_FILE, "utf8"));
    if (!geofenceData.features || geofenceData.features.length === 0) return;

    const point = turf.point([gpsData.lon, gpsData.lat]);
    let isInside = false;

    for (const feature of geofenceData.features) {
      if (feature.geometry.type === "Polygon") {
        if (turf.booleanPointInPolygon(point, feature)) {
          isInside = true;
          break; // Jika sudah di dalam satu poligon, cukup
        }
      }
    }

    if (!isInside) {
      // Jika titik berada di LUAR semua poligon
      sendWhatsAppNotification(deviceId);
    }
  } catch (error) {
    console.error("Error saat pengecekan geofence:", error);
  }
}
// ============================================

// ====== HEALTH ======
app.get("/ping", (req, res) => {
  res.set("Connection", "close");
  res.status(200).type("text/plain").send("pong");
});

// ====== API GEOLOCATION ======
app.post("/api/geofence", (req, res) => {
  const geojsonData = req.body;
  fs.writeFileSync(GEOFENCE_FILE, JSON.stringify(geojsonData, null, 2));
  res.status(200).send({ message: "Geofence saved" });
});

app.get("/api/geofence", (req, res) => {
  if (fs.existsSync(GEOFENCE_FILE)) {
    res.sendFile(GEOFENCE_FILE);
  } else {
    // Kirim GeoJSON kosong jika file belum ada
    res.status(200).json({ type: "FeatureCollection", features: [] });
  }
});
// ===================================

// ====== DEBUG REST ======
app.get("/devices", (req, res) => {
  const arr = Array.from(devices, ([id, v]) => ({ id, ...v }));
  res.set("Connection", "close").json(arr);
});

app.get("/device/:id", (req, res) => {
  const v = devices.get(req.params.id);
  if (!v) return res.status(404).json({ error: "not found" });
  res.set("Connection", "close").json({ id: req.params.id, ...v });
});

// ====== SSE STREAM ======
app.get("/events", (req, res) => {
  // ... (kode SSE Anda tidak berubah) ...
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.flushHeaders?.();
  req.socket?.setKeepAlive?.(true, 60_000);
  const snapshot = Array.from(devices, ([id, v]) => ({ id, ...v }));
  res.write(`event: snapshot\n`);
  res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
  clients.add(res);
  req.on("close", () => {
    clients.delete(res);
    try {
      res.end();
    } catch {}
  });
});

function broadcastUpdate(id, value) {
  // ... (kode broadcastUpdate Anda tidak berubah) ...
  const payload = JSON.stringify({ id, ...value });
  for (const res of clients) {
    try {
      res.write(`event: update\n`);
      res.write(`data: ${payload}\n\n`);
    } catch {}
  }
}

setInterval(() => {
  // ... (kode interval Anda tidak berubah) ...
  for (const res of clients) {
    try {
      res.write(": keep-alive\n\n");
    } catch {}
  }
}, 15_000);

// ====== INGEST DARI PERANGKAT ======
app.options("/ingest", (_, res) => {
  // ... (kode options Anda tidak berubah) ...
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, X-Device-Id");
  res.status(204).end();
});

app.post("/ingest", (req, res) => {
  try {
    let { id, lat, lon, sats, hdop } = req.body || {};
    if (!id || typeof id !== "string") {
      id =
        req.headers["x-device-id"] ||
        req.ip ||
        req.socket?.remoteAddress ||
        "unknown";
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return res.status(400).json({ error: "lat/lon harus numeric" });
    }
    const item = {
      lat,
      lon,
      sats: Number.isFinite(sats) ? sats : null,
      hdop: Number.isFinite(hdop) ? hdop : null,
      ts: Date.now(),
    };
    devices.set(id, item);
    broadcastUpdate(id, item);

    // [MODIFIKASI] Panggil pengecekan geofence di sini!
    checkGeofence(id, item);

    res.set("Connection", "close").status(200).json({ ok: true });
  } catch (e) {
    res.set("Connection", "close").status(500).json({ ok: false });
  }
});

// ====== SPA FALLBACK (PROD) ======
if (IS_PROD) {
  app.get("*", (req, res, next) => {
    if (
      // [MODIFIKASI] Tambahkan path API baru kita agar tidak tertangkap
      req.path.startsWith("/ping") ||
      req.path.startsWith("/devices") ||
      req.path.startsWith("/device/") ||
      req.path.startsWith("/events") ||
      req.path.startsWith("/ingest") ||
      req.path.startsWith("/api/geofence")
    )
      return next();

    res.sendFile(path.join(DIST_DIR, "index.html"));
  });
}

// ====== HTTP SERVER ======
const server = http.createServer(app);
server.keepAliveTimeout = 60_000;
server.headersTimeout = 65_000;

server.listen(PORT, HOST, () => {
  console.log(
    `GPS server running at http://${HOST}:${PORT} (env: ${NODE_ENV})` +
      (IS_PROD ? " | serving React from /dist" : "")
  );
});
