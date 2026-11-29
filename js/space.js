// Space Program (DLC5) rocket, propellant, launch cadence, and commercial
// space-contract calculations. Pure domain logic; never invents missing prices
// or unextracted game quantities.
import { workerCostForType } from './calc.js?v=63';

export const SPACE_PROPELLANTS = Object.freeze(['kerosene', 'lox', 'udmh', 'n2o4']);

export const PROPELLANT_FAMILIES = Object.freeze({
  r7: Object.freeze(['kerosene', 'lox']),
  proton: Object.freeze(['udmh', 'n2o4']),
});

// Exact float32 propellant split constants from SOVIET64.exe (0x140314fda / 0x14031500b):
// total rocket fuelCapacity splits into 0.333 fuel + 0.666 oxidizer.
export const PROPELLANT_FUEL_RATIO = Math.fround(0.333);
export const PROPELLANT_OXIDIZER_RATIO = Math.fround(0.666);

export const MIR_STATION_PRESET_IDS = Object.freeze([
  'rocket_proton_mir_core',
  'rocket_proton_mir_kvant-1',
  'rocket_proton_mir_kvant-2',
  'rocket_proton_mir_kristall',
  'rocket_proton_mir_spektr',
  'rocket_proton_mir_priroda',
]);

export const SPACE_MATERIAL_KEYS = Object.freeze([
  'steel', 'aluminium', 'plastics', 'ecomponents', 'mcomponents',
  'eletronics', 'fabric', 'chemicals', 'explosives',
]);

const PROPELLANT_SET = new Set(SPACE_PROPELLANTS);

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// Exact production recipes verified in SOVIET64.exe (0x14041a50d..0x14041ae05).
// Space hardware INIs omit $COST_RESOURCE and derive manufacturing materials
// and workdays from $MOVEMENT_EMPTY_WEIGHT (with flat fabric amounts).
export function spaceHardwareProductionRecipe(item) {
  if (!item) return {};
  const explicit = item.costResources && typeof item.costResources === 'object'
    ? Object.entries(item.costResources).filter(([, v]) => positiveNumber(v) > 0)
    : [];
  if (explicit.length > 0) return Object.fromEntries(explicit);
  // Commercial border payloads ($SPACE_CARGO_EAST / $SPACE_CARGO_WEST) are
  // picked up at customs rather than manufactured in the Republic.
  if (item.spaceRole === 'spacecraft' && (item.spaceCargo === 'east' || item.spaceCargo === 'west')) {
    return {};
  }
  const w = Math.fround(positiveNumber(item.emptyWeight));
  if (!w) return {};
  if (item.spaceRole === 'rocket') {
    return { workers: Math.fround(55 * w) };
  }
  if (item.spaceRole === 'rocket-part') {
    return {
      workers: Math.fround(55 * w),
      steel: Math.fround(0.15 * w),
      aluminium: Math.fround(0.55 * w),
      plastics: Math.fround(0.12 * w),
      fabric: Math.fround(0.008),
      mcomponents: Math.fround(0.1 * w),
      ecomponents: Math.fround(0.05 * w),
      eletronics: Math.fround(0.03 * w),
    };
  }
  if (item.spaceRole === 'spacecraft') {
    return {
      workers: Math.fround(55 * w),
      steel: Math.fround(0.1 * w),
      aluminium: Math.fround(0.65 * w),
      plastics: Math.fround(0.2 * w),
      fabric: Math.fround(0.02),
      mcomponents: Math.fround(0.2 * w),
      ecomponents: Math.fround(0.2 * w),
      eletronics: Math.fround(0.1 * w),
    };
  }
  return {};
}

export function propellantsFromTotalFuel(totalFuel, spaceSize = null, propellantFamily = null) {
  const f = Math.fround(positiveNumber(totalFuel));
  if (!f) return {};
  const isProton = spaceSize === 'big' || propellantFamily === 'proton';
  if (isProton) {
    return {
      udmh: Math.fround(f * PROPELLANT_FUEL_RATIO),
      n2o4: Math.fround(f * PROPELLANT_OXIDIZER_RATIO),
    };
  }
  return {
    kerosene: Math.fround(f * PROPELLANT_FUEL_RATIO),
    lox: Math.fround(f * PROPELLANT_OXIDIZER_RATIO),
  };
}

