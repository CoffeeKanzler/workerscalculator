import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  expandConsist, evaluateConsist, recommendTrain, mergeVehiclePools,
  vehicleCargoCapacity, vehicleReference, vehicleSupportsCargo, vehicleDrive,
} from '../js/train.js';
import { vehicleProductionGroup } from '../js/calc.js';
import { resourceTransportSubtype } from '../js/fleet.js';

const sheetVehicles = JSON.parse(readFileSync(new URL('../data/vehicles.json', import.meta.url))).vehicles;
const rail = JSON.parse(readFileSync(new URL('../data/game/rail_vehicles.json', import.meta.url)));
const rawVehicles = JSON.parse(readFileSync(new URL('../data/game/vehicles_raw.json', import.meta.url)));
const merged = mergeVehiclePools(sheetVehicles, rail, rawVehicles);
const byName = new Map(merged.map(v => [v.name, v]));
const D24_40_IDS = new Set([
  'cement_russo_balt_d24_40',
  'covered_russo_balt_d24_40',
  'firetruck_russo_balt_d24_40',
  'garbage_russo_balt_d24_40',
  'gravel_russo_balt_d24_40',
  'oil_russo_balt_d24_40',
  'oil_russo_balt_d24_40_sewage',
  'oil_russo_balt_d24_40_water',
  'open_russo_balt_d24_40',
  'refrigerator_russo_balt_d24_40',
  'service_mixer_russo_balt_d24_40',
  'snowplow_russo_balt_d24_40',
]);

test('matching game vehicle facts override stale sheet dimensions, performance, and production bill', () => {
  const [vehicle] = mergeVehiclePools([{
    name: 'AN-2', attrs: { Typ: 'Flugzeug', 'Länge': 12, Leergewicht: 3, Motorleistung: 900, Stahl: 4 },
  }], [], [{
    id: 'plane_an2', de: 'AN-2', length: 12.29, emptyWeight: 3.4,
    powerKW: 1000, speed: 258, from: 1947, to: 2001,
    type: 'VEHICLETYPE_AIRPLANE', capacity: 12,
    transportType: 'RESOURCE_TRANSPORT_PASSANGER', electric: false,
  }]);
  assert.equal(vehicle.attrs['Länge'], 12.29);
  assert.equal(vehicle.attrs.Leergewicht, 3.4);
  assert.equal(vehicle.attrs.Motorleistung, 1000);
  assert.equal(vehicle.attrs['Max. Geschwindigkeit'], 258);
  assert.equal(vehicle.attrs.Stahl, 4);
  assert.equal(vehicle.sourceGameId, 'plane_an2');
  assert.equal(vehicle.gameCapacity, 12);
  assert.equal(vehicle.gameTransportType, 'RESOURCE_TRANSPORT_PASSANGER');
  assert.equal(vehicle.gameElectric, false);
  assert.deepEqual(vehicle.gameRecipe.slice(0, 3), [
    ['workers', 595], ['steel', 0.17000000178813934], ['aluminium', 2.5500001907348633],
  ]);
  assert.equal(vehicle.provenance.performance, 'game-file');
  assert.equal(vehicle.provenance.productionCost, 'game-file');
  assert.equal(vehicle.provenance.cargoCapacities, 'game-file');
});

test('ambiguous raw names retain the labeled spreadsheet production fallback', () => {
  const [vehicle] = mergeVehiclePools([
    { name: 'Duplicate', attrs: { Typ: 'Bus', Arbeitstage: 100, Stahl: 2 } },
  ], [], [
    { id: 'a', de: 'Duplicate', type: 'VEHICLETYPE_ROAD', emptyWeight: 2, powerKW: 50,
      from: 1960, capacity: 20, transportType: 'RESOURCE_TRANSPORT_PASSANGER', roadRecipeBranch: 'ordinary' },
    { id: 'b', en: 'Duplicate', type: 'VEHICLETYPE_ROAD', emptyWeight: 3, powerKW: 60,
      from: 1960, capacity: 30, transportType: 'RESOURCE_TRANSPORT_PASSANGER', roadRecipeBranch: 'ordinary' },
  ]);
  assert.equal(vehicle.gameRecipe, undefined);
  assert.equal(vehicle.sourceGameId, undefined);
  assert.equal(vehicle.provenance.productionCost, 'spreadsheet');
});

