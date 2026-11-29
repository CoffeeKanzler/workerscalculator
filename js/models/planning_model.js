import { createEvidence } from './evidence.js';

// 2: a vehicleProduction row records `vehicleRef`, the game's own id for the
// vehicle it names. Version 1 stored only `vehicleIndex`, a position in the
// merged pool, which is not an identity: rebuilding the pool from the game
// files reorders it and the row silently described a different vehicle. An
// index is still read for rows written before this, and still written as a
// display cache, but it no longer decides what the row means.
export const PLANNING_MODEL_SCHEMA_VERSION = 2;

// These values are hypothetical or user-controlled.  The application keeps
// compatibility aliases for the old flat state shape, but this list is the
// boundary used by persistence and adapters.
export const PLANNING_KEYS = Object.freeze([
  'currency', 'priceSource', 'decade', 'overrides',
  'plan', 'cities', 'activeCity', 'vanillaOnly',
  'vehicleProduction', 'space', 'train', 'lowtech', 'dataset',
  'tuning', 'buildingOverrides', 'customBuildings', 'advancedBuildingKey',
  'chains', 'activeChain', 'productionScope',
  'historyKey', 'historyCompareKeys', 'historyLogScale',
  'republicView', 'republicRange', 'republicResource', 'republicScope',
  'mapLayers', 'mapBuildingFilter', 'mapPollutionOpacity', 'mapRadiationOpacity',
  'mapMetric', 'mapCategoryVisibility',
  'republicAlertFilter', 'analysisSort', 'analysisSearch', 'priceSort',
]);

const PLANNING_KEY_SET = new Set(PLANNING_KEYS);

const DEFAULT_PLANNING = {
  currency: 'RUB',
  priceSource: 'default',
  decade: 1980,
  overrides: {},
  plan: {
    settings: {
      productivity: 1,
      timeUnit: 'day',
      seasons: true,
      calendarFlow: 1,
      fertilizer: 1,
      currency: 'RUB',
    },
    fields: { small: 0, medium: 0, large: 0, hectares: null },
    rows: [],
  },
  cities: [],
  activeCity: 0,
  vanillaOnly: false,
  vehicleProduction: { productivity: 1, timeUnit: 'year', rows: [] },
  space: {
    mode: 'catalog',
    rocketId: null,
    spacecraftId: null,
    launches: 4,
    periodDays: 365,
    productivity: 1,
    workerType: 'guest',
    costBasis: 'opportunity',
    contractPayout: null,
    custom: {
      name: '',
      propellantFamily: 'r7',
      propellants: { kerosene: 0, lox: 0, udmh: 0, n2o4: 0 },
      materials: {
        steel: 0, aluminium: 0, plastics: 0,
        ecomponents: 0, mcomponents: 0, eletronics: 0, fabric: 0, chemicals: 0,
      },
      workdays: 0,
    },
    program: [],
  },
  train: { cargo: 'Kohle', length: 450, locoName: null, locoCount: 1 },
  lowtech: {
    population: 2500, cities: 1, currentYear: 1930, startYear: 1920,
    researched: 0, researchKeys: null, inputSource: 'auto',
  },
  dataset: 'game',
  tuning: {},
  buildingOverrides: {},
  customBuildings: [],
  advancedBuildingKey: null,
  chains: [{
    name: null, goal: 'steel', amount: 43, imports: [], producerChoice: {},
    includeUtilities: true, qualityTiers: {},
  }],
  activeChain: 0,
  productionScope: 'all',
  historyKey: 'steel',
  historyCompareKeys: [],
  historyLogScale: false,
  republicView: 'actual',
  republicRange: 'all',
  republicResource: null,
  republicScope: null,
  mapLayers: {
    water: true, pollution: true, radiation: false, roads: true, rails: true,
    pedestrian: false, transport: false, buildings: true, construction: true,
    scopes: true, borders: true, outliers: true,
  },
  mapBuildingFilter: '',
  mapPollutionOpacity: 0.68,
  mapRadiationOpacity: 0.72,
  mapMetric: 'category',
  mapCategoryVisibility: {
    living: true, industry: true, services: true, support: true, other: true,
  },
  republicAlertFilter: 'all',
  analysisSort: { col: 'profit', dir: -1 },
  analysisSearch: '',
  priceSort: { col: 'name', dir: 1 },
};

