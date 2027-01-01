// The real Leeds map: OpenStreetMap vector tiles, 3D building extrusions and Copernicus terrain.
//
// MapLibre GL JS is vendored under /play/vendor so the page does not depend on a CDN at play time.
// Tiles come from OpenFreeMap (https://openfreemap.org/) and elevation from the AWS Open Data
// terrain tiles (Copernicus DEM). Both are free and need no API key.

import { LEEDS_PLACES, LEEDS_VIEW } from "./leeds.js";
import { LEEDS_ROUTE_LINE } from "./leeds-route.js";

const STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
const TERRAIN_TILES = [
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
];
const TERRAIN_ATTRIBUTION = "Elevation: Copernicus DEM via Open-Meteo";
const LABEL_FONT = ["Noto Sans Regular"];

const EMPTY_COLLECTION = { type: "FeatureCollection", features: [] };

/** Great-circle destination, used to draw the play-area circle in real coordinates. */
export function destinationPoint(lat, lon, bearingRadians, distanceMetres) {
  const earthRadius = 6371008.8;
  const angular = distanceMetres / earthRadius;
  const lat1 = (lat * Math.PI) / 180;
  const lon1 = (lon * Math.PI) / 180;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angular) +
      Math.cos(lat1) * Math.sin(angular) * Math.cos(bearingRadians)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearingRadians) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2)
    );
  return [(lon2 * 180) / Math.PI, (lat2 * 180) / Math.PI];
}

/** A closed polygon approximating the elimination circle. */
export function circlePolygon(lat, lon, radiusMetres, steps = 96) {
  const ring = [];
  for (let i = 0; i < steps; i += 1) {
    ring.push(destinationPoint(lat, lon, (i / steps) * Math.PI * 2, radiusMetres));
  }
  ring.push(ring[0]);
  return ring;
}

/** "N", "NE", ... for the compass readout. */
export function compassPoint(bearing) {
  const points = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const normalised = ((Number(bearing) || 0) % 360 + 360) % 360;
  return points[Math.round(normalised / 45) % 8];
}

function landmarkCollection() {
  return {
    type: "FeatureCollection",
    features: LEEDS_PLACES.map((place) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [place.lon, place.lat] },
      properties: {
        name: place.name,
        short: place.short,
        kind: place.kind,
        elevation: place.elevationMetres,
      },
    })),
  };
}

function areaCollection(area) {
  if (!area || !Number.isFinite(area.centerLat) || !Number.isFinite(area.centerLon)) {
    return EMPTY_COLLECTION;
  }
  const radius = Number.isFinite(area.radiusMetres) ? area.radiusMetres : 280;
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [circlePolygon(area.centerLat, area.centerLon, radius)],
        },
        properties: { radiusMetres: radius },
      },
    ],
  };
}

function routeCollection() {
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "LineString", coordinates: LEEDS_ROUTE_LINE },
        properties: {},
      },
    ],
  };
}

/**
 * Creates the map once the game screen is visible. Returns null when MapLibre is unavailable.
 * `update(snapshot, you)` is safe to call before the style has loaded; the latest state is kept.
 */
