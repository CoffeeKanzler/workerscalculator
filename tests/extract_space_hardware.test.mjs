import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { mergeVehiclePools, vehicleSupportsCargo } from '../js/train.js';

const repoRoot = new URL('..', import.meta.url).pathname;

function runPython(program, args = []) {
  const run = spawnSync('python3', ['-c', program, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('extractor parses DLC5 rockets, parts, spacecraft, contracts, and splits them from regular vehicles', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'workers-dlc5-'));
  const vroot = path.join(root, 'dlc5', 'vehicles');
  const writeScript = (dir, lines) => {
    mkdirSync(path.join(vroot, dir), { recursive: true });
    writeFileSync(path.join(vroot, dir, 'script.ini'), lines.join('\n'));
  };

  writeScript('DLC5_rocket_r7_8K71PS_Sputnik1', [
    '$SPACE_ROCKET',
    '$NAME_STR "R-7 Sputnik 1"',
    '$ROCKET_PART DLC5_part_r7_rd107_S',
    '$ROCKET_PART DLC5_part_r7_rd108_S',
    '$FUEL_CAPACITY kerosene 90',
    '$FUEL_CAPACITY lox 180',
    '$LIMIT_MAX_HEIGHT 450',
    '$LIMIT_INCLINATION 51 90',
    '$COST_RESOURCE workers 200',
  ]);
  writeScript('DLC5_part_r7_rd107_S', [
    '$SPACE_ROCKETPART',
    '$NAME_STR "RD-107"',
    '$OVERSIZE',
    '$COST_RESOURCE workers 120',
    '$COST_RESOURCE steel 4.5',
  ]);
  writeScript('DLC5_space_cargo_west', [
    '$SPACE_SHIP_BIG',
    '$SPACE_CARGO_WEST',
    '$SPACE_SHIP_REENTRY',
    '$NAME_STR "Western space cargo"',
    '$OVERSIZE',
  ]);
  writeScript('cryo_cistern_lox', [
    '$TYPE VEHICLETYPE_RAIL_VAGON',
    '$NAME_STR "LOX Cryo Cistern"',
    '$RESOURCE_CAPACITY 48',
    '$RESOURCE_TRANSPORT_TYPE RESOURCE_TRANSPORT_CRYO',
    '$RESOURCE_ALLOW_ONLY lox',
    '$MOVEMENT_EMPTY_WEIGHT 28',
    '$AVAILABLE 1957 2000',
    '$COUNTRY 39001',
  ]);

  const parsed = runPython([
    'import json, sys',
    'from tools.extract_from_gamefiles import extract_vehicles, attach_names, split_space_hardware',
    'items = extract_vehicles(sys.argv[1])',
    'attach_names(items, {})',
    'regular, space = split_space_hardware(items)',
    'print(json.dumps({"regular": regular, "space": space}))',
  ].join('; '), [root]);
  rmSync(root, { recursive: true, force: true });

  assert.equal(parsed.regular.length, 1);
  assert.equal(parsed.regular[0].id, 'cryo_cistern_lox');
  assert.deepEqual(parsed.regular[0].allowedResources, ['lox']);
  assert.equal(parsed.space.length, 3);

  const rocket = parsed.space.find(x => x.id === 'DLC5_rocket_r7_8K71PS_Sputnik1');
  assert.equal(rocket.spaceRole, 'rocket');
  assert.equal(rocket.spaceSize, 'small');
  assert.deepEqual(rocket.rocketParts, ['DLC5_part_r7_rd107_S', 'DLC5_part_r7_rd108_S']);
  assert.deepEqual(rocket.fuelCapacities, { kerosene: 90, lox: 180 });
  assert.equal(rocket.orbitalLimits.maxHeight, 450);
  assert.deepEqual(rocket.orbitalLimits.inclination, [51, 90]);
  assert.deepEqual(rocket.costResources, { workers: 200 });

  const cargo = parsed.space.find(x => x.id === 'DLC5_space_cargo_west');
  assert.equal(cargo.spaceRole, 'spacecraft');
  assert.equal(cargo.spaceSize, 'big');
  assert.equal(cargo.spaceCargo, 'west');
  assert.equal(cargo.spaceReentry, true);
  assert.equal(cargo.oversize, true);

  // Even if space hardware were passed to mergeVehiclePools, it stays out of
  // road/rail pools while the cryo wagon enters cleanly and respects $RESOURCE_ALLOW_ONLY.
  const pool = mergeVehiclePools([], [], [...parsed.regular, ...parsed.space]);
  assert.equal(pool.length, 1);
  assert.equal(pool[0].sourceGameId, 'cryo_cistern_lox');
  assert.equal(vehicleSupportsCargo(pool[0], 'Flüssigsauerstoff'), true);
  assert.equal(vehicleSupportsCargo(pool[0], 'Liquid oxygen'), true);
  assert.equal(vehicleSupportsCargo(pool[0], 'UDMH'), false);
});