export function lookupSpaceHardware(hardwareById, ref) {
  if (!hardwareById || !ref) return null;
  if (hardwareById.has(ref)) return hardwareById.get(ref);
  const lower = String(ref).toLowerCase();
  if (hardwareById.has(lower)) return hardwareById.get(lower);
  const stripped = String(ref).replace(/^dlc\d+_/i, '');
  if (hardwareById.has(stripped)) return hardwareById.get(stripped);
  const strippedLower = stripped.toLowerCase();
  if (hardwareById.has(strippedLower)) return hardwareById.get(strippedLower);
  for (const item of hardwareById.values()) {
    if (!item?.id) continue;
    const idLower = item.id.toLowerCase();
    if (idLower === lower || idLower === strippedLower) return item;
    if (item.dlc && `${item.dlc}_${item.id}`.toLowerCase() === lower) return item;
  }
  return null;
}

function inferPropellantFamily(item) {
  const fuels = Object.keys(item?.fuelCapacities ?? {}).map(k => k.toLowerCase());
  if (fuels.includes('udmh') || fuels.includes('n2o4')) return 'proton';
  if (fuels.includes('kerosene') || fuels.includes('lox')) return 'r7';
  if (item?.spaceSize === 'big') return 'proton';
  if (item?.spaceSize === 'small') return 'r7';
  const id = String(item?.id ?? '').toLowerCase();
  if (id.includes('proton')) return 'proton';
  if (id.includes('r7') || id.includes('sputnik') || id.includes('vostok') || id.includes('soyuz') || id.includes('molniya') || id.includes('progress')) {
    return 'r7';
  }
  return null;
}

export function spaceItemName(item, lang = 'en') {
  if (!item) return '';
  return (lang === 'de' ? (item.de || item.en) : (item.en || item.de)) || item.nameStr || item.id || '';
}

export function classifySpaceHardware(items = []) {
  const list = Array.isArray(items) ? items : [];
  const byId = new Map();
  const rockets = [];
  const parts = [];
  const spacecraft = [];
  const contracts = [];

  for (const raw of list) {
    if (!raw || !raw.id) continue;
    const item = {
      ...raw,
      propellantFamily: inferPropellantFamily(raw),
      rocketParts: Array.isArray(raw.rocketParts) ? [...raw.rocketParts] : [],
      fuelCapacities: raw.fuelCapacities && typeof raw.fuelCapacities === 'object'
        ? { ...raw.fuelCapacities } : {},
      costResources: raw.costResources && typeof raw.costResources === 'object'
        ? { ...raw.costResources } : {},
    };
    byId.set(item.id, item);
    if (item.spaceRole === 'rocket') rockets.push(item);
    else if (item.spaceRole === 'rocket-part') parts.push(item);
    else if (item.spaceRole === 'spacecraft') spacecraft.push(item);
    if (item.spaceCargo === 'east' || item.spaceCargo === 'west') contracts.push(item);
  }

  rockets.sort((a, b) => {
    const aExcl = a.purchaseExclude ? 1 : 0;
    const bExcl = b.purchaseExclude ? 1 : 0;
    if (aExcl !== bExcl) return aExcl - bExcl;
    const aSize = a.spaceSize === 'big' ? 1 : 0;
    const bSize = b.spaceSize === 'big' ? 1 : 0;
    if (aSize !== bSize) return aSize - bSize;
    return spaceItemName(a, 'en').localeCompare(spaceItemName(b, 'en'), 'en');
  });

  const playableRockets = rockets.filter(r => !r.purchaseExclude);
  const variantRockets = rockets.filter(r => r.purchaseExclude);

  return { byId, rockets, playableRockets, variantRockets, parts, spacecraft, contracts };
}

function addCostBucket(targetMaterials, costResources, multiplier = 1) {
  let workdays = 0;
  let hasAny = false;
  for (const [key, rawAmount] of Object.entries(costResources ?? {})) {
    const amount = positiveNumber(rawAmount) * multiplier;
    if (!amount) continue;
    hasAny = true;
    if (key === 'workers' || key === 'workdays') {
      workdays += amount;
    } else {
      targetMaterials[key] = (targetMaterials[key] ?? 0) + amount;
    }
  }
  return { workdays, hasAny };
}