export function createLeedsMap(container, { onStatus = () => {}, onBearing = () => {} } = {}) {
  const maplibregl = typeof window !== "undefined" ? window.maplibregl : null;
  if (!maplibregl) {
    onStatus("unavailable");
    return null;
  }

  let ready = false;
  let mode = "overview";
  let latest = { players: [], area: null };
  let followAt = 0;
  let followPosition = null;
  const markers = new Map();

  const map = new maplibregl.Map({
    container,
    style: STYLE_URL,
    center: [LEEDS_VIEW.center.lon, LEEDS_VIEW.center.lat],
    zoom: 13,
    pitch: 48,
    bearing: -18,
    minZoom: 11.5,
    maxZoom: 18.5,
    maxBounds: [
      [-1.66, 53.72],
      [-1.42, 53.87],
    ],
    attributionControl: false,
    antialias: true,
  });

  map.dragRotate.enable();
  map.touchZoomRotate.enableRotation();
  map.on("rotate", () => onBearing(map.getBearing()));
  onBearing(map.getBearing());

  function firstSymbolId() {
    const layer = map.getStyle().layers.find((candidate) => candidate.type === "symbol");
    return layer ? layer.id : undefined;
  }

  function addTerrain() {
    map.addSource("leeds-terrain", {
      type: "raster-dem",
      tiles: TERRAIN_TILES,
      encoding: "terrarium",
      tileSize: 256,
      maxzoom: 15,
      attribution: TERRAIN_ATTRIBUTION,
    });
    map.setTerrain({ source: "leeds-terrain", exaggeration: 1.25 });

    const before = firstSymbolId();
    map.addLayer(
      {
        id: "leeds-hillshade",
        type: "hillshade",
        source: "leeds-terrain",
        paint: {
          "hillshade-exaggeration": 0.35,
          "hillshade-shadow-color": "#000000",
          "hillshade-highlight-color": "#50617a",
          "hillshade-accent-color": "#141b26",
        },
      },
      before
    );
  }

  function addBuildings() {
    const before = firstSymbolId();
    map.addLayer(
      {
        id: "leeds-buildings-3d",
        type: "fill-extrusion",
        source: "openmaptiles",
        "source-layer": "building",
        minzoom: 14,
        filter: ["!", ["has", "hide_3d"]],
        paint: {
          "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
          "fill-extrusion-height": ["coalesce", ["get", "render_height"], 8],
          "fill-extrusion-color": [
            "interpolate",
            ["linear"],
            ["coalesce", ["get", "render_height"], 8],
            0,
            "#38465a",
            40,
            "#4c5e76",
            120,
            "#657b94",
          ],
          "fill-extrusion-opacity": 0.98,
          "fill-extrusion-vertical-gradient": true,
        },
      },
      before
    );
  }

  function addRoute() {
    map.addSource("leeds-route", { type: "geojson", data: routeCollection() });
    const before = firstSymbolId();
    map.addLayer(
      {
        id: "leeds-route-casing",
        type: "line",
        source: "leeds-route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "#070b12", "line-width": 7, "line-opacity": 0.8 },
      },
      before
    );
    map.addLayer(
      {
        id: "leeds-route-line",
        type: "line",
        source: "leeds-route",
        layout: { "line-join": "round", "line-cap": "round" },
        paint: {
          "line-color": "#ffb347",
          "line-width": 3,
          "line-opacity": 0.9,
          "line-dasharray": [2.2, 1.1],
        },
      },
      before
    );
  }

  function addArea() {
    map.addSource("leeds-area", { type: "geojson", data: EMPTY_COLLECTION });
    const before = firstSymbolId();
    map.addLayer(
      {
        id: "leeds-area-fill",
        type: "fill",
        source: "leeds-area",
        paint: { "fill-color": "#5ad1ff", "fill-opacity": 0.07 },
      },
      before
    );
    map.addLayer(
      {
        id: "leeds-area-line",
        type: "line",
        source: "leeds-area",
        paint: {
          "line-color": "#5ad1ff",
          "line-width": 2,
          "line-opacity": 0.85,
          "line-dasharray": [3, 2],
        },
      },
      before
    );
  }

  function addLandmarks() {
    map.addSource("leeds-landmarks", { type: "geojson", data: landmarkCollection() });
    const before = firstSymbolId();
    map.addLayer(
      {
        id: "leeds-landmark-dots",
        type: "circle",
        source: "leeds-landmarks",
        minzoom: 11.5,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 11.5, 3.5, 16, 6],
          "circle-color": [
            "match",
            ["get", "kind"],
            "park",
            "#59c48b",
            "university",
            "#8fa8ff",
            "station",
            "#ffd166",
            "venue",
            "#ff7b9c",
            "shopping",
            "#c58fff",
            "#5ad1ff",
          ],
          "circle-stroke-color": "#071019",
          "circle-stroke-width": 1.5,
          "circle-opacity": 0.95,
        },
      },
      before
    );
    map.addLayer(
      {
        id: "leeds-landmark-labels",
        type: "symbol",
        source: "leeds-landmarks",
        minzoom: 11.5,
        layout: {
          "text-field": ["get", "short"],
          "text-font": LABEL_FONT,
          "text-size": ["interpolate", ["linear"], ["zoom"], 12, 10, 16, 13],
          "text-offset": [0, 1.1],
          "text-anchor": "top",
          "text-allow-overlap": false,
          "text-ignore-placement": false,
        },
        paint: {
          "text-color": "#dce6f5",
          "text-halo-color": "#050a12",
          "text-halo-width": 2,
          "text-halo-blur": 0.5,
        },
      },
      before
    );

    map.on("click", "leeds-landmark-dots", (event) => {
      const feature = event.features && event.features[0];
      if (!feature) return;
      const { name, elevation } = feature.properties;
      new maplibregl.Popup({ closeButton: false, offset: 8 })
        .setLngLat(event.lngLat)
        .setHTML(
          "<strong>" +
            String(name).replace(/[<>&]/g, "") +
            "</strong><br>" +
            String(elevation) +
            " m above sea level"
        )
        .addTo(map);
    });
    map.on("mouseenter", "leeds-landmark-dots", () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", "leeds-landmark-dots", () => {
      map.getCanvas().style.cursor = "";
    });
  }

  function fitOverview({ animate = true } = {}) {
    mode = "overview";
    map.fitBounds(
      [
        [LEEDS_VIEW.west, LEEDS_VIEW.south],
        [LEEDS_VIEW.east, LEEDS_VIEW.north],
      ],
      { padding: { top: 34, right: 26, bottom: 34, left: 26 }, duration: animate ? 900 : 0 }
    );
    window.setTimeout(() => {
      map.setPitch(50);
      map.setBearing(-18);
    }, animate ? 30 : 0);
  }

  function followSelf(you) {
    if (!you || !you.position || !Number.isFinite(you.position.lat)) return;
    const now = Date.now();
    const moved =
      !followPosition ||
      Math.abs(you.position.lat - followPosition.lat) > 0.00018 ||
      Math.abs(you.position.lon - followPosition.lon) > 0.00018;
    if (!moved && now - followAt < 8000) return;
    followAt = now;
    followPosition = { lat: you.position.lat, lon: you.position.lon };
    mode = "follow";
    map.easeTo({
      center: [you.position.lon, you.position.lat],
      zoom: Math.max(map.getZoom(), 15.8),
      pitch: 56,
      duration: 700,
    });
  }

  function updateArea(area) {
    const source = map.getSource("leeds-area");
    if (!source) return;
    source.setData(areaCollection(area));
  }

  function markerFor(player) {
    let marker = markers.get(player.id);
    if (!marker) {
      const element = document.createElement("div");
      element.className = "map-pin " + (player.you ? "self" : player.role);
      marker = new maplibregl.Marker({ element, anchor: "center" })
        .setLngLat([player.position.lon, player.position.lat])
        .addTo(map);
      markers.set(player.id, marker);
    } else {
      marker.setLngLat([player.position.lon, player.position.lat]);
    }
    const element = marker.getElement();
    element.title = player.name + (player.role === "hunter" ? " (hunter)" : " (runner)");
    return marker;
  }

  function updatePlayers(players) {
    const seen = new Set();
    for (const player of players || []) {
      if (!player.hasPosition || !player.position) continue;
      if (!Number.isFinite(player.position.lat) || !Number.isFinite(player.position.lon)) continue;
      seen.add(player.id);
      markerFor(player);
    }
    for (const [id, marker] of markers) {
      if (seen.has(id)) continue;
      marker.remove();
      markers.delete(id);
    }
  }

  function applyLatest() {
    if (!ready) return;
    updateArea(latest.area);
    updatePlayers(latest.players);
    const you = (latest.players || []).find((player) => player.you);
    if (mode === "follow" && you) followSelf(you);
  }

  map.on("load", () => {
    addTerrain();
    addRoute();
    addArea();
    addBuildings();
    addLandmarks();
    if (typeof map.setSky === "function") {
      try {
        map.setSky({
          "sky-color": "#0a1220",
          "horizon-color": "#1a2636",
          "fog-color": "#0a1220",
          "sky-horizon-blend": 0.7,
          "horizon-fog-blend": 0.6,
          "fog-ground-blend": 0.35,
        });
      } catch {
        // Older MapLibre builds do not support sky; the rest of the map still works.
      }
    }
    ready = true;
    onStatus("ready");
    applyLatest();
    fitOverview({ animate: false });
  });

  map.on("error", (event) => {
    const message = event && event.error ? event.error.message : "";
    if (!ready && /style|source|sprite|glyph|fetch/i.test(message)) onStatus("error");
  });

  return {
    update(snapshot, you) {
      latest = {
        players: snapshot && Array.isArray(snapshot.players) ? snapshot.players : [],
        area: snapshot ? snapshot.area : null,
      };
      if (!ready) return;
      applyLatest();
      if (mode === "follow" && you) followSelf(you);
    },
    overview() {
      fitOverview();
    },
    followSelf() {
      mode = "follow";
      const you = (latest.players || []).find((player) => player.you);
      if (you) followSelf(you);
      else map.easeTo({ zoom: 15, pitch: 55, duration: 600 });
    },
    clear() {
      for (const marker of markers.values()) marker.remove();
      markers.clear();
      latest = { players: [], area: null };
      followPosition = null;
      mode = "overview";
      const area = map.getSource("leeds-area");
      if (area) area.setData(EMPTY_COLLECTION);
    },
    resize() {
      map.resize();
    },
    destroy() {
      for (const marker of markers.values()) marker.remove();
      markers.clear();
      map.remove();
    },
  };
}
