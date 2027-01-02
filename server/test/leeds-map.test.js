import assert from "node:assert/strict";
import test from "node:test";
import { createLeedsMap } from "../public/leeds-map.js";

class FakePopup {
  static instances = [];

  constructor(options) {
    this.options = options;
    this.html = "";
    FakePopup.instances.push(this);
  }

  setLngLat(value) {
    this.lngLat = value;
    return this;
  }

  setHTML(value) {
    this.html = value;
    return this;
  }

  addTo(map) {
    this.map = map;
    return this;
  }
}

class FakeMarker {
  static instances = [];

  constructor(options) {
    this.options = options;
    this.element = options.element;
    FakeMarker.instances.push(this);
  }

  setLngLat(value) {
    this.lngLat = value;
    return this;
  }

  addTo(map) {
    this.map = map;
    return this;
  }

  getElement() {
    return this.element;
  }

  remove() {
    this.removed = true;
  }
}

class FakeMap {
  static instances = [];

  constructor(options) {
    this.options = options;
    this.handlers = [];
    this.sources = new Map();
    this.layers = [];
    this.bearing = -18;
    this.zoom = 13;
    this.fits = [];
    this.eases = [];
    this.pitches = [];
    this.bearings = [];
    this.canvas = { style: {} };
    this.dragRotate = { enable: () => {} };
    this.touchZoomRotate = { enableRotation: () => {} };
    FakeMap.instances.push(this);
  }

  on(event, layerOrHandler, maybeHandler) {
    if (typeof layerOrHandler === "function") {
      this.handlers.push({ event, handler: layerOrHandler });
    } else {
      this.handlers.push({ event, layer: layerOrHandler, handler: maybeHandler });
    }
  }

  emit(event, argument, layer) {
    for (const entry of this.handlers) {
      if (entry.event !== event) continue;
      if (layer !== undefined && entry.layer !== layer) continue;
      if (layer === undefined && entry.layer !== undefined) continue;
      entry.handler(argument);
    }
  }

  getBearing() {
    return this.bearing;
  }

  getZoom() {
    return this.zoom;
  }

  getStyle() {
    return { layers: [{ id: "background", type: "background" }, { id: "labels", type: "symbol" }] };
  }

  getCanvas() {
    return this.canvas;
  }

  addSource(id, source) {
    const entry = { ...source };
    entry.setData = (data) => {
      entry.data = data;
    };
    this.sources.set(id, entry);
  }

  getSource(id) {
    return this.sources.get(id) ?? null;
  }

  addLayer(layer, before) {
    this.layers.push({ layer, before });
  }

  setTerrain(terrain) {
    this.terrain = terrain;
  }

  setSky(sky) {
    this.sky = sky;
  }

  fitBounds(bounds, options) {
    this.fits.push({ bounds, options });
  }

  easeTo(options) {
    this.eases.push(options);
  }

  setPitch(value) {
    this.pitches.push(value);
  }

  setBearing(value) {
    this.bearings.push(value);
  }

  resize() {
    this.resized = true;
  }

  remove() {
    this.removed = true;
  }
}

function installBrowser(t) {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  FakePopup.instances = [];
  FakeMarker.instances = [];
  FakeMap.instances = [];
  globalThis.window = {
    maplibregl: { Map: FakeMap, Marker: FakeMarker, Popup: FakePopup },
    setTimeout: (callback) => {
      callback();
      return 1;
    },
  };
  globalThis.document = {
    createElement: () => ({ className: "", title: "", style: {} }),
  };
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
}

const YOU = {
  id: "player-a",
  name: "Ahmad",
  role: "hunter",
  you: true,
  hasPosition: true,
  position: { lat: 53.8108, lon: -1.5611 },
};

test("the map reports when MapLibre is unavailable", () => {
  const statuses = [];
  const map = createLeedsMap({}, { onStatus: (status) => statuses.push(status) });
  assert.equal(map, null);
  assert.deepEqual(statuses, ["unavailable"]);
});