function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function merge(base, override) {
  if (override === undefined) return clone(base);
  if (!base || typeof base !== 'object' || Array.isArray(base)
    || !override || typeof override !== 'object' || Array.isArray(override)) {
    return clone(override);
  }
  const result = clone(base);
  for (const [key, value] of Object.entries(override)) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? merge(result[key], value) : clone(value);
  }
  return result;
}

function pickValues(input = {}) {
  const source = input?.planning && typeof input.planning === 'object'
    ? input.planning : input;
  const values = {};
  for (const key of PLANNING_KEYS) {
    if (Object.hasOwn(source, key)) values[key] = clone(source[key]);
  }
  if (values.chains === undefined && Object.hasOwn(source, 'chain')) {
    values.chains = [{ name: null, ...clone(source.chain) }];
  }
  return values;
}

function observationMetadata(observation) {
  if (!observation || typeof observation !== 'object') return null;
  return {
    identityId: observation.identity?.id ?? observation.id ?? null,
    generation: Number.isInteger(observation.generation) ? observation.generation : 0,
    observedAt: observation.observedAt ?? null,
    gameDate: observation.gameDate ? clone(observation.gameDate) : null,
  };
}

function planEvidence(gameDate = null) {
  return createEvidence({
    source: 'plan',
    observedAt: null,
    gameDate: gameDate ? clone(gameDate) : null,
    completeness: 'complete',
    confidence: 'exact',
    capability: null,
    warning: null,
  });
}

function normalizeEvidence(evidence, gameDate = null) {
  if (!evidence || evidence.source !== 'plan') return planEvidence(gameDate);
  return planEvidence(evidence.gameDate ?? gameDate);
}

export function createPlanningModel(values = {}, {
  seededFrom = undefined,
  evidence = undefined,
  edited = undefined,
  revision = undefined,
  lastObserved = undefined,
} = {}) {
  const input = values?.planning && typeof values.planning === 'object'
    ? values.planning : values;
  const merged = merge(DEFAULT_PLANNING, pickValues(input));
  const sourceSeed = seededFrom !== undefined ? seededFrom : (input.seededFrom ?? null);
  const sourceDate = sourceSeed?.gameDate ?? input.lastObserved?.gameDate ?? null;
  return {
    schemaVersion: PLANNING_MODEL_SCHEMA_VERSION,
    evidence: normalizeEvidence(evidence !== undefined ? evidence : input.evidence, sourceDate),
    seededFrom: sourceSeed ? clone(sourceSeed) : null,
    edited: edited === undefined ? input.edited === true : edited === true,
    revision: Number.isInteger(revision) ? revision
      : (Number.isInteger(input.revision) ? input.revision : 0),
    lastObserved: clone(lastObserved !== undefined ? lastObserved : (input.lastObserved ?? null)),
    ...merged,
  };
}

export function seedPlanningFromObservation(observation, values = {}) {
  const seed = observationMetadata(observation);
  return createPlanningModel(values, {
    seededFrom: seed,
    evidence: planEvidence(seed?.gameDate ?? null),
    edited: false,
    revision: 0,
    lastObserved: seed,
  });
}

export function updatePlanningModel(model, patch = {}) {
  const current = createPlanningModel(model, {
    seededFrom: model?.seededFrom ?? null,
    evidence: model?.evidence,
    edited: model?.edited === true,
    revision: model?.revision ?? 0,
    lastObserved: model?.lastObserved ?? null,
  });
  const changes = typeof patch === 'function' ? patch(clone(current)) : patch;
  return createPlanningModel({ ...current, ...pickValues(changes) }, {
    seededFrom: current.seededFrom,
    evidence: current.evidence,
    edited: true,
    revision: current.revision + 1,
    lastObserved: current.lastObserved,
  });
}

