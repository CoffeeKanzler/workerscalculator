import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Economy } from '../js/calc.js';
import {
  classifySpaceHardware,
  resolveRocketBlueprint,
  customLaunchBlueprint,
  evaluateLaunchCost,
  evaluateLaunchCadence,
  evaluateLaunchProgram,
} from '../js/space.js';

const resFile = JSON.parse(readFileSync(new URL('../data/resources.json', import.meta.url)));
const gameProd = JSON.parse(readFileSync(new URL('../data/game/production_buildings.json', import.meta.url)));

const sampleHardware = [
  {
    id: 'DLC5_part_r7_rd107_S',
    de: 'RD-107-Antrieb',
    en: 'RD-107 rocket engine',
    spaceRole: 'rocket-part',
    spaceSize: 'small',
    oversize: true,
    costResources: { workers: 120, steel: 4, aluminium: 2, mcomponents: 1.5, ecomponents: 0.5 },
  },
  {
    id: 'DLC5_part_r7_rd108_S',
    de: 'RD-108-Kern',
    en: 'RD-108 rocket core',
    spaceRole: 'rocket-part',
    spaceSize: 'small',
    oversize: true,
    costResources: { workers: 180, steel: 6, aluminium: 3, mcomponents: 2, ecomponents: 1 },
  },
  {
    id: 'DLC5_ship_sputnik1',
    de: 'Sputnik 1',
    en: 'Sputnik 1',
    spaceRole: 'spacecraft',
    spaceSize: 'small',
    costResources: { workers: 50, aluminium: 0.5, eletronics: 0.2 },
  },
  {
    id: 'DLC5_space_cargo_west',
    de: 'Westliche Weltraumfracht',
    en: 'Western space cargo',
    spaceRole: 'spacecraft',
    spaceSize: 'big',
    spaceCargo: 'west',
    oversize: true,
    costResources: { workers: 10 },
  },
  {
    id: 'DLC5_rocket_r7_8K71PS_Sputnik1',
    de: 'R-7 Sputnik 1',
    en: 'R-7 Sputnik 1',
    spaceRole: 'rocket',
    spaceSize: 'small',
    rocketParts: [
      'DLC5_part_r7_rd107_S',
      'DLC5_part_r7_rd107_S',
      'DLC5_part_r7_rd107_S',
      'DLC5_part_r7_rd107_S',
      'DLC5_part_r7_rd108_S',
      'DLC5_ship_sputnik1',
    ],
    fuelCapacities: { kerosene: 90, lox: 180 },
    costResources: { workers: 200 },
  },
  {
    id: 'DLC5_rocket_proton_cargo_west',
    de: 'Proton (Westfracht)',
    en: 'Proton (Western cargo)',
    spaceRole: 'rocket',
    spaceSize: 'big',
    spaceCargo: 'west',
    rocketParts: ['DLC5_part_r7_rd108_S'],
    fuelCapacities: { udmh: 120, n2o4: 240 },
    costResources: { workers: 400, steel: 10 },
  },
];

function economyWithSpacePrices(spacePrices = {}) {
  const prices = {
    purchaseRUB: { ...resFile.defaults.purchaseRUB, ...(spacePrices.purchaseRUB ?? {}) },
    sellRUB: { ...resFile.defaults.sellRUB, ...(spacePrices.sellRUB ?? {}) },
    purchaseUSD: { ...resFile.defaults.purchaseUSD, ...(spacePrices.purchaseUSD ?? {}) },
    sellUSD: { ...resFile.defaults.sellUSD, ...(spacePrices.sellUSD ?? {}) },
    workdayCostRUB: resFile.defaults.workdayCostRUB,
    workdayCostUSD: resFile.defaults.workdayCostUSD,
  };
  return new Economy(resFile.resources, prices);
}

test('classifySpaceHardware groups rockets, parts, spacecraft, contracts, and propellant families', () => {
  const catalog = classifySpaceHardware(sampleHardware);
  assert.equal(catalog.rockets.length, 2);
  assert.equal(catalog.parts.length, 2);
  assert.equal(catalog.spacecraft.length, 2);
  assert.equal(catalog.contracts.length, 2);
  assert.equal(catalog.byId.get('DLC5_rocket_r7_8K71PS_Sputnik1').propellantFamily, 'r7');
  assert.equal(catalog.byId.get('DLC5_rocket_proton_cargo_west').propellantFamily, 'proton');
});