test("the Leeds map builds its layers, markers and controls", (t) => {
  installBrowser(t);
  const statuses = [];
  const bearings = [];
  const map = createLeedsMap(
    {},
    {
      onStatus: (status) => statuses.push(status),
      onBearing: (bearing) => bearings.push(bearing),
    }
  );
  const fake = FakeMap.instances[0];
  assert.ok(fake);
  assert.deepEqual(bearings, [-18]);
  assert.equal(fake.options.pitch, 48);

  map.update(
    {
      players: [YOU],
      area: { centerLat: 53.8108, centerLon: -1.5611, radiusMetres: 280 },
    },
    YOU
  );
  assert.equal(fake.layers.length, 0, "nothing is drawn before the style loads");

  fake.emit("load");
  assert.deepEqual(statuses, ["ready"]);
  assert.equal(fake.terrain.source, "leeds-terrain");
  assert.ok(fake.sky);
  const sourceIds = [...fake.sources.keys()];
  assert.deepEqual(sourceIds, ["leeds-terrain", "leeds-route", "leeds-area", "leeds-landmarks"]);
  const layerIds = fake.layers.map((entry) => entry.layer.id);
  assert.ok(layerIds.includes("leeds-hillshade"));
  assert.ok(layerIds.includes("leeds-buildings-3d"));
  assert.ok(layerIds.includes("leeds-route-line"));
  assert.ok(layerIds.includes("leeds-area-fill"));
  assert.ok(layerIds.includes("leeds-landmark-labels"));
  assert.equal(fake.layers[0].before, "labels");
  assert.equal(FakeMarker.instances.length, 1);
  assert.equal(FakeMarker.instances[0].element.className, "map-pin self");
  assert.equal(FakeMarker.instances[0].element.title, "Ahmad (hunter)");

  fake.bearing = 42.5;
  fake.emit("rotate");
  assert.equal(bearings.at(-1), 42.5);

  fake.emit("error", { error: { message: "style fetch failed" } });
  assert.deepEqual(statuses, ["ready"]);

  fake.emit("click", { features: [] }, "leeds-landmark-dots");
  fake.emit(
    "click",
    {
      features: [{ properties: { name: "<Park>", elevation: 100 } }],
      lngLat: { lng: -1.5, lat: 53.8 },
    },
    "leeds-landmark-dots"
  );
  assert.equal(FakePopup.instances.length, 1);
  assert.match(FakePopup.instances[0].html, /Park/);
  assert.match(FakePopup.instances[0].html, /100 m above sea level/);

  fake.emit("mouseenter", undefined, "leeds-landmark-dots");
  assert.equal(fake.canvas.style.cursor, "pointer");
  fake.emit("mouseleave", undefined, "leeds-landmark-dots");
  assert.equal(fake.canvas.style.cursor, "");

  const second = {
    id: "player-b",
    name: "Sara",
    role: "runner",
    hasPosition: true,
    position: { lat: 53.811, lon: -1.56 },
  };
  map.update({ players: [YOU, second], area: null }, YOU);
  assert.equal(FakeMarker.instances.length, 2);
  assert.equal(fake.sources.get("leeds-area").data.features.length, 0);
  map.update({ players: [YOU], area: { centerLat: 53.8, centerLon: -1.5 } }, YOU);
  assert.equal(FakeMarker.instances[1].removed, true);
  assert.equal(fake.sources.get("leeds-area").data.features[0].properties.radiusMetres, 280);

  map.update(
    {
      players: [
        { id: "no-position", hasPosition: false },
        { id: "empty-position", hasPosition: true, position: null },
        { id: "bad-lat", hasPosition: true, position: { lat: Number.NaN, lon: -1.5 } },
        YOU,
      ],
      area: null,
    },
    YOU
  );

  map.update({ players: [], area: null }, null);
  map.followSelf();
  assert.equal(fake.eases.at(-1).zoom, 15);
  map.update({ players: [YOU], area: null }, YOU);
  assert.ok(fake.eases.some((options) => options.zoom === 15.8 && options.pitch === 56));
  map.update({ players: [{ id: "player-a", you: true }], area: null }, { you: true });

  fake.sources.delete("leeds-area");
  map.update({ players: [], area: null }, null);
  assert.equal(fake.getSource("leeds-area"), null);

  map.overview();
  assert.ok(fake.fits.length >= 2);
  assert.ok(fake.pitches.includes(50));

  map.update({ players: [YOU], area: null }, YOU);
  map.clear();
  assert.equal(FakeMarker.instances[0].removed, true);
  map.resize();
  assert.equal(fake.resized, true);
  map.destroy();
  assert.equal(fake.removed, true);
});

test("a map without sky support still loads and reports style errors", (t) => {
  installBrowser(t);
  const statuses = [];
  const map = createLeedsMap({}, { onStatus: (status) => statuses.push(status) });
  const fake = FakeMap.instances[0];
  fake.setSky = () => {
    throw new Error("unsupported");
  };

  fake.emit("error", { error: { message: "failed to fetch style" } });
  assert.deepEqual(statuses, ["error"]);
  fake.emit("load");
  assert.deepEqual(statuses, ["error", "ready"]);
  map.destroy();
});