test('unnamed Russo-Balt D24/40 variants enter the public vehicle pool', () => {
  const variants = merged.filter(vehicle => D24_40_IDS.has(vehicle.sourceGameId));
  assert.equal(variants.length, D24_40_IDS.size);
  assert.equal(new Set(variants.map(vehicle => vehicle.name)).size, D24_40_IDS.size);
  for (const vehicle of variants) {
    assert.match(vehicle.name, /Russo-Balt D24\/40/);
    assert.equal(vehicle.gameOnly, true);
    assert.ok(Array.isArray(vehicle.gameRecipe));
    assert.equal(vehicle.provenance.productionCost, 'game-file');
    assert.equal(vehicle.attrs.Von, 1912);
    assert.equal(vehicle.attrs.Bis, 1924);
  }
});

test('every pool entry carries a stable reference that is not its array index', () => {
  for (const vehicle of merged) {
    assert.ok(vehicle.vehicleRef, `${vehicle.name} has no vehicle reference`);
    assert.equal(vehicleReference(vehicle), vehicle.vehicleRef);
  }
  // A game vehicle is identified by the game's own id, so re-extracting the
  // pool cannot repoint a saved plan at a different truck the way an index can.
  const covered = merged.find(vehicle => vehicle.sourceGameId === 'covered_skd706r');
  assert.equal(covered.vehicleRef, 'game:covered_skd706r');
  // A spreadsheet row the game files do not describe falls back to its name.
  const sheetOnly = merged.find(vehicle => !vehicle.sourceGameId);
  assert.match(sheetOnly.vehicleRef, /^name:/);
});

test('a plan row survives the pool being rebuilt around it', () => {
  // The failure this guards: a row that stored DATA.vehicles[561] silently
  // described a different vehicle once re-extraction reordered the pool, and
  // the app overwrote the user's choice without saying so. Resolution is by
  // reference, so an index that no longer agrees is ignored rather than obeyed.
  const resolveRow = (row, pool) => {
    const byRef = pool.find(vehicle => vehicle.vehicleRef === row.vehicleRef);
    if (byRef && byRef.attrs.Typ === row.type) return byRef;
    const byIndex = pool[Number(row.vehicleIndex)];
    return byIndex && byIndex.attrs.Typ === row.type ? byIndex : null;
  };
  const target = merged.find(vehicle => vehicle.sourceGameId === 'gravel_skd_706rt');
  const targetIndex = merged.indexOf(target);
  const row = { type: target.attrs.Typ, vehicleRef: target.vehicleRef, vehicleIndex: targetIndex };

  // The same pool, reordered the way a re-extraction reorders it: the target
  // no longer sits at the index the row stored, and that index now names a
  // different vehicle of the same type.
  const reordered = [...merged];
  const [moved] = reordered.splice(targetIndex, 1);
  reordered.unshift(moved);
  const occupant = reordered[targetIndex];
  assert.notEqual(occupant.vehicleRef, target.vehicleRef);
  assert.equal(occupant.attrs.Typ, target.attrs.Typ,
    'and it is a plausible substitute, which is why the bug went unnoticed');

  assert.equal(resolveRow(row, reordered), target,
    'the row still resolves to the vehicle the user chose');
  // Resolution went through the reference: obeying the index picks a different
  // vehicle, silently.
  assert.notEqual(resolveRow({ ...row, vehicleRef: null }, reordered), target,
    'without a reference the stale index picks a different vehicle');

  // A row whose vehicle is genuinely gone resolves to nothing, so the UI can
  // say so rather than quietly substituting a different vehicle.
  assert.equal(resolveRow({ type: 'LKW', vehicleRef: 'game:removed_vehicle', vehicleIndex: 3 },
    reordered), null);
});

test('unrelated unnamed raw vehicles remain excluded', () => {
  const result = mergeVehiclePools([], [], [{
    id: 'internal_unnamed_vehicle', type: 'VEHICLETYPE_ROAD',
    emptyWeight: 2, powerKW: 20, from: 1900, to: 1910,
    roadRecipeBranch: 'ordinary',
  }]);
  assert.deepEqual(result, []);
});

