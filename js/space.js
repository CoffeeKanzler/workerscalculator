// Space Program (DLC5) rocket, propellant, launch cadence, and commercial
// space-contract calculations. Pure domain logic; never invents missing prices
// or unextracted game quantities.
import { workerCostForType } from './calc.js?v=63';

export const SPACE_PROPELLANTS = Object.freeze(['kerosene', 'lox', 'udmh', 'n2o4']);

export const PROPELLANT_FAMILIES = Object.freeze({
  r7: Object.freeze(['kerosene', 'lox']),
  proton: Object.freeze(['udmh', 'n2o4']),
});

export const SPACE_MATERIAL_KEYS = Object.freeze([
  'steel', 'aluminium', 'plastics', 'ecomponents', 'mcomponents',
  'eletronics', 'fabric', 'chemicals', 'explosives',
]);

const PROPELLANT_SET = new Set(SPACE_PROPELLANTS);

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function inferPropellantFamily(item) {
  const fuels = Object.keys(item?.fuelCapacities ?? {}).map(k => k.toLowerCase());
  if (fuels.includes('udmh') || fuels.includes('n2o4')) return 'proton';
  if (fuels.includes('kerosene') || fuels.includes('lox')) return 'r7';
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

  return { byId, rockets, parts, spacecraft, contracts };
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
  for (const partId of rocket.rocketParts ?? []) {
    if (!partId) continue;
    partCounts.set(partId, (partCounts.get(partId) ?? 0) + 1);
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
  let workdays = 0;
  let hasAnyCost = false;
  let hasAnyFuel = false;
  const resolvedParts = [];
  const missingPartIds = [];
  let partsMissingCost = 0;

  const ownCost = addCostBucket(materials, rocket.costResources, 1);
  workdays += ownCost.workdays;
  if (ownCost.hasAny) hasAnyCost = true;
  if (addFuelBucket(propellants, rocket.fuelCapacities, 1)) hasAnyFuel = true;

  for (const [partId, count] of partCounts.entries()) {
    const part = hardwareById.get(partId);
    if (!part) {
      missingPartIds.push(partId);
      resolvedParts.push({
        id: partId, count, found: false, de: partId, en: partId,
        spaceRole: null, spaceSize: null, oversize: false, costResources: {},
      });
      continue;
    }
    const added = addCostBucket(materials, part.costResources, count);
    workdays += added.workdays;
    if (added.hasAny) hasAnyCost = true;
    else partsMissingCost += 1;
    if (addFuelBucket(propellants, part.fuelCapacities, count)) hasAnyFuel = true;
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
      costResources: { ...part.costResources },
    });
  }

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
    propellantFamily: inferPropellantFamily({ ...rocket, fuelCapacities: propellants }),
    orbitalLimits: rocket.orbitalLimits ? { ...rocket.orbitalLimits } : null,
    resolvedParts,
    missingPartIds,
    materials,
    propellants,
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
      : resolveRocketBlueprint(hardwareById.get(row.rocketId), hardwareById, {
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
