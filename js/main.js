/* =========================================================
   EVER Routing System - Main page logic
   Runs once the page has finished loading: opens the local
   database and draws the decorative map on the hero section.
   ========================================================= */

document.addEventListener("DOMContentLoaded", function () {
  initDatabase();
  initHeroMap();
});

/**
 * Opens the shared IndexedDB database so it exists from the
 * very first visit, before we have any spreadsheet page yet.
 */
function initDatabase() {
  openDatabase()
    .then(function (db) {
      console.log("EverRoutingDB is ready (version " + db.version + ").");
    })
    .catch(function (error) {
      console.error("Could not open EverRoutingDB:", error);
    });
}

/**
 * Draws a clean, light map on the home page hero section.
 * This is purely decorative for now (fixed sample stops) and
 * gives the application its "map identity" look and feel.
 */
function initHeroMap() {
  var map = L.map("hero-map", {
    zoomControl: false,
    scrollWheelZoom: false,
    dragging: true
  }).setView([-14.235, -51.925], 4);

  L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=cb1_440o_1_ea8bb55dea996152fbf70e89", {
    attribution: "&copy; OpenStreetMap contributors &copy; CARTO",
    maxZoom: 19
  }).addTo(map);

  var routeStops = [
    { name: "São Paulo", coords: [-23.5505, -46.6333] },
    { name: "Belo Horizonte", coords: [-19.9167, -43.9345] },
    { name: "Rio de Janeiro", coords: [-22.9068, -43.1729] },
    { name: "Curitiba", coords: [-25.4284, -49.2733] }
  ];

  var routeLine = routeStops.map(function (stop) {
    return stop.coords;
  });

  L.polyline(routeLine, {
    color: "#1b1fd6",
    weight: 3,
    opacity: 0.8,
    dashArray: "6, 8"
  }).addTo(map);

  routeStops.forEach(function (stop) {
    L.circleMarker(stop.coords, {
      radius: 7,
      color: "#f3541c",
      weight: 3,
      fillColor: "#ffffff",
      fillOpacity: 1
    })
      .addTo(map)
      .bindTooltip(stop.name, { direction: "top" });
  });

  // The map's container height comes from a flex layout instead of a
  // fixed pixel value, so Leaflet needs a nudge to measure it correctly
  // once the page has settled.
  window.setTimeout(function () {
    map.invalidateSize();
  }, 100);
  window.addEventListener("resize", function () {
    map.invalidateSize();
  });
}