test('a vehicle the game names only with a literal string reaches the public pool', () => {
  const [vehicle] = mergeVehiclePools([], [], [{
    id: 'covered_skd706r', de: 'Skd 706R Covered', en: 'Skd 706R Covered',
    type: 'VEHICLETYPE_ROAD', emptyWeight: 6, powerKW: 118, speed: 62,
    from: 1945, to: 1955, capacity: 7.5,
    transportType: 'RESOURCE_TRANSPORT_COVERED', roadRecipeBranch: 'ordinary',
  }]);
  assert.equal(vehicle.name, 'Skd 706R Covered');
  assert.equal(vehicle.sourceGameId, 'covered_skd706r');
  assert.equal(vehicle.attrs.Typ, 'LKW');
  assert.ok(Array.isArray(vehicle.gameRecipe));
  assert.equal(vehicle.provenance.productionCost, 'game-file');
});

test('the curated D24/40 display names win over the literal game name', () => {
  // The game ships "RuBalt D24/40 Dry Bulk"; the pool has always listed these
  // twelve in the German spelling that matches the T40/65 rows.
  const [, gravel] = mergeVehiclePools([], [], [
    { id: 'cement_russo_balt_d24_40', de: 'RuBalt D24/40 Dry Bulk', type: 'VEHICLETYPE_ROAD', emptyWeight: 8.2, powerKW: 147, from: 1912, to: 1924, roadRecipeBranch: 'ordinary' },
    { id: 'gravel_russo_balt_d24_40', de: 'RuBalt D24/40 Dumper', type: 'VEHICLETYPE_ROAD', emptyWeight: 8.2, powerKW: 147, from: 1912, to: 1924, roadRecipeBranch: 'ordinary' },
  ]);
  assert.equal(gravel.name, 'Russo-Balt D24/40 (gravel)');
});

test('the Skoda DLC road vehicles the game names are offered in the pool', () => {
  // The DLC packs name their vehicles with a literal $NAME_STR. When the
  // extractor read only $NAME, every one of them was nameless and the pool
  // dropped them, which is how the Skoda line went missing from the site.
  const skoda = rawVehicles.filter(vehicle => /skd/i.test(vehicle.id));
  assert.ok(skoda.length >= 40, `only ${skoda.length} Skoda vehicles in the raw dataset`);
  const unlisted = skoda.filter(vehicle => !merged.some(entry =>
    entry.sourceGameId === vehicle.id || entry.name === (vehicle.de || vehicle.en)));
  assert.deepEqual(unlisted.map(vehicle => vehicle.id), [],
    'Skoda vehicles the pool cannot list');
  for (const id of ['covered_skd706r', 'bust_skd_6Tr_d4', 'bus_skoda706ro_d4', 'bust_skd_9Tr_po1e']) {
    const entry = merged.find(vehicle => vehicle.sourceGameId === id);
    assert.ok(entry, `${id} is missing from the vehicle pool`);
    assert.equal(entry.gameOnly, true);
    assert.ok(Array.isArray(entry.gameRecipe), `${id} has no production recipe`);
    assert.ok(['Bus', 'LKW'].includes(entry.attrs.Typ), `${id} has type ${entry.attrs.Typ}`);
  }
});

test('exact wagon transport class replaces stale capacity and rejects production-material columns', () => {
  const [vehicle] = mergeVehiclePools([{
    name: 'Exact hopper', attrs: {
      Typ: 'Güterwagon', 'Länge': 10, Leergewicht: 10, Kohle: 40,
      Stahl: 9, 'Elektronik-Bauteile': 3,
    },
  }], [], [{
    id: 'hopper', de: 'Exact hopper', type: 'VEHICLETYPE_RAIL_VAGON',
    emptyWeight: 10, from: 1960, capacity: 55,
    transportType: 'RESOURCE_TRANSPORT_GRAVEL', electric: false,
  }]);
  assert.equal(vehicleCargoCapacity(vehicle, 'Kohle'), 55);
  assert.equal(vehicleSupportsCargo(vehicle, 'Eisenerz'), true);
  assert.equal(vehicleCargoCapacity(vehicle, 'Stahl'), 0);
  assert.equal(vehicleCargoCapacity(vehicle, 'Elektronik-Bauteile'), 0);
  const result = evaluateConsist(
    [{ name: 'Exact hopper', count: 2, cargo: 'Kohle' }], [vehicle], new Set(['Kohle']));
  assert.equal(result.capacities.get('Kohle'), 110);
  assert.equal(result.loadedWeight, 130);
});

