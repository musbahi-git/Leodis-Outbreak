import assert from "node:assert/strict";
import test from "node:test";
import { distanceMetres, fromLocalMetres, isValidLatitude, roundCoord, toLocalMetres } from "../src/geo.js";

const CENTRE = { lat: 53.81083, lon: -1.56111 };

test("distanceMetres is zero for identical points", () => {
  assert.equal(distanceMetres(CENTRE, CENTRE), 0);
});

test("distanceMetres matches a known short offset", () => {
  // 0.001 degrees of latitude is about 111.2 m.
  const north = { lat: CENTRE.lat + 0.001, lon: CENTRE.lon };
  const distance = distanceMetres(CENTRE, north);
  assert.ok(Math.abs(distance - 111.2) < 0.5, `expected ~111.2 m, got ${distance}`);
});

test("distanceMetres handles a longer separation", () => {
  // Leeds to Manchester is roughly 60 km.
  const manchester = { lat: 53.4808, lon: -2.2426 };
  const distance = distanceMetres(CENTRE, manchester);
  assert.ok(distance > 55000 && distance < 65000, `expected ~60 km, got ${distance}`);
});

test("toLocalMetres puts the origin at zero and north on +y", () => {
  const origin = toLocalMetres(CENTRE, CENTRE);
  assert.ok(Math.abs(origin.x) < 1e-6);
  assert.ok(Math.abs(origin.y) < 1e-6);

  const north = toLocalMetres(CENTRE, { lat: CENTRE.lat + 0.001, lon: CENTRE.lon });
  assert.ok(north.y > 111 && north.y < 112, `expected ~111 m north, got ${north.y}`);
  assert.ok(Math.abs(north.x) < 0.01);
});

test("toLocalMetres puts east on +x", () => {
  const east = toLocalMetres(CENTRE, { lat: CENTRE.lat, lon: CENTRE.lon + 0.001 });
  assert.ok(east.x > 65 && east.x < 67, `expected ~66 m east, got ${east.x}`);
  assert.ok(Math.abs(east.y) < 0.01);
});

test("fromLocalMetres round-trips toLocalMetres", () => {
  const point = { lat: CENTRE.lat + 0.0012, lon: CENTRE.lon - 0.0009 };
  const local = toLocalMetres(CENTRE, point);
  const back = fromLocalMetres(CENTRE, local);
  assert.ok(distanceMetres(point, back) < 0.01);
});

test("latitude validation rejects nonsense", () => {
  assert.equal(isValidLatitude(53.8), true);
  assert.equal(isValidLatitude(-90), true);
  assert.equal(isValidLatitude(90.1), false);
  assert.equal(isValidLatitude(Number.NaN), false);
  assert.equal(isValidLatitude("53.8"), false);
});

test("roundCoord keeps six decimal places", () => {
  assert.equal(roundCoord(53.8108312345), 53.810831);
  assert.equal(roundCoord(-1.561119876), -1.56112);
});