function addFuelBucket(targetPropellants, fuelCapacities, multiplier = 1) {
  let hasAny = false;
  for (const [key, rawAmount] of Object.entries(fuelCapacities ?? {})) {
    const amount = positiveNumber(rawAmount) * multiplier;
    if (!amount) continue;
    hasAny = true;
    targetPropellants[key] = (targetPropellants[key] ?? 0) + amount;
  }
  return hasAny;
}

export function resolveRocketBlueprint(rocket, hardwareById = new Map(), {
  spacecraftId = null,
  extraParts = [],
} = {}) {
  if (!rocket) return null;
  const partCounts = new Map();
  const embeddedRefs = new Set();
  for (const partId of rocket.rocketParts ?? []) {
    if (!partId) continue;
    partCounts.set(partId, (partCounts.get(partId) ?? 0) + 1);
    embeddedRefs.add(partId);
  }
  if (spacecraftId) {
    partCounts.set(spacecraftId, (partCounts.get(spacecraftId) ?? 0) + 1);
  }
  for (const partId of extraParts ?? []) {
    if (!partId) continue;
    partCounts.set(partId, (partCounts.get(partId) ?? 0) + 1);
  }

  const materials = {};
  const propellants = {};
  let assemblyWorkdays = 0;
  let partsWorkdays = 0;
  let hasAnyCost = false;
  let hasAnyFuel = false;
  const resolvedParts = [];
  const missingPartIds = [];
  let partsMissingCost = 0;
  let summedPartFuelCapacity = 0;

  const ownRecipe = spaceHardwareProductionRecipe(rocket);
  const ownCost = addCostBucket(materials, ownRecipe, 1);
  assemblyWorkdays += ownCost.workdays;
  if (ownCost.hasAny) hasAnyCost = true;
  if (addFuelBucket(propellants, rocket.fuelCapacities, 1)) hasAnyFuel = true;

  for (const [partId, count] of partCounts.entries()) {
    const part = lookupSpaceHardware(hardwareById, partId);
    if (!part) {
      missingPartIds.push(partId);
      resolvedParts.push({
        id: partId, count, found: false, de: partId, en: partId,
        spaceRole: null, spaceSize: null, spaceCargo: null,
        oversize: false, borderPayload: false, embedded: embeddedRefs.has(partId),
        workdays: 0, costResources: {},
      });
      continue;
    }
    const borderPayload = part.spaceRole === 'spacecraft'
      && (part.spaceCargo === 'east' || part.spaceCargo === 'west');
    const recipe = spaceHardwareProductionRecipe(part);
    const added = addCostBucket(materials, recipe, count);
    partsWorkdays += added.workdays;
    if (added.hasAny) hasAnyCost = true;
    else if (!borderPayload) partsMissingCost += 1;
    if (addFuelBucket(propellants, part.fuelCapacities, count)) hasAnyFuel = true;
    if (part.spaceRole === 'rocket-part') {
      summedPartFuelCapacity += positiveNumber(part.fuelCapacity) * count;
    }
    resolvedParts.push({
      id: part.id,
      count,
      found: true,
      de: part.de || part.nameStr || part.id,
      en: part.en || part.nameStr || part.id,
      spaceRole: part.spaceRole ?? null,
      spaceSize: part.spaceSize ?? null,
      spaceCargo: part.spaceCargo ?? null,
      oversize: Boolean(part.oversize),
      borderPayload,
      embedded: embeddedRefs.has(partId),
      fuelCapacity: positiveNumber(part.fuelCapacity),
      workdays: added.workdays,
      costResources: { ...recipe },
    });
  }

  const inferredFamily = inferPropellantFamily({ ...rocket, fuelCapacities: propellants });
  const totalFuelCapacity = positiveNumber(rocket.fuelCapacity) || summedPartFuelCapacity;
  if (!hasAnyFuel && totalFuelCapacity > 0) {
    const derived = propellantsFromTotalFuel(totalFuelCapacity, rocket.spaceSize, inferredFamily);
    if (addFuelBucket(propellants, derived, 1)) hasAnyFuel = true;
  }

  const workdays = assemblyWorkdays + partsWorkdays;
  const embeddedSpacecraft = resolvedParts.filter(p => p.embedded && p.spaceRole === 'spacecraft');
  const hasParts = resolvedParts.length > 0;
  let dataCompleteness = 'unavailable';
  if (hasAnyCost || hasAnyFuel) {
    dataCompleteness = (missingPartIds.length === 0 && partsMissingCost === 0 && hasAnyCost && hasAnyFuel)
      ? 'complete'
      : 'partial';
  }

  return {
    id: rocket.id,
    de: rocket.de || rocket.nameStr || rocket.id,
    en: rocket.en || rocket.nameStr || rocket.id,
    source: 'game-file',
    spaceSize: rocket.spaceSize ?? null,
    spaceCargo: rocket.spaceCargo ?? resolvedParts.find(p => p.spaceCargo)?.spaceCargo ?? null,
    unlockedBy: rocket.unlockedBy ?? null,
    propellantFamily: inferPropellantFamily({ ...rocket, fuelCapacities: propellants }),
    totalFuelCapacity,
    orbitalLimits: rocket.orbitalLimits ? { ...rocket.orbitalLimits } : null,
    embeddedSpacecraft,
    resolvedParts,
    missingPartIds,
    materials,
    propellants,
    assemblyWorkdays,
    partsWorkdays,
    workdays,
    hasParts,
    dataCompleteness,
  };
}