test('unmatched wagons retain spreadsheet capacity fallback', () => {
  const wagon = { name: 'Fallback', attrs: { Typ: 'Güterwagon', Kohle: 40 } };
  assert.equal(vehicleCargoCapacity(wagon, 'Kohle'), 40);
  assert.equal(vehicleSupportsCargo(wagon, 'Kohle'), true);
});

test('unmatched wagons do not mistake construction materials for cargo', () => {
  const open = { name: 'Fallback open', attrs: {
    Typ: 'Güterwagon', Frachtart: 'Offene Ladefläche', Ladefläche: 67,
    Stahl: 17, Aluminium: 67, Holz: 67,
  } };
  const covered = { name: 'Fallback covered', attrs: {
    Typ: 'Güterwagon', Frachtart: 'Abgedeckte Ladefläche',
    Pflanzen: 44, Stoff: 0.005, 'Elektronik-Bauteile': 0.2,
  } };
  assert.equal(vehicleCargoCapacity(open, 'Stahl'), 0);
  assert.equal(vehicleCargoCapacity(open, 'Aluminium'), 0);
  assert.equal(vehicleCargoCapacity(open, 'Holz'), 67);
  assert.equal(vehicleCargoCapacity(covered, 'Pflanzen'), 44);
  assert.equal(vehicleCargoCapacity(covered, 'Stoff'), 0);
  assert.equal(vehicleCargoCapacity(covered, 'Elektronik-Bauteile'), 0);
});

test('current game data gives exact capacities to 89 of 120 train wagons', () => {
  const wagons = merged.filter(vehicle =>
    ['Güterwagon', 'Passagierwagen'].includes(vehicle.attrs.Typ));
  assert.equal(wagons.length, 120);
  assert.equal(wagons.filter(vehicle =>
    vehicle.provenance?.cargoCapacities === 'game-file').length, 89);

  const hopper = byName.get('Schüttgutwagen');
  assert.equal(vehicleCargoCapacity(hopper, 'Kohle'), 50);
  assert.equal(vehicleCargoCapacity(hopper, 'Stahl'), 0);
  const open = byName.get('Offener Wagen 13-401');
  assert.equal(vehicleCargoCapacity(open, 'Stahl'), 63);
  assert.equal(vehicleCargoCapacity(open, 'Kohle'), 0);
});