test('extractor handles $ROCKET_PART_SCALE, $ROCKET_PART_NODE_INDEX, and enriches rocket fuelCapacity', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'workers-dlc5-nodes-'));
  const vroot = path.join(root, 'dlc5', 'vehicles');
  const writeScript = (dir, lines) => {
    mkdirSync(path.join(vroot, dir), { recursive: true });
    writeFileSync(path.join(vroot, dir, 'script.ini'), lines.join('\n'));
  };

  writeScript('rocket_test', [
    '$SPACE_ROCKET_BIG',
    '$NAME_STR "Proton Test"',
    '$MOVEMENT_EMPTY_WEIGHT 37',
    '$ROCKET_PART DLC5_part_stage',
    '$ROCKET_PART_NODE_INDEX DLC5_part_upper 0',
    '$ROCKET_PART_NODE_INDEX DLC5_part_upper 1',
    '$ROCKET_PART_NODE_INDEX DLC5_part_upper 2',
    '$ROCKET_PART_SCALE DLC5_ship_payload',
  ]);
  writeScript('part_stage', [
    '$SPACE_ROCKETPART_BIG',
    '$NAME_STR "Stage 1"',
    '$MOVEMENT_EMPTY_WEIGHT 30',
    '$FUEL_CAPACITY 200',
  ]);
  writeScript('part_upper', [
    '$SPACE_ROCKETPART_BIG',
    '$NAME_STR "Upper Stage"',
    '$MOVEMENT_EMPTY_WEIGHT 2',
    '$FUEL_CAPACITY 21',
  ]);
  writeScript('ship_payload', [
    '$SPACE_SHIP_BIG',
    '$NAME_STR "Payload"',
    '$MOVEMENT_EMPTY_WEIGHT 10',
    '$FUEL_CAPACITY 5',
  ]);

  const parsed = runPython([
    'import json, sys',
    'from tools.extract_from_gamefiles import extract_vehicles, attach_names, split_space_hardware, enrich_space_hardware',
    'items = extract_vehicles(sys.argv[1])',
    'attach_names(items, {})',
    '_, space = split_space_hardware(items)',
    'enrich_space_hardware(space, sys.argv[1])',
    'print(json.dumps(space))',
  ].join('; '), [root]);
  rmSync(root, { recursive: true, force: true });

  const rocket = parsed.find(x => x.id === 'rocket_test');
  // Physical part list counts nodeIdx <= 0 once (not 3x)
  assert.deepEqual(rocket.rocketParts, ['DLC5_part_stage', 'DLC5_part_upper', 'DLC5_ship_payload']);
  // Aggregated fuelCapacity follows SOVIET64.exe 0x140415e50 (sums rocket-part nodes, skips SPACE_SHIP)
  assert.equal(rocket.fuelCapacity, 263);
  assert.equal(rocket._rocketPartNodes, undefined);
});