export function customLaunchBlueprint({
  id = 'custom-launch',
  name = '',
  propellantFamily = 'r7',
  propellants = {},
  materials = {},
  workdays = 0,
  spaceCargo = null,
} = {}) {
  const cleanMaterials = {};
  const cleanPropellants = {};
  for (const [key, value] of Object.entries(materials ?? {})) {
    const amount = positiveNumber(value);
    if (amount && !PROPELLANT_SET.has(key) && key !== 'workers' && key !== 'workdays') {
      cleanMaterials[key] = amount;
    }
  }
  for (const [key, value] of Object.entries(propellants ?? {})) {
    const amount = positiveNumber(value);
    if (amount) cleanPropellants[key] = amount;
  }
  const cleanWorkdays = positiveNumber(workdays);
  const hasAny = Object.keys(cleanMaterials).length > 0
    || Object.keys(cleanPropellants).length > 0
    || cleanWorkdays > 0;

  return {
    id,
    de: name || 'Eigener Start',
    en: name || 'Custom launch',
    source: 'plan',
    spaceSize: null,
    spaceCargo,
    propellantFamily,
    orbitalLimits: null,
    resolvedParts: [],
    missingPartIds: [],
    materials: cleanMaterials,
    propellants: cleanPropellants,
    workdays: cleanWorkdays,
    hasParts: false,
    dataCompleteness: hasAny ? 'complete' : 'unavailable',
  };
}

function explicitPrice(eco, key, currency, costBasis) {
  const prices = eco?.prices;
  if (!prices) return null;
  const table = costBasis === 'purchase'
    ? (currency === 'USD' ? prices.purchaseUSD : prices.purchaseRUB)
    : (currency === 'USD' ? prices.sellUSD : prices.sellRUB);
  const raw = table?.[key];
  return Number.isFinite(raw) ? raw : null;
}