test('a rail vehicle is never published as a truck or a bus', () => {
  // $TRAINGROUP_* is what separates the sheet's own rail buckets, and the game
  // states it for every rail vehicle. Falling through to the road default had
  // the pool advertising cement wagons and tunnel boring machines as LKW, and
  // trams as buses, which put them in the wrong filter of the wrong tab.
  const railBuckets = ['Güterwagon', 'Passagierwagen', 'Lokomotive', 'Straßenbahn',
    'U-Bahn', 'Triebwagen', 'Zugverband', 'Gleisbau', 'Tender'];
  const byGameId = new Map(merged
    .filter(vehicle => vehicle.sourceGameId)
    .map(vehicle => [vehicle.sourceGameId, vehicle]));
  const labels = new Map([
    ['tram', 'Straßenbahn'], ['metro', 'U-Bahn'], ['motorvagon', 'Triebwagen'],
    ['trainset', 'Zugverband'], ['trackbuilder', 'Gleisbau'],
    ['trackbuilder_steam', 'Gleisbau'],
  ]);

  let rail = 0;
  let road = 0;
  for (const raw of rawVehicles) {
    const entry = byGameId.get(raw.id);
    if (!entry) continue;
    if (String(raw.type).startsWith('VEHICLETYPE_RAIL')) {
      rail += 1;
      assert.ok(railBuckets.includes(entry.attrs.Typ),
        `${raw.id} (${raw.type}) is published as ${entry.attrs.Typ}`);
      // The label rule only governs the entries the pool builds from the game
      // alone; one that matched a spreadsheet row keeps the sheet's own label.
      if (!entry.gameOnly) continue;
      // The game states set membership itself, so a car of a tram, metro or
      // multiple-unit set belongs with its set; anything else that runs on
      // rails is a locomotive or a freight or passenger coach.
      const setBucket = labels.get(raw.trainGroup);
      if (setBucket) {
        assert.equal(entry.attrs.Typ, setBucket, `${raw.id} is published as ${entry.attrs.Typ}`);
      } else if (raw.type === 'VEHICLETYPE_RAIL_VAGON') {
        assert.ok(['Güterwagon', 'Passagierwagen'].includes(entry.attrs.Typ),
          `${raw.id} is published as ${entry.attrs.Typ}`);
      } else {
        // No train group: the game types it a locomotive, and nothing in the
        // file says more, so the sheet's locomotive bucket is the honest one.
        assert.equal(entry.attrs.Typ, 'Lokomotive', `${raw.id} is published as ${entry.attrs.Typ}`);
      }
    } else {
      road += 1;
      assert.ok(!railBuckets.includes(entry.attrs.Typ),
        `${raw.id} (${raw.type}) is published as ${entry.attrs.Typ}`);
    }
  }
  assert.ok(rail > 40, `only ${rail} rail vehicles reached the pool`);
  assert.ok(road > 400, `only ${road} road vehicles reached the pool`);
});

test('a tender the game hard-attaches is never offered as a vehicle choice', () => {
  const tenders = rawVehicles.filter(vehicle => vehicle.type === 'VEHICLETYPE_RAIL_VAGON'
    && (vehicle.trainGroup === 'locomotive' || /tender/i.test(vehicle.id)));
  assert.ok(tenders.length >= 9, `only ${tenders.length} tenders in the raw dataset`);
  const published = new Set(merged
    .filter(vehicle => vehicle.sourceGameId)
    .map(vehicle => vehicle.sourceGameId));
  for (const tender of tenders) {
    assert.equal(published.has(tender.id), false,
      `tender ${tender.id} is offered as a vehicle choice`);
  }
  // The ones the sheet knows keep their nested tender instead.
  assert.equal(byName.get('FD-Serie').tender.name, 'FD Tender');
  assert.equal(merged.filter(v => v.attrs.Typ === 'Tender').length, 0);
});

test('every pool label belongs to a group the recommendations can reach', () => {
  // vehicleProductionGroup keys on a fixed set of labels, and the production
  // tab's type filter keys on the pool's. A label in neither belongs to no
  // group: 'Schiff' did exactly that, so the 16 game-only ships and ferries
  // carrying it were filed as road vehicles and topped the road table.
  // 'LKW' and 'Helikopter' are the pool's own default labels for a game vehicle
  // with no spreadsheet row, so they are legitimate.
  const defaultLabels = new Set(['LKW', 'Helikopter']);
  const vocabulary = new Set(sheetVehicles.map(vehicle => vehicle.attrs.Typ));
  const groups = ['road', 'trains', 'boats', 'aircraft'];
  for (const vehicle of merged) {
    const label = vehicle.attrs.Typ;
    assert.ok(vocabulary.has(label) || defaultLabels.has(label),
      `${vehicle.name} is typed "${label}", which no spreadsheet row and no default uses`);
    assert.ok(groups.includes(vehicleProductionGroup(vehicle)),
      `${vehicle.name} (${label}) belongs to no recommendation group`);
  }
  // Every group the UI offers is reachable from the pool.
  const present = new Set(merged.map(vehicle => vehicle.attrs.Typ));
  for (const label of ['Güterwagon', 'Passagierwagen', 'Lokomotive', 'Frachtschiff',
    'Passagierschiff', 'Flugzeug']) {
    assert.ok(present.has(label), `no vehicle carries the label ${label}`);
  }
});