test('resolveRocketBlueprint aggregates repeated rocket parts, workdays, materials, and propellants', () => {
  const catalog = classifySpaceHardware(sampleHardware);
  const bp = resolveRocketBlueprint(catalog.byId.get('DLC5_rocket_r7_8K71PS_Sputnik1'), catalog.byId);
  assert.equal(bp.dataCompleteness, 'complete');
  assert.deepEqual(bp.missingPartIds, []);
  // 4x120 + 180 + 50 + 200 assembly = 910 workdays
  assert.equal(bp.workdays, 910);
  // 4x4 + 6 = 22 t steel; 4x2 + 3 + 0.5 = 11.5 t aluminium
  assert.equal(bp.materials.steel, 22);
  assert.equal(bp.materials.aluminium, 11.5);
  assert.equal(bp.materials.mcomponents, 8);
  assert.equal(bp.materials.ecomponents, 3);
  assert.equal(bp.materials.eletronics, 0.2);
  assert.deepEqual(bp.propellants, { kerosene: 90, lox: 180 });
  const rd107 = bp.resolvedParts.find(p => p.id === 'DLC5_part_r7_rd107_S');
  assert.equal(rd107.count, 4);
  assert.equal(rd107.oversize, true);
});

test('evaluateLaunchCost flags missing Space propellant prices honestly rather than zeroing them', () => {
  const catalog = classifySpaceHardware(sampleHardware);
  const bp = resolveRocketBlueprint(catalog.byId.get('DLC5_rocket_r7_8K71PS_Sputnik1'), catalog.byId);
  const ecoNoSpacePrices = economyWithSpacePrices();
  const cost = evaluateLaunchCost(bp, ecoNoSpacePrices, { currency: 'RUB', costBasis: 'opportunity', workerType: 'guest' });

  assert.equal(cost.costCompleteness, 'partial');
  assert.deepEqual(cost.missingPrices, ['kerosene', 'lox']);
  assert.equal(cost.propellantCost, 0);
  assert.ok(cost.materialCost > 0);
  assert.ok(cost.laborCost > 0);
});

test('evaluateLaunchCost computes complete cost and contract profit when propellant prices are known', () => {
  const catalog = classifySpaceHardware(sampleHardware);
  const bp = resolveRocketBlueprint(
    catalog.byId.get('DLC5_rocket_proton_cargo_west'),
    catalog.byId,
    { spacecraftId: 'DLC5_space_cargo_west' },
  );
  const eco = economyWithSpacePrices({
    sellUSD: { udmh: 1200, n2o4: 800 },
    purchaseUSD: { udmh: 1400, n2o4: 950 },
  });
  const cost = evaluateLaunchCost(bp, eco, {
    currency: 'USD',
    costBasis: 'opportunity',
    workerType: 'guest',
    contractPayout: 500000,
  });

  assert.equal(cost.costCompleteness, 'complete');
  assert.deepEqual(cost.missingPrices, []);
  // 120*1200 + 240*800 = 144000 + 192000 = 336000
  assert.equal(cost.propellantCost, 336000);
  assert.equal(cost.workdays, 590);
  assert.ok(cost.totalCost > 336000);
  assert.equal(cost.netProfit, 500000 - cost.totalCost);
  assert.ok(cost.netProfit > 0);
  assert.ok(Math.abs(cost.profitPerWorkday - cost.netProfit / 590) < 1e-9);
});

test('evaluateLaunchCadence sizes real DLC5 propellant plants and marks absent plants unavailable', () => {
  const bp = customLaunchBlueprint({
    name: 'Quarterly R-7',
    propellantFamily: 'r7',
    propellants: { kerosene: 90, lox: 180 },
    materials: { steel: 20 },
    workdays: 730,
  });
  const eco = economyWithSpacePrices();

  // Without DLC5 buildings, steel has a producer and lox is cleanly unavailable.
  const withoutDlc5 = gameProd.filter(b => b.dlc !== 'dlc5');
  const preDlc = evaluateLaunchCadence(bp, { launches: 4, periodDays: 365 }, withoutDlc5, eco, { productivity: 1 });
  const loxPre = preDlc.propellantDemand.find(r => r.key === 'lox');
  const steelPre = preDlc.materialDemand.find(r => r.key === 'steel');
  assert.equal(loxPre.producer, null);
  assert.ok(steelPre.producer && steelPre.producer.neededBuildings >= 1);
  assert.ok(Math.abs(preDlc.workdaysPerDay - 8) < 1e-9);

  // Against shipped DLC5 production dataset: sizes dlc5/lox_plant and dlc5/refinery directly.
  const postDlc = evaluateLaunchCadence(bp, { launches: 4, periodDays: 365 }, gameProd, eco, { productivity: 1 });
  const loxPost = postDlc.propellantDemand.find(r => r.key === 'lox');
  const keroPost = postDlc.propellantDemand.find(r => r.key === 'kerosene');
  // 4 * 180 / 365 = 1.9726 t/day -> needs ceil(1.9726 / 1.5) = 2 plants, 60 workers/shift (30w each)
  assert.equal(loxPost.producer.gameId, 'dlc5/lox_plant');
  assert.equal(loxPost.producer.neededBuildings, 2);
  assert.equal(loxPost.producer.workersPerShift, 60);
  assert.equal(keroPost.producer.gameId, 'dlc5/refinery');
  assert.equal(keroPost.producer.neededBuildings, 1);
});