export function evaluateLaunchCost(blueprint, eco, {
  currency = 'RUB',
  costBasis = 'opportunity',
  workerType = 'guest',
  contractPayout = null,
} = {}) {
  if (!blueprint) return null;
  const missingPrices = [];

  const priceRows = bucket => Object.entries(bucket ?? {})
    .filter(([, amount]) => positiveNumber(amount) > 0)
    .map(([key, amount]) => {
      const unitPrice = explicitPrice(eco, key, currency, costBasis);
      const priceAvailable = unitPrice !== null;
      if (!priceAvailable && !missingPrices.includes(key)) missingPrices.push(key);
      return {
        key,
        amount,
        unitPrice,
        priceAvailable,
        totalCost: priceAvailable ? amount * unitPrice : null,
      };
    });

  const materialBreakdown = priceRows(blueprint.materials);
  const propellantBreakdown = priceRows(blueprint.propellants);

  const materialCost = materialBreakdown.reduce((sum, row) => sum + (row.totalCost ?? 0), 0);
  const propellantCost = propellantBreakdown.reduce((sum, row) => sum + (row.totalCost ?? 0), 0);

  const workdays = positiveNumber(blueprint.workdays);
  const workerUnitCost = workerCostForType(eco?.prices, currency, workerType);
  const laborAvailable = workdays === 0 || Number.isFinite(workerUnitCost);
  const laborCost = workdays > 0 && Number.isFinite(workerUnitCost) ? workdays * workerUnitCost : 0;

  const pricedItems = materialBreakdown.filter(r => r.priceAvailable).length
    + propellantBreakdown.filter(r => r.priceAvailable).length
    + (workdays > 0 && laborAvailable ? 1 : 0);
  const totalItems = materialBreakdown.length + propellantBreakdown.length + (workdays > 0 ? 1 : 0);

  const totalCost = materialCost + propellantCost + laborCost;
  let costCompleteness = 'unavailable';
  if (totalItems > 0 && pricedItems > 0) {
    costCompleteness = (missingPrices.length === 0 && laborAvailable && blueprint.dataCompleteness === 'complete')
      ? 'complete'
      : 'partial';
  }

  const payout = Number.isFinite(Number(contractPayout)) && Number(contractPayout) > 0
    ? Number(contractPayout) : null;
  const netProfit = payout !== null && costCompleteness !== 'unavailable' ? payout - totalCost : null;
  const profitPerWorkday = netProfit !== null && workdays > 0 ? netProfit / workdays : null;
  const roi = netProfit !== null && totalCost > 0 ? netProfit / totalCost : null;

  return {
    currency,
    costBasis,
    workerType,
    materialBreakdown,
    propellantBreakdown,
    materialCost,
    propellantCost,
    workdays,
    workerUnitCost: Number.isFinite(workerUnitCost) ? workerUnitCost : null,
    laborCost,
    laborAvailable,
    totalCost,
    missingPrices,
    costCompleteness,
    contractPayout: payout,
    netProfit,
    profitPerWorkday,
    roi,
  };
}

function findResourceProducers(resourceKey, productionBuildings, eco) {
  const resource = eco?.byKey?.get(resourceKey);
  const matches = [];
  for (const building of productionBuildings ?? []) {
    for (const prod of building.production ?? []) {
      const key = eco?.keyForName?.(prod.de) ?? eco?.keyForName?.(prod.en)
        ?? (prod.de === resource?.de || prod.en === resource?.en ? resourceKey : null);
      if (key === resourceKey && positiveNumber(prod.rate) > 0) {
        matches.push({ building, ratePerDay: prod.rate });
      }
    }
  }
  matches.sort((a, b) => b.ratePerDay - a.ratePerDay);
  return matches;
}