test('a vehicle is bucketed by what it is, not by carrying passengers', () => {
  // The passenger test is a bus test, and only for a road vehicle. Three
  // ferries that carry people were labelled Bus, and 'Schiff' matched no sheet
  // row at all, so both mistakes landed in the road recommendation group.
  const ferry = merged.find(vehicle => vehicle.sourceGameId === 'daneferry');
  assert.equal(ferry.attrs.Typ, 'Passagierschiff');
  const tanker = merged.find(vehicle => vehicle.sourceGameId === 'yellow_tanker');
  assert.equal(tanker.attrs.Typ, 'Frachtschiff');
  const bus = merged.find(vehicle => vehicle.sourceGameId === 'bus_lz_695b');
  assert.equal(bus.attrs.Typ, 'Bus');
  for (const vehicle of merged) {
    const isRoad = ['LKW', 'Bus', 'Personenkraftwagen', 'Kipper', 'Tanklaster'].includes(vehicle.attrs.Typ);
    const isShip = ['Frachtschiff', 'Passagierschiff'].includes(vehicle.attrs.Typ);
    assert.ok(!(isShip && isRoad), `${vehicle.name} is both`);
  }
  const shipLabels = new Set(merged
    .filter(vehicle => ['Frachtschiff', 'Passagierschiff'].includes(vehicle.attrs.Typ))
    .map(vehicle => vehicle.attrs.Typ));
  assert.deepEqual([...shipLabels].sort(), ['Frachtschiff', 'Passagierschiff']);
});

test('a game vehicle keeps the origin the game file states', () => {
  // The cross-market factor and the blueprint currency both read the origin.
  // A game-only vehicle has no spreadsheet row, so before this the origin came
  // out absent and every one of the 579 such vehicles was priced as Soviet.
  const gameOnly = merged.filter(vehicle => vehicle.gameOnly);
  assert.equal(gameOnly.length, 656, 'the size of the game-only pool moved');
  const withOrigin = merged.filter(vehicle => Number.isInteger(vehicle.gameCountryId));
  assert.ok(withOrigin.length >= gameOnly.length,
    `only ${withOrigin.length} entries carry the country the game states`);
  for (const vehicle of gameOnly) {
    assert.ok(Number.isInteger(vehicle.gameCountryId),
      `${vehicle.name} states no country at all`);
  }
  // A vehicle matched to a spreadsheet row keeps the origin too, so the two
  // sources never disagree about the same vehicle.
  const matched = merged.filter(vehicle => vehicle.sourceGameId && !vehicle.gameOnly);
  for (const vehicle of matched) {
    const raw = rawVehicles.find(entry => entry.id === vehicle.sourceGameId);
    assert.equal(vehicle.gameCountryId ?? null, raw?.countryId ?? null,
      `${vehicle.name} states a different country than the game file`);
  }
  // A vehicle the game gives no country for says so rather than defaulting.
  const unknown = mergeVehiclePools([], [], [{
    id: 'no_country', de: 'No country', type: 'VEHICLETYPE_ROAD',
    emptyWeight: 2, powerKW: 20, from: 1950, to: 1960, roadRecipeBranch: 'ordinary',
  }])[0];
  assert.equal(unknown.gameCountryId, null);
});

