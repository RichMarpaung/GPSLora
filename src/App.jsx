import React, { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "leaflet-draw/dist/leaflet.draw.css";
import "leaflet-draw";
import * as turf from '@turf/turf';
import Swal from 'sweetalert2';
import 'sweetalert2/dist/sweetalert2.min.css';
import "./App.css";

export default function App() {
  const [devices, setDevices] = useState(new Map());
  const [focusId, setFocusId] = useState(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState(
    () => window.matchMedia("(min-width: 1024px)").matches
  );

  // KITA BUTUH KEDUANYA SEKARANG:
  // 1. STATE untuk indikator visual di sidebar (memicu re-render)
  const [outOfBoundsDevices, setOutOfBoundsDevices] = useState(new Set());
  // 2. REF untuk melacak notifikasi SweetAlert (agar muncul sekali & tidak memicu re-render)
  const alertedDevicesRef = useRef(new Set());

  const mapRef = useRef(null);
  const mapElRef = useRef(null);
  const markersRef = useRef(new Map());
  const focusLayerRef = useRef(null);
  const sidebarRef = useRef(null);
  const drawnItemsRef = useRef(null);
  
  const isDesktop = () => window.matchMedia("(min-width: 1024px)").matches;

  useEffect(() => {
    document.body.classList.toggle("drawer-open", open);
  }, [open]);

  useEffect(() => {
    const el = sidebarRef.current;
    const map = mapRef.current;
    if (!el || !map) return;
    const onEnd = () => map.invalidateSize();
    el.addEventListener("transitionend", onEnd);
    return () => el.removeEventListener("transitionend", onEnd);
  }, []);

  // Init map & fitur penyimpanan (tidak berubah)
  useEffect(() => {
    if (!mapElRef.current) return;
    const map = L.map(mapElRef.current, { zoomControl: true }).setView([-3.55, 118.9], 6);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap", }).addTo(map);
    mapRef.current = map;
    const drawnItems = new L.FeatureGroup();
    map.addLayer(drawnItems);
    drawnItemsRef.current = drawnItems;
    const saveDrawings = () => { const data = drawnItems.toGeoJSON(); localStorage.setItem("saved_polygons", JSON.stringify(data)); console.log("Wilayah disimpan!"); };
    const savedData = localStorage.getItem("saved_polygons");
    if (savedData) { const geoJSON = JSON.parse(savedData); L.geoJSON(geoJSON, { onEachFeature: (feature, layer) => { drawnItems.addLayer(layer); }, }); }
    const drawControl = new L.Control.Draw({ edit: { featureGroup: drawnItems }, draw: { polygon: true, polyline: false, rectangle: false, circle: false, marker: false, circlemarker: false, }, });
    map.addControl(drawControl);
    map.on(L.Draw.Event.CREATED, (event) => { drawnItems.addLayer(event.layer); saveDrawings(); });
    map.on(L.Draw.Event.EDITED, saveDrawings);
    map.on(L.Draw.Event.DELETED, saveDrawings);
    return () => { map.remove(); mapRef.current = null; };
  }, []);

  // SSE subscribe (tidak berubah)
  useEffect(() => {
    const es = new EventSource("/events");
    es.addEventListener("snapshot", (e) => { const arr = JSON.parse(e.data); setDevices(new Map(arr.map((d) => [d.id, d]))); });
    es.addEventListener("update", (e) => { const d = JSON.parse(e.data); setDevices((prev) => { const n = new Map(prev); n.set(d.id, d); return n; }); });
    return () => es.close();
  }, []);

  // [MODIFIKASI UTAMA] Logika gabungan untuk SweetAlert & Indikator Sidebar
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    
    const polygons = drawnItemsRef.current?.toGeoJSON();
    const newOutOfBounds = new Set();

    devices.forEach((v, id) => {
      let m = markersRef.current.get(id);
      const focused = id === focusId;
      const icon = L.divIcon({ html: `<div class="marker ${focused ? "" : "dim"}"></div>`, iconSize: [14, 14], iconAnchor: [7, 7], });
      if (!m) { m = L.marker([v.lat, v.lon], { icon }).addTo(map).bindTooltip(id); markersRef.current.set(id, m); } else { m.setLatLng([v.lat, v.lon]); m.setIcon(icon); }

      if (polygons && polygons.features.length > 0) {
        const point = turf.point([v.lon, v.lat]);
        let isInside = false;
        
        for (const feature of polygons.features) {
          if (feature.geometry.type === 'Polygon' && turf.booleanPointInPolygon(point, feature)) {
            isInside = true;
            break;
          }
        }

        if (!isInside) {
          // A. Logika untuk Indikator Sidebar
          newOutOfBounds.add(id);

          // B. Logika untuk SweetAlert (hanya muncul sekali)
          if (!alertedDevicesRef.current.has(id)) {
            Swal.fire({
              title: 'Peringatan!',
              text: `Perangkat "${id}" terdeteksi berada di luar wilayah!`,
              icon: 'warning',
              confirmButtonText: 'Mengerti',
              timer: 5000,
              timerProgressBar: true,
            });
            alertedDevicesRef.current.add(id);
          }
        } else {
          // Jika perangkat kembali masuk, reset status notifikasi alertnya
          if (alertedDevicesRef.current.has(id)) {
            alertedDevicesRef.current.delete(id);
            console.log(`Perangkat "${id}" telah kembali ke dalam wilayah.`);
          }
        }
      }
    });

    setOutOfBoundsDevices(newOutOfBounds); // Update state untuk sidebar

    markersRef.current.forEach((m, id) => { if (!devices.has(id)) { map.removeLayer(m); markersRef.current.delete(id); } });
    if (focusLayerRef.current) { map.removeLayer(focusLayerRef.current); focusLayerRef.current = null; }
    if (focusId && devices.has(focusId)) { const v = devices.get(focusId); const icon = L.divIcon({ html: '<div class="pulse"></div>', iconSize: [18, 18], iconAnchor: [9, 9], }); focusLayerRef.current = L.marker([v.lat, v.lon], { icon, interactive: false, }).addTo(map); }
  }, [devices, focusId]);

  const list = useMemo(() => {
    const arr = Array.from(devices, ([id, v]) => ({ id, ...v }));
    arr.sort((a, b) => a.id.localeCompare(b.id));
    if (!filter) return arr;
    const f = filter.toLowerCase();
    return arr.filter((d) => d.id.toLowerCase().includes(f));
  }, [devices, filter]);

  function centerOnFocus() {
    if (!focusId || !devices.has(focusId)) return;
    const v = devices.get(focusId);
    mapRef.current.setView( [v.lat, v.lon], Math.max(15, mapRef.current.getZoom()) );
    if (!isDesktop()) setOpen(false);
  }

  return (
    <div className="app">
      <div className="backdrop" onClick={() => setOpen(false)} />
      <aside className="sidebar-panel" ref={sidebarRef}>
        <div className="header">
          <div className="title">Devices</div>
          <button className="btn" onClick={centerOnFocus} disabled={!focusId}>
            Center on focus
          </button>
        </div>
        <input className="search" placeholder="Cari ID…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {list.length === 0 ? ( <div className="muted" style={{ marginTop: 16 }}> Belum ada data perangkat </div> ) : ( list.map((d) => ( 
            // JSX ini sekarang menggunakan state 'outOfBoundsDevices'
            <div key={d.id} className={`card ${focusId === d.id ? "active" : ""} ${outOfBoundsDevices.has(d.id) ? "out-of-bounds" : ""}`} onClick={() => setFocusId(d.id)} > 
              <div className="row"> 
                <div> 
                  <div>{d.id}</div> 
                  <div className="muted"> LAT {d.lat.toFixed(6)} | LON {d.lon.toFixed(6)} </div> 
                </div> 
                <div className="muted"> SATS {d.sats ?? 0} • HDOP {d.hdop ?? 0} </div> 
              </div> 
              <div className="muted"> Updated: {new Date(d.ts).toLocaleTimeString("id-ID")} </div> 
            </div> )) )}
      </aside>
      <div className="map">
        <button className="toggle" onClick={() => { document.activeElement?.blur(); setOpen((v) => !v); }} aria-label={open ? "Tutup sidebar" : "Buka sidebar"} aria-pressed={open} >
          {open ? ( <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" > <line x1="18" y1="6" x2="6" y2="18" /> <line x1="6" y1="6" x2="18" y2="18" /> </svg> ) : ( <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" > <line x1="3" y1="6" x2="21" y2="6" /> <line x1="3" y1="12" x2="21" y2="12" /> <line x1="3" y1="18" x2="21" y2="18" /> </svg> )}
        </button>
        <div id="map" ref={mapElRef} />
      </div>
    </div>
  );
}