export function refreshPlanningFromObservation(model, observation, nextValues = {}) {
  const current = createPlanningModel(model, {
    seededFrom: model?.seededFrom ?? null,
    evidence: model?.evidence,
    edited: model?.edited === true,
    revision: model?.revision ?? 0,
    lastObserved: model?.lastObserved ?? null,
  });
  const observed = observationMetadata(observation);
  const values = current.edited ? current : { ...current, ...pickValues(nextValues) };
  return createPlanningModel(values, {
    seededFrom: current.seededFrom ?? observed,
    evidence: current.evidence,
    edited: current.edited,
    revision: current.revision,
    lastObserved: observed,
  });
}

// A plan can outlive the save it was first based on.  Keep the hypothetical
// rows and settings, but drop the optional link and copied save-only citizen
// facts when a different republic is loaded.  The next save can be assigned
// explicitly from the city planner.
export function detachPlanningAssignments(model) {
  const current = createPlanningModel(model, {
    seededFrom: model?.seededFrom ?? null,
    evidence: model?.evidence,
    edited: model?.edited === true,
    revision: model?.revision ?? 0,
    lastObserved: model?.lastObserved ?? null,
  });
  const cities = current.cities.map(city => {
    const detached = { ...city };
    delete detached.scopeId;
    delete detached.scopeIds;
    delete detached.scopeNames;
    delete detached.observed;
    detached.source = 'plan';
    return detached;
  });
  return createPlanningModel({ ...current, cities }, {
    seededFrom: current.seededFrom,
    evidence: current.evidence,
    edited: true,
    revision: current.revision + 1,
    lastObserved: current.lastObserved,
  });
}

// Scope ids are array positions in a save, not stable city identities. Keep
// assignments by city name while replacing the observed save and resolve them
// to the new scope ids for the current snapshot.
export function rebindPlanningAssignments(model, previousScopes = [], nextScopes = []) {
  const current = createPlanningModel(model, {
    seededFrom: model?.seededFrom ?? null,
    evidence: model?.evidence,
    edited: model?.edited === true,
    revision: model?.revision ?? 0,
    lastObserved: model?.lastObserved ?? null,
  });
  const previousById = new Map((previousScopes ?? []).map(scope => [scope.id, scope.name]));
  const nextByName = new Map((nextScopes ?? []).map(scope => [
    String(scope.name ?? '').trim().toLocaleLowerCase(), scope.id,
  ]));
  const cities = current.cities.map(city => {
    const oldIds = Array.isArray(city.scopeIds)
      ? city.scopeIds.filter(Number.isInteger)
      : Number.isInteger(city.scopeId) ? [city.scopeId] : [];
    const names = Array.isArray(city.scopeNames) && city.scopeNames.length
      ? city.scopeNames
      : oldIds.map(id => previousById.get(id)).filter(Boolean);
    const ids = [...new Set(names.flatMap(name => {
      const id = nextByName.get(String(name).trim().toLocaleLowerCase());
      return Number.isInteger(id) ? [id] : [];
    }))];
    const rebound = { ...city, scopeNames: [...new Set(names)] };
    if (ids.length) {
      rebound.scopeIds = ids;
      rebound.scopeId = ids[0];
    } else {
      delete rebound.scopeIds;
      delete rebound.scopeId;
    }
    return rebound;
  });
  return createPlanningModel({ ...current, cities }, {
    seededFrom: current.seededFrom,
    evidence: current.evidence,
    edited: current.edited,
    revision: current.revision,
    lastObserved: current.lastObserved,
  });
}