test('a game vehicle only claims the facts the game file states', () => {
  // Provenance is what tells the reader a number came from the game rather than
  // from a measurement, so claiming it for a value the file omits is the same
  // defect as publishing a zero.
  const byGameId = new Map(merged
    .filter(vehicle => vehicle.sourceGameId)
    .map(vehicle => [vehicle.sourceGameId, vehicle]));
  let claimed = 0;
  for (const raw of rawVehicles) {
    const entry = byGameId.get(raw.id);
    if (!entry) continue;
    if (entry.provenance?.dimensions === 'game-file') {
      assert.ok(Number.isFinite(raw.length), `${raw.id} has no length but claims dimensions`);
      claimed += 1;
    }
    if (entry.provenance?.performance === 'game-file') {
      assert.ok(Number.isFinite(raw.speed) || Number.isFinite(raw.powerKW)
        || Number.isFinite(raw.emptyWeight),
      `${raw.id} states no performance but claims it`);
    }
    if (entry.provenance?.availability === 'game-file') {
      assert.ok(Number.isFinite(raw.from) && Number.isFinite(raw.to),
        `${raw.id} states no era but claims availability`);
    }
  }
  assert.ok(claimed > 100, `only ${claimed} dimensions claims to check`);
  // 84 pool entries used to claim a performance figure the game states for
  // none of them: the fields were copied individually under a Number.isFinite
  // guard, then the whole record was labelled game-file regardless.
  const unstated = rawVehicles.filter(vehicle =>
    !Number.isFinite(vehicle.speed) && !Number.isFinite(vehicle.powerKW)
    && !Number.isFinite(vehicle.emptyWeight));
  for (const raw of unstated) {
    const entry = byGameId.get(raw.id);
    if (entry) assert.notEqual(entry.provenance?.performance, 'game-file', raw.id);
  }
  // And the count the old claim produced is no longer reachable.
  const overclaimed = merged.filter(vehicle => vehicle.provenance?.performance === 'game-file'
    && !Number.isFinite(vehicle.attrs?.['Max. Geschwindigkeit'])
    && !Number.isFinite(vehicle.attrs?.Motorleistung)
    && !Number.isFinite(vehicle.attrs?.Leergewicht));
  assert.equal(overclaimed.length, 0,
    `${overclaimed.length} entries still claim a performance they do not carry`);
});

test('exact electric fact controls catenary state without inventing diesel versus steam', () => {
  assert.equal(vehicleDrive({ attrs: { Antriebsart: 'D' }, gameElectric: true }), 'E');
  assert.equal(vehicleDrive({ attrs: { Antriebsart: 'S' }, gameElectric: false }), 'S');
});

test('game rail data nests hard-attached tenders instead of publishing choices', () => {
  assert.equal(merged.filter(v => v.attrs.Typ === 'Tender').length, 0);
  assert.equal(byName.get('FD-Serie').tender.name, 'FD Tender');
  assert.equal(byName.get('Ol49').tender.name, '25D49 (Ol49) Tender');
  assert.equal(byName.get('Ty45').tender.name, '32D43 (Ty45) Tender');
  assert.equal(byName.get('Pm2').tender.name, '34D44 (Pm2) Tender');
  assert.equal(byName.get('Br80').tender, undefined);
});

const tender = {
  name: 'FD Tender',
  attrs: { Typ: 'Tender', 'Länge': 12, Leergewicht: 34, Von: 1931, Bis: 1978 },
};
const steam = {
  name: 'FD', tender,
  attrs: {
    Typ: 'Lokomotive', 'Länge': 17, Leergewicht: 135,
    Motorleistung: 2205, 'Max. Geschwindigkeit': 85,
    Antriebsart: 'S', Von: 1931, Bis: 1978,
  },
};
const tankEngine = {
  name: 'Br80',
  attrs: {
    Typ: 'Lokomotive', 'Länge': 9, Leergewicht: 54,
    Motorleistung: 423, 'Max. Geschwindigkeit': 45,
    Antriebsart: 'S', Von: 1927, Bis: 1977,
  },
};
const wagon = {
  name: 'Coal wagon',
  attrs: {
    Typ: 'Güterwagon', 'Länge': 10, Leergewicht: 10,
    Kohle: 40, Von: 1900, Bis: 2000,
  },
};
const vehicles = [steam, tankEngine, wagon, tender];

test('each locomotive instance expands to an adjacent locked tender', () => {
  const expanded = expandConsist([{ name: 'FD', count: 2 }], vehicles);
  assert.deepEqual(expanded.map(s => [s.name, s.locked]), [
    ['FD', false], ['FD Tender', true],
    ['FD', false], ['FD Tender', true],
  ]);
});

test('tender affects dimensions but not cargo capacity', () => {
  const result = evaluateConsist([
    { name: 'FD', count: 1 },
    { name: 'Coal wagon', count: 1, cargo: 'Kohle' },
  ], vehicles, new Set(['Kohle']));
  assert.equal(result.totalLength, 39);
  assert.equal(result.emptyWeight, 179);
  assert.equal(result.capacities.get('Kohle'), 40);
  assert.equal(result.loadedWeight, 219);
});

test('steam tank locomotive without tender remains standalone', () => {
  const expanded = expandConsist([{ name: 'Br80', count: 1 }], vehicles);
  assert.deepEqual(expanded.map(s => s.name), ['Br80']);
});