export function evaluateLaunchCadence(blueprint, {
  launches = 1,
  periodDays = 365,
} = {}, productionBuildings = [], eco = null, { productivity = 1 } = {}) {
  const nLaunches = positiveNumber(launches);
  const days = positiveNumber(periodDays);
  if (!blueprint || !nLaunches || !days) {
    return {
      launches: nLaunches,
      periodDays: days,
      launchesPerDay: 0,
      propellantDemand: [],
      materialDemand: [],
      workdaysPerDay: 0,
      workersPerShiftEstimate: 0,
    };
  }
  const prodFactor = positiveNumber(productivity) || 1;
  const launchesPerDay = nLaunches / days;

  const buildDemand = (bucket, includeProducers) => Object.entries(bucket ?? {})
    .filter(([, amount]) => positiveNumber(amount) > 0)
    .map(([key, perLaunch]) => {
      const perDay = perLaunch * launchesPerDay;
      const entry = {
        key,
        perLaunch,
        perPeriod: perLaunch * nLaunches,
        perDay,
      };
      if (includeProducers) {
        const producers = findResourceProducers(key, productionBuildings, eco);
        if (producers.length) {
          const best = producers[0];
          const effectiveRate = best.ratePerDay * prodFactor;
          const exactBuildings = effectiveRate > 0 ? perDay / effectiveRate : null;
          const neededBuildings = exactBuildings !== null ? Math.ceil(exactBuildings) : null;
          entry.producer = {
            gameId: best.building.gameId ?? null,
            de: best.building.de,
            en: best.building.en,
            ratePerDay: effectiveRate,
            exactBuildings,
            neededBuildings,
            workersPerShift: neededBuildings !== null ? neededBuildings * (best.building.workers ?? 0) : null,
          };
        } else {
          entry.producer = null;
        }
      }
      return entry;
    });

  const workdaysPerDay = positiveNumber(blueprint.workdays) * launchesPerDay;

  return {
    launches: nLaunches,
    periodDays: days,
    launchesPerDay,
    propellantDemand: buildDemand(blueprint.propellants, true),
    materialDemand: buildDemand(blueprint.materials, true),
    workdaysPerDay,
    // Each building worker produces ~1 workday per day at 100% productivity
    // (across 3 shifts, 1 worker/shift ≈ 1 workday/day in the planner convention).
    workersPerShiftEstimate: workdaysPerDay / prodFactor,
  };
}

export function evaluateLaunchProgram(rows = [], hardwareById = new Map(), eco = null, options = {}) {
  const items = [];
  const totalMaterials = {};
  const totalPropellants = {};
  const missingPrices = new Set();
  let totalLaunches = 0;
  let totalWorkdays = 0;
  let totalMaterialCost = 0;
  let totalPropellantCost = 0;
  let totalLaborCost = 0;
  let totalCost = 0;
  let totalPayout = 0;
  let hasAnyPayout = false;
  let anyPartial = false;
  let anyCompleteOrPartial = false;

  for (const row of rows ?? []) {
    const count = Math.max(0, Math.floor(Number(row?.count) || 0));
    if (!count) continue;
    const blueprint = row.custom
      ? customLaunchBlueprint(row.custom)
      : resolveRocketBlueprint(lookupSpaceHardware(hardwareById, row.rocketId), hardwareById, {
        spacecraftId: row.spacecraftId ?? null,
      });
    if (!blueprint) continue;
    const single = evaluateLaunchCost(blueprint, eco, {
      ...options,
      contractPayout: row.contractPayout ?? null,
    });
    totalLaunches += count;
    totalWorkdays += blueprint.workdays * count;
    for (const [k, v] of Object.entries(blueprint.materials)) {
      totalMaterials[k] = (totalMaterials[k] ?? 0) + v * count;
    }
    for (const [k, v] of Object.entries(blueprint.propellants)) {
      totalPropellants[k] = (totalPropellants[k] ?? 0) + v * count;
    }
    if (single) {
      totalMaterialCost += single.materialCost * count;
      totalPropellantCost += single.propellantCost * count;
      totalLaborCost += single.laborCost * count;
      totalCost += single.totalCost * count;
      for (const mp of single.missingPrices) missingPrices.add(mp);
      if (single.contractPayout !== null) {
        totalPayout += single.contractPayout * count;
        hasAnyPayout = true;
      }
      if (single.costCompleteness === 'partial') anyPartial = true;
      if (single.costCompleteness !== 'unavailable') anyCompleteOrPartial = true;
    }
    items.push({ row, count, blueprint, single });
  }

  const costCompleteness = !anyCompleteOrPartial
    ? 'unavailable'
    : (anyPartial || missingPrices.size > 0 ? 'partial' : 'complete');

  return {
    items,
    totals: {
      launches: totalLaunches,
      materials: totalMaterials,
      propellants: totalPropellants,
      workdays: totalWorkdays,
      materialCost: totalMaterialCost,
      propellantCost: totalPropellantCost,
      laborCost: totalLaborCost,
      totalCost,
      totalPayout: hasAnyPayout ? totalPayout : null,
      netProfit: hasAnyPayout && costCompleteness !== 'unavailable' ? totalPayout - totalCost : null,
      missingPrices: [...missingPrices],
      costCompleteness,
    },
  };
}