export function planningProjection(model) {
  const current = createPlanningModel(model, {
    seededFrom: model?.seededFrom ?? null,
    evidence: model?.evidence,
    edited: model?.edited === true,
    revision: model?.revision ?? 0,
    lastObserved: model?.lastObserved ?? null,
  });
  return clone({
    schemaVersion: current.schemaVersion,
    evidence: current.evidence,
    seededFrom: current.seededFrom,
    edited: current.edited,
    revision: current.revision,
    lastObserved: current.lastObserved,
    ...pickValues(current),
  });
}

export function isPlanningKey(key) {
  return PLANNING_KEY_SET.has(key);
}

const ARRAY_MUTATORS = new Set([
  'copyWithin', 'fill', 'pop', 'push', 'reverse', 'shift', 'sort', 'splice', 'unshift',
]);

function createPlanningMutationProxy(model, onMutation) {
  const proxyByTarget = new WeakMap();
  const targetByProxy = new WeakMap();
  let batchDepth = 0;
  let batchChanged = false;

  const unwrap = value => targetByProxy.get(value) ?? value;
  const notify = () => {
    if (batchDepth) {
      batchChanged = true;
      return;
    }
    onMutation(model);
  };

  const wrap = target => {
    if (!target || typeof target !== 'object') return target;
    const existing = proxyByTarget.get(target);
    if (existing) return existing;
    const proxy = new Proxy(target, {
      get(current, property, receiver) {
        if (Array.isArray(current) && ARRAY_MUTATORS.has(property)) {
          return (...args) => {
            batchDepth += 1;
            try {
              return Array.prototype[property].apply(receiver, args.map(unwrap));
            } finally {
              batchDepth -= 1;
              if (!batchDepth && batchChanged) {
                batchChanged = false;
                onMutation(model);
              }
            }
          };
        }
        const value = Reflect.get(current, property, receiver);
        // A get trap must return the identical value for a non-configurable,
        // non-writable property, which is what Object.freeze creates. Frozen
        // payloads (evidence, and anything seeded from an observation) reach
        // this trap, so they are handed back unwrapped.
        const descriptor = Reflect.getOwnPropertyDescriptor(current, property);
        if (descriptor && !descriptor.configurable && !descriptor.writable) return value;
        return wrap(value);
      },
      set(current, property, value) {
        const next = unwrap(value);
        if (Object.is(current[property], next)) return true;
        Reflect.set(current, property, next, current);
        notify();
        return true;
      },
      deleteProperty(current, property) {
        if (!Object.hasOwn(current, property)) return true;
        delete current[property];
        notify();
        return true;
      },
    });
    proxyByTarget.set(target, proxy);
    targetByProxy.set(proxy, target);
    return proxy;
  };

  return wrap(model);
}

// The old application surface exposes planning keys at the top level. Keep
// that surface while making the canonical model the only mutable planning
// object. The proxy marks every nested edit, including array mutators, and the
// callback gives the host a chance to schedule persistence.
export function createPlanningCompatibleState(initial = {}, { onMutation = null } = {}) {
  const target = initial;
  let planningProxy;

  const installPlanning = value => {
    const model = createPlanningModel(value);
    planningProxy = createPlanningMutationProxy(model, changed => {
      changed.edited = true;
      changed.revision = (Number.isInteger(changed.revision) ? changed.revision : 0) + 1;
      onMutation?.(changed);
    });
    target.planning = planningProxy;
  };

  installPlanning(target.planning ?? target);

  const state = new Proxy(target, {
    get(current, property, receiver) {
      if (isPlanningKey(property)) return planningProxy[property];
      if (property === 'planning') return planningProxy;
      return Reflect.get(current, property, receiver);
    },
    set(current, property, value, receiver) {
      if (isPlanningKey(property)) {
        planningProxy[property] = value;
        return true;
      }
      if (property === 'planning') {
        // Replacing the whole model is used for loading/importing observed
        // state. The incoming provenance is preserved and is not an edit.
        installPlanning(value);
        return true;
      }
      return Reflect.set(current, property, value, receiver);
    },
  });

  return {
    state,
    replacePlanning: installPlanning,
  };
}

export { DEFAULT_PLANNING };