test('shipped DLC5 space_hardware.json resolves all 31 rockets with exact game recipes and propellant splits', () => {
  const shipped = JSON.parse(readFileSync(new URL('../data/game/space_hardware.json', import.meta.url), 'utf8'));
  const catalog = classifySpaceHardware(shipped);
  assert.equal(catalog.rockets.length, 31);
  assert.equal(catalog.playableRockets.length, 21);
  assert.equal(catalog.parts.length, 34);
  assert.equal(catalog.spacecraft.length, 22);

  for (const rocket of catalog.rockets) {
    const bp = resolveRocketBlueprint(rocket, catalog.byId);
    assert.deepEqual(bp.missingPartIds, [], `${rocket.id} has missing part refs`);
    assert.equal(bp.dataCompleteness, 'complete', `${rocket.id} should resolve completely`);
    assert.ok(bp.workdays > 0, `${rocket.id} should have assembly + parts workdays`);
    assert.ok(Object.keys(bp.propellants).length === 2, `${rocket.id} should resolve fuel + oxidizer`);
  }

  // R7 - Sputnik 1: 254 t total fuel -> 0.333 kerosene / 0.666 lox
  const sputnik = resolveRocketBlueprint(catalog.byId.get('rocket_r7_8K71PS_Sputnik1'), catalog.byId);
  assert.equal(sputnik.propellantFamily, 'r7');
  assert.equal(sputnik.totalFuelCapacity, 254);
  assert.ok(Math.abs(sputnik.propellants.kerosene - Math.fround(254 * Math.fround(0.333))) < 1e-4);
  assert.ok(Math.abs(sputnik.propellants.lox - Math.fround(254 * Math.fround(0.666))) < 1e-4);
  assert.equal(sputnik.unlockedBy, 'space_sputnik');
  assert.equal(sputnik.orbitalLimits.maxHeight, 220);

  // Proton - Cargo (Western Countries): border payload is not manufactured, 307 t UDMH/N2O4
  const cargoWest = resolveRocketBlueprint(catalog.byId.get('rocket_proton_cargo_west'), catalog.byId);
  assert.equal(cargoWest.propellantFamily, 'proton');
  assert.equal(cargoWest.spaceCargo, 'west');
  assert.equal(cargoWest.totalFuelCapacity, 307);
  assert.equal(cargoWest.resolvedParts.find(p => p.id === 'space_cargo_west')?.borderPayload, true);

  // Full 6-launch MIR Space Station manifest rolls up all 6 Proton launches cleanly
  const mirRows = [
    'rocket_proton_mir_core', 'rocket_proton_mir_kvant-1', 'rocket_proton_mir_kvant-2',
    'rocket_proton_mir_kristall', 'rocket_proton_mir_spektr', 'rocket_proton_mir_priroda',
  ].map(rocketId => ({ rocketId, count: 1 }));
  const eco = economyWithSpacePrices({ sellRUB: { udmh: 6000, n2o4: 4000 } });
  const mir = evaluateLaunchProgram(mirRows, catalog.byId, eco, { currency: 'RUB' });
  assert.equal(mir.totals.launches, 6);
  assert.equal(mir.totals.costCompleteness, 'complete');
  assert.ok(mir.totals.propellants.udmh > 600);
  assert.ok(mir.totals.propellants.n2o4 > 1200);
});

test('evaluateLaunchProgram rolls up multi-launch mission manifests', () => {
  const catalog = classifySpaceHardware(sampleHardware);
  const eco = economyWithSpacePrices({
    sellRUB: { kerosene: 2000, lox: 1500, udmh: 6000, n2o4: 4000 },
  });
  const program = evaluateLaunchProgram([
    { rocketId: 'DLC5_rocket_r7_8K71PS_Sputnik1', count: 2, contractPayout: 1000000 },
    { rocketId: 'DLC5_rocket_proton_cargo_west', count: 3, contractPayout: 3000000 },
  ], catalog.byId, eco, { currency: 'RUB' });

  assert.equal(program.totals.launches, 5);
  assert.equal(program.totals.propellants.kerosene, 180);
  assert.equal(program.totals.propellants.lox, 360);
  assert.equal(program.totals.propellants.udmh, 360);
  assert.equal(program.totals.propellants.n2o4, 720);
  assert.equal(program.totals.totalPayout, 11000000);
  assert.equal(program.totals.costCompleteness, 'complete');
  assert.equal(program.totals.netProfit, program.totals.totalPayout - program.totals.totalCost);
});