test('recommendation includes tender mass when choosing locomotive count', () => {
  const tr = {
    year: 1940,
    reco: { rows: [{ cargo: 'Kohle', tons: 760 }], kwt: 2, drive: 'S' },
  };
  const result = recommendTrain(tr, [steam], [wagon]);
  assert.deepEqual(result[0], { name: 'FD', count: 2, cargo: null });
  const evaluated = evaluateConsist(result, vehicles, new Set(['Kohle']));
  assert.ok(evaluated.kwPerT >= 2);
});

test('recommendation ranks and sizes wagons using exact compatible capacity', () => {
  const exactSmall = { name: 'Exact short', gameCapacity: 30,
    gameTransportType: 'RESOURCE_TRANSPORT_GRAVEL',
    attrs: { Typ: 'Güterwagon', 'Länge': 10, Leergewicht: 10, Kohle: 100, Stahl: 8, Von: 1900, Bis: 2000 } };
  const exactLarge = { name: 'Exact long', gameCapacity: 70,
    gameTransportType: 'RESOURCE_TRANSPORT_GRAVEL',
    attrs: { Typ: 'Güterwagon', 'Länge': 20, Leergewicht: 20, Kohle: 20, Von: 1900, Bis: 2000 } };
  const tr = { year: 1950, reco: { rows: [{ cargo: 'Kohle', tons: 140 }], kwt: 1, drive: 'S' } };
  const result = recommendTrain(tr, [steam], [exactSmall, exactLarge]);
  assert.deepEqual(result[1], { name: 'Exact long', count: 2, cargo: 'Kohle' });
  assert.equal(vehicleSupportsCargo(exactLarge, 'Stahl'), false);
});

test('Space Program propellant transport classes map exact subtypes and cargos', () => {
  assert.equal(resourceTransportSubtype('RESOURCE_TRANSPORT_CRYO'), 18);
  assert.equal(resourceTransportSubtype('RESOURCE_TRANSPORT_HYPERGOLIC'), 19);

  const [oilWagon, cryoWagon, hypergolicWagon] = mergeVehiclePools([], [], [
    {
      id: 'space_kerosene_tank', de: 'Kerosene cistern', type: 'VEHICLETYPE_RAIL_VAGON',
      emptyWeight: 22, from: 1960, capacity: 60, transportType: 'RESOURCE_TRANSPORT_OIL',
      electric: false, countryId: 39001,
    },
    {
      id: 'space_lox_tank', de: 'LOX cistern', type: 'VEHICLETYPE_RAIL_VAGON',
      emptyWeight: 25, from: 1960, capacity: 45, transportType: 'RESOURCE_TRANSPORT_CRYO',
      electric: false, countryId: 39001,
    },
    {
      id: 'space_hyper_tank', de: 'Hypergolic cistern', type: 'VEHICLETYPE_RAIL_VAGON',
      emptyWeight: 24, from: 1965, capacity: 50, transportType: 'RESOURCE_TRANSPORT_HYPERGOLIC',
      electric: false, countryId: 39001,
    },
  ]);

  assert.equal(vehicleSupportsCargo(oilWagon, 'Petroleum'), true);
  assert.equal(vehicleCargoCapacity(oilWagon, 'Kerosene'), 60);
  assert.equal(vehicleSupportsCargo(oilWagon, 'Flüssigsauerstoff'), false);

  assert.equal(vehicleSupportsCargo(cryoWagon, 'Flüssigsauerstoff'), true);
  assert.equal(vehicleCargoCapacity(cryoWagon, 'Liquid oxygen'), 45);
  assert.equal(vehicleSupportsCargo(cryoWagon, 'UDMH'), false);
  assert.ok(Array.isArray(cryoWagon.gameRecipe));

  assert.equal(vehicleSupportsCargo(hypergolicWagon, 'UDMH'), true);
  assert.equal(vehicleCargoCapacity(hypergolicWagon, 'N2O4'), 50);
  assert.equal(vehicleSupportsCargo(hypergolicWagon, 'Petroleum'), false);
  assert.ok(Array.isArray(hypergolicWagon.gameRecipe));
});
