#!/usr/bin/env python3
"""Extract economy data straight from the W&R: Soviet Republic game files.

Usage:
    python3 extract_from_gamefiles.py /path/to/media_soviet [--validate]

Reads buildings_types/*.ini (and later: vehicles, localization) and writes
data/game/*.json. With --validate it compares production/consumption rates
against the sheet-derived data/production_buildings.json and reports drift
plus the implied rate→t/day conversion per building.

Known unit semantics (verified against the sheet / game UI):
  - $TYPE_FACTORY: $PRODUCTION/$CONSUMPTION values are t per worker per day
    → t/day = value × WORKERS_NEEDED
  - Mines/fields have their own scaling (richness %); validated per type.
"""
import json
import os
import re
import struct
import sys

# Game string tables: sovietXXX.btf at media_soviet root.
# Format (all big-endian): u32 entryCount, u32 fileSize, u32 blobCharCount,
# then entryCount × (u32 id, u32 charOffset, u16 charLen), then UTF-16-BE blob.
BTF_LANGS = {
    'German': 'de', 'English': 'en', 'Russian': 'ru', 'Czech': 'cs',
    'Slovak': 'sk', 'Polish': 'pl', 'Hungarian': 'hu', 'French': 'fr',
    'Italian': 'it', 'Spanish': 'es', 'PortugueseBrazil': 'pt',
    'Romanian': 'ro', 'Serbian': 'sr', 'Bulgarian': 'bg', 'Turkish': 'tr',
    'Ukrainian': 'uk', 'Japanese': 'ja', 'Korean': 'ko',
    'Chinese': 'zh', 'ChineseTraditional': 'zh-TW',
}


def load_btf(path):
    data = open(path, 'rb').read()
    count = struct.unpack('>I', data[:4])[0]
    blob = data[12 + count * 10:]
    out = {}
    for i in range(count):
        rid, off, ln = struct.unpack('>IIH', data[12 + i * 10:12 + i * 10 + 10])
        out[rid] = blob[off * 2:(off + ln) * 2].decode('utf-16-be', errors='replace')
    return out


def load_localization(media):
    tables = {}
    for name, code in BTF_LANGS.items():
        p = os.path.join(media, f'soviet{name}.btf')
        if os.path.isfile(p):
            tables[code] = load_btf(p)
    return tables

ECON_TOKENS = {
    'NAME', 'NAME_STR', 'WORKERS_NEEDED', 'PROFESORS_NEEDED', 'PRODUCTION', 'CONSUMPTION',
    'CONSUMPTION_PER_SECOND', 'CITIZEN_ABLE_SERVE', 'QUALITY_OF_LIVING',
    'ATTRACTIVE_SCORE', 'STORAGE', 'COST_RESOURCE', 'WASTE_CONSUMPTION',
    'MENU_SFX',
    'CONSUMPTION_INCREASE_ACCORDING_YEAR', 'PRODUCTION_DECREASE_ACCORDING_YEAR',
    'ELETRIC_CONSUMPTION_LIGHTING_WORKER_FACTOR',
    'ELETRIC_CONSUMPTION_LIVING_WORKER_FACTOR',
    'ELETRIC_CONSUMPTION_HEATING_WORKER_FACTOR',
}

# Exact implementation of BuildingResourceCostAuto. The game derives these
# construction quantities from the bounding boxes of the model nodes selected
# by each construction phase; the multipliers below are the game's own
# resource coefficients. Keeping the calculation here means DLC buildings that
# only use $COST_RESOURCE_AUTO no longer lose their complete construction bill
# during extraction.
AUTO_COST_FIELDS = (
    'workers', 'concrete', 'gravel', 'asphalt', 'bricks', 'boards', 'steel',
    'mcomponents', 'ecomponents', 'prefabpanels',
)
AUTO_COST_RULES = {
    # ground, walls, volume, followed by AUTO_COST_FIELDS coefficients
    'ground': (1, 0, .08, 150, 13, 10, 0, 0, 0, 0, 0, 0, 0),
    'ground_asphalt': (1, 0, .08, 150, 13, 10, 8, 0, 0, 0, 0, 0, 0),
    'wall_concrete': (0, 1, .3, 100, 22, 0, 0, 0, 0, 5, 0, 0, 0),
    'wall_panels': (0, 1, .3, 65, 0, 0, 0, 0, 0, 1, 0, 0, 10),
    'wall_brick': (0, 1, .3, 140, 0, 0, 0, 12, 4, 1.5, 0, 0, 0),
    'wall_steel': (0, 1, .3, 90, 0, 0, 0, 0, 0, 8, 0, 0, 0),
    'wall_wood': (0, 1, .3, 90, 0, 0, 0, 0, 10, 0, 0, 0, 0),
    'tech_steel': (0, .25, .8, 170, 0, 0, 0, 0, 0, 6, 1.25, 0, 0),
    'techelectro_steel': (0, .25, .8, 190, 0, 0, 0, 0, 0, 5, .85, .55, 0),
    'electro_steel': (0, .25, .8, 170, 0, 0, 0, 0, 0, 6, 0, 1.25, 0),
    'roof_woodbrick': (1, 0, .05, 87, 0, 0, 0, 2, 10, 0, 0, 0, 0),
    'roof_steel': (1, 0, .05, 95, 0, 0, 0, 0, 0, 7, 0, 0, 0),
    'roof_woodsteel': (1, 0, .05, 85, 0, 0, 0, 0, 5, 3, 0, 0, 0),
}

TYPE_RE = re.compile(r'^\$(TYPE_[A-Z_]+|SUBTYPE_[A-Z_]+|CIVIL_BUILDING)\b')


def load_building_boxes(path):
    """Read the game's building.bbox node extents."""
    try:
        data = open(path, 'rb').read()
    except OSError:
        return {}
    if len(data) < 4:
        return {}
    count = struct.unpack_from('<I', data)[0]
    if len(data) != 4 + count * 540:
        return {}
    boxes = {}
    offset = 4
    for _ in range(count):
        name, _, xmin, ymin, zmin, xmax, ymax, zmax = struct.unpack_from(
            '<512sIffffff', data, offset)
        offset += 540
        name = name.split(b'\0', 1)[0].decode('ascii', errors='replace')
        boxes[name] = (xmax - xmin, ymax - ymin, zmax - zmin)
    return boxes


def auto_construction_resources(text, bbox_path):
    """Evaluate $COST_RESOURCE_AUTO exactly from an INI and its node boxes."""
    boxes = load_building_boxes(bbox_path)
    resources = {}
    nodes = set()
    autos = {}

    def flush():
        for cost_type, multiplier in autos.items():
            rule = AUTO_COST_RULES.get(cost_type)
            if not rule:
                continue
            volume = ground = walls = 0.0
            for node in nodes:
                if node not in boxes:
                    continue
                x, y, z = boxes[node]
                volume += x * y * z
                ground += x * z
                walls += 2 * (x + z) * y
            ground /= 300.0
            walls /= 300.0
            volume /= 3000.0
            factor = (ground * rule[0] + walls * rule[1] + volume * rule[2]) * multiplier * .5
            for field, coefficient in zip(AUTO_COST_FIELDS, rule[3:]):
                amount = factor * coefficient
                if amount > 0:
                    resources[field] = resources.get(field, 0.0) + amount

    for raw in text.splitlines():
        parts = raw.strip().split()
        if not parts:
            continue
        key, args = parts[0], parts[1:]
        try:
            if key == '$COST_WORK':
                flush()
                nodes, autos = set(), {}
            elif key == '$COST_WORK_BUILDING_NODE' and args:
                nodes.add(args[0])
            elif key == '$COST_WORK_BUILDING_ALL':
                nodes.update(boxes)
            elif key == '$COST_WORK_BUILDING_KEYWORD' and args:
                prefix = args[0].removeprefix('$')
                nodes.update(name for name in boxes if prefix == 'all' or name.startswith(prefix))
            elif key == '$COST_RESOURCE_AUTO' and len(args) >= 2:
                autos[args[0]] = float(args[1].lstrip(','))
        except ValueError:
            continue
    flush()
    return resources


def parse_building(path, ident=None, keep_all=False):
    b = {
        'id': ident or os.path.splitext(os.path.basename(path))[0],
        'nameId': None, 'types': [], 'workers': 0, 'professors': 0,
        'production': {}, 'consumption': {}, 'consumptionPerSecond': {}, 'livingSpace': 0,
        'citizenAbleServe': 0, 'qualityOfLiving': None, 'attractiveScore': None,
        'storages': {},
        'constructionResources': {},
        'electricWorkerFactors': {},  # 'lighting'|'living'|'heating' -> factor
    }
    try:
        text = open(path, encoding='utf-8', errors='replace').read()
    except OSError:
        return None
    b['constructionResources'].update(auto_construction_resources(
        text, os.path.splitext(path)[0] + '.bbox' if os.path.basename(path) != 'building.ini'
        else os.path.join(os.path.dirname(path), 'building.bbox')))
    for raw in text.splitlines():
        line = raw.strip()
        if not line.startswith('$'):
            continue
        m = TYPE_RE.match(line)
        if m:
            b['types'].append(m.group(1))
            continue
        parts = line[1:].split()
        key, args = parts[0], parts[1:]
        if key not in ECON_TOKENS:
            continue
        try:
            if key == 'NAME_STR' and args:
                b['nameStr'] = ' '.join(args).strip('"')
            elif key == 'MENU_SFX' and args:
                b['menuSfx'] = args[0]
            elif key == 'NAME' and args:
                b['nameId'] = int(args[0])
            elif key == 'WORKERS_NEEDED':
                b['workers'] = float(args[0])
            elif key == 'PROFESORS_NEEDED':
                b['professors'] = float(args[0])
            elif key == 'PRODUCTION':
                b['production'][args[0]] = float(args[1])
            elif key == 'CONSUMPTION':
                b['consumption'][args[0]] = float(args[1])
            elif key == 'CONSUMPTION_PER_SECOND':
                b['consumptionPerSecond'][args[0]] = float(args[1])
            elif key == 'CONSUMPTION_INCREASE_ACCORDING_YEAR' and len(args) >= 3:
                b['consumptionIncreaseAccordingYear'] = {
                    'startYear': float(args[0]),
                    'yearSpan': float(args[1]),
                    'maximumFactor': float(args[2]),
                }
            elif key == 'PRODUCTION_DECREASE_ACCORDING_YEAR' and len(args) >= 3:
                b['productionDecreaseAccordingYear'] = {
                    'startYear': float(args[0]),
                    'yearSpan': float(args[1]),
                    'minimumFactor': float(args[2]),
                }
            elif key == 'CITIZEN_ABLE_SERVE':
                b['citizenAbleServe'] = float(args[0])
            elif key == 'QUALITY_OF_LIVING':
                b['qualityOfLiving'] = float(args[0])
            elif key == 'ATTRACTIVE_SCORE':
                b['attractiveScore'] = float(args[0])
            elif key == 'STORAGE' and len(args) >= 2:
                b['storages'][args[0]] = b['storages'].get(args[0], 0) + float(args[1])
                if args[0] == 'RESOURCE_TRANSPORT_PASSANGER':
                    b['livingSpace'] += float(args[1])
            elif key == 'COST_RESOURCE' and len(args) >= 2:
                b['constructionResources'][args[0]] = \
                    b['constructionResources'].get(args[0], 0) + float(args[1])
            elif key.startswith('ELETRIC_CONSUMPTION_') and key.endswith('_WORKER_FACTOR') and args:
                kind = key[len('ELETRIC_CONSUMPTION_'):-len('_WORKER_FACTOR')].lower()
                b['electricWorkerFactors'][kind] = float(args[0])
        except (ValueError, IndexError):
            pass
    # keep only buildings with economic relevance
    if not keep_all and not (b['workers'] or b['production'] or b['consumption']
            or b['livingSpace'] or b['citizenAbleServe']):
        return None
    return b


def attach_names(items, localization):
    """Attach localized names, falling back to a literal $NAME_STR."""
    for item in items:
        name_id = item.get('nameId')
        if name_id is not None:
            item['de'] = localization.get('de', {}).get(name_id)
            item['en'] = localization.get('en', {}).get(name_id)
        elif item.get('nameStr'):
            item['de'] = item['nameStr']
            item['en'] = item['nameStr']


def extract_buildings(media, keep_all=True):
    """Every building the game defines, base and DLC.

    keep_all is on because this dataset identifies what a save contains, not
    what can be planned: planning reads production_buildings.json. Dropping
    buildings without workers or production left pedestrian tunnel entries,
    cableway poles, water and sewage switches and storage-only DLC buildings
    with no definition at all, so a save full of them reported hundreds of
    unmatched buildings it could perfectly well have named. The projection
    already counts a matched building with no production as infrastructure.
    """
    root = os.path.join(media, 'buildings_types')
    out = []
    for fn in sorted(os.listdir(root)):
        if fn.endswith('.ini'):
            b = parse_building(os.path.join(root, fn), keep_all=keep_all)
            if b:
                out.append(b)
    # DLC / CWC buildings live in <dlc>/buildings/<name>/building.ini with $NAME_STR
    for dlc in sorted(os.listdir(media)):
        broot = os.path.join(media, dlc, 'buildings')
        if not os.path.isdir(broot):
            continue
        for sub in sorted(os.listdir(broot)):
            ini = os.path.join(broot, sub, 'building.ini')
            if os.path.isfile(ini):
                b = parse_building(ini, ident=f'{dlc}/{sub}', keep_all=keep_all)
                if b:
                    b['dlc'] = dlc
                    out.append(b)
    return out


def validate(buildings, repo_root):
    """Compare game rates against sheet-derived production data, matched by
    German name, and report the implied multiplier sheet_t_per_day / game_rate."""
    sheet = json.load(open(os.path.join(repo_root, 'data', 'production_buildings.json')))
    res = json.load(open(os.path.join(repo_root, 'data', 'resources.json')))['resources']
    de2key = {r['de']: r['key'] for r in res}

    by_de = {}
    for g in buildings:
        if g.get('de'):
            by_de.setdefault(g['de'].lower(), g)

    print(f'{"sheet building":42s} {"game building":28s} {"resource":12s} '
          f'{"sheet t/d":>9s} {"rate":>8s} {"mult":>7s} {"≈workers?":>9s}')
    matched, unmatched = 0, []
    for s in sheet:
        # strip sheet-only suffixes like ' Early'
        base = re.sub(r'\s+(early|groß|klein)\s*$', '', s['de'], flags=re.I).lower()
        g = by_de.get(s['de'].lower()) or by_de.get(base)
        if not g or not g['production']:
            unmatched.append(s['de'])
            continue
        for p in s['production']:
            key = de2key.get(p['de'])
            if not key or key not in g['production']:
                continue
            rate = g['production'][key]
            mult = p['rate'] / rate if rate else 0
            approx = 'yes' if s['workers'] and abs(mult - s['workers']) / s['workers'] < 0.05 else ''
            print(f'{s["de"][:41]:42s} {g["id"][:27]:28s} {key:12s} '
                  f'{p["rate"]:9.2f} {rate:8.3f} {mult:7.1f} {approx:>9s}')
            matched += 1
    print(f'\nmatched {matched} production lines; unmatched sheet buildings: {len(unmatched)}')
    print('  ' + ', '.join(unmatched[:25]) + (' …' if len(unmatched) > 25 else ''))


VEHICLE_DIRS = ['vehicles', 'trains', 'airplanes', 'helicopters', 'ships']

VEHICLE_SCALARS = {
    'NAME': ('nameId', int), 'DESCRIPTION': ('descriptionId', int),
    'COST_RUB': ('costRUB', float), 'COST_USD': ('costUSD', float),
    'MOVEMENT_SPEED': ('speed', float), 'MOVEMENT_POWER_KW': ('powerKW', float),
    'MOVEMENT_EMPTY_WEIGHT': ('emptyWeight', float),
    'MOVEMENT_CONSPUMPTION': ('consumption', float),
    'RESOURCE_CAPACITY': ('capacity', float),
    'LIFESPAN': ('lifespanYears', float),
    'COUNTRY': ('countryId', int),
}


def bbox_length(vdir):
    """Vehicle length in meters from bbox.bin (6 big/little-endian floats:
    min XYZ, max XYZ; the z extent is the length). Validated against the
    sheet's lengths (e.g. box270 -> 15.04 m vs 15 m)."""
    p = os.path.join(vdir, 'bbox.bin')
    if not os.path.isfile(p):
        return None
    data = open(p, 'rb').read()
    if len(data) < 24:
        return None
    f = struct.unpack('<6f', data[:24])
    return round(abs(f[5] - f[2]), 2)


SPACE_ROLE_TOKENS = {
    'SPACE_ROCKET': ('rocket', 'small'),
    'SPACE_ROCKET_BIG': ('rocket', 'big'),
    'SPACE_ROCKETPART': ('rocket-part', 'small'),
    'SPACE_ROCKETPART_BIG': ('rocket-part', 'big'),
    'SPACE_SHIP': ('spacecraft', 'small'),
    'SPACE_SHIP_BIG': ('spacecraft', 'big'),
}


def parse_vehicle(path, category):
    v = {'id': os.path.basename(os.path.dirname(path)), 'category': category,
         'trainSet': [], 'lifespanYears': 0.0}
    electric_trigger = False
    horse_rows = []
    single_horse_power = 0.0
    road_recipe_malformed = False
    rocket_parts = []
    rocket_part_nodes = []
    allowed_resources = []
    cost_resources = {}
    fuel_capacities = {}
    limits = {}
    length = bbox_length(os.path.dirname(path))
    if length:
        v['length'] = length
    try:
        text = open(path, encoding='utf-8', errors='replace').read()
    except OSError:
        return None
    for raw in text.splitlines():
        line = raw.split('//', 1)[0].strip().lstrip('\ufeff')
        if line.startswith('--'):
            continue
        if not line.startswith('$'):
            continue
        parts = line[1:].split()
        key, args = parts[0], parts[1:]
        try:
            if key in VEHICLE_SCALARS and args:
                field, conv = VEHICLE_SCALARS[key]
                v[field] = conv(float(args[0])) if conv is int else conv(args[0])
            elif key == 'NAME_STR' and args:
                # DLC vehicle packs ship a literal name instead of a $NAME id.
                # Without this every DLC vehicle stayed nameless, and the site
                # drops a game vehicle it cannot name (rawVehicleDisplayName).
                v['nameStr'] = ' '.join(args).strip('"')
            elif key == 'TYPE' and args:
                v['type'] = args[0]
            elif key in SPACE_ROLE_TOKENS:
                v['spaceRole'], v['spaceSize'] = SPACE_ROLE_TOKENS[key]
            elif key == 'SPACE_SHIP_REENTRY':
                v['spaceReentry'] = True
            elif key == 'SPACE_CARGO_EAST':
                v['spaceCargo'] = 'east'
            elif key == 'SPACE_CARGO_WEST':
                v['spaceCargo'] = 'west'
            elif key in ('ROCKET_PART', 'ROCKET_PART_SCALE') and args:
                rocket_parts.append(args[0])
                rocket_part_nodes.append(args[0])
            elif key in ('ROCKET_PART_NODE_INDEX', 'ROCKET_PART_NODE_INDEX_SCALE') and args:
                # Multi-node rocket parts repeat the same physical part with
                # node indices 0, 1, 2... Manufacturing/BOM counts only
                # nodeIdx <= 0 (SOVIET64.exe 0x140314e91), while rocket fuel
                # aggregation sums every part node (0x140415e50).
                node_idx = int(float(args[1])) if len(args) >= 2 else 0
                if node_idx <= 0:
                    rocket_parts.append(args[0])
                rocket_part_nodes.append(args[0])
            elif key in ('FUEL_CAPACITY', 'FUEL_CAPACITY_NOSUPPLY') and args:
                if len(args) >= 2:
                    try:
                        fuel_capacities[args[0]] = fuel_capacities.get(args[0], 0.0) + float(args[1])
                    except ValueError:
                        v['fuelCapacity'] = float(args[0])
                else:
                    v['fuelCapacity'] = float(args[0])
            elif key == 'FUEL_CONSUMPTION_PER_SECOND' and args:
                v['fuelConsumptionPerSecond'] = float(args[0])
            elif key == 'LIMIT_MAX_HEIGHT' and args:
                limits['maxHeight'] = float(args[0])
            elif key == 'LIMIT_INCLINATION' and args:
                limits['inclination'] = [float(x) for x in args]
            elif key == 'LIMIT_ASCENDING_NODE' and args:
                limits['ascendingNode'] = [float(x) for x in args]
            elif key == 'OVERSIZE':
                v['oversize'] = True
            elif key == 'PURCHASE_EXCLUDE':
                v['purchaseExclude'] = True
            elif key == 'RESOURCE_ALLOW_ONLY' and args:
                allowed_resources.append(args[0])
            elif key == 'COST_RESOURCE' and len(args) >= 2:
                cost_resources[args[0]] = cost_resources.get(args[0], 0.0) + float(args[1])
            elif key == 'HORSE':
                if len(args) < 4:
                    road_recipe_malformed = True
                else:
                    try:
                        coordinates = [float(value) for value in args[:3]]
                        if not all(value == value and abs(value) != float('inf')
                                   for value in coordinates):
                            raise ValueError
                        horse_rows.append(args[3])
                    except ValueError:
                        road_recipe_malformed = True
            elif key == 'SINGLE_HORSE_POWER':
                if not args:
                    road_recipe_malformed = True
                else:
                    try:
                        value = float(args[0])
                        if not (value == value and abs(value) != float('inf')):
                            raise ValueError
                        single_horse_power = value
                    except ValueError:
                        road_recipe_malformed = True
            elif key == 'RESOURCE_TRANSPORT_TYPE' and args:
                v['transportType'] = args[0]
            elif key == 'AVAILABLE' and len(args) >= 2:
                v['from'] = int(float(args[0]))
                v['to'] = int(float(args[1]))
            elif key in ('PARTICLE_MOVEMENT', 'PARTICLE_MOVEMENT_JOINT') and args:
                electric_trigger = electric_trigger or args[0] == 'train_eletric'
            elif key == 'TRAINSET' and args:
                v['trainSet'].append(args[0])
            elif key.startswith('TRAINGROUP_'):
                v['trainGroup'] = key[len('TRAINGROUP_'):].lower()
                electric_trigger = electric_trigger or key == 'TRAINGROUP_METRO'
        except (ValueError, IndexError):
            pass
    if not v['trainSet']:
        del v['trainSet']
    if rocket_parts:
        v['rocketParts'] = rocket_parts
    if rocket_part_nodes:
        v['_rocketPartNodes'] = rocket_part_nodes
    if allowed_resources:
        v['allowedResources'] = allowed_resources
    if cost_resources:
        v['costResources'] = cost_resources
    if fuel_capacities:
        v['fuelCapacities'] = fuel_capacities
    if limits:
        v['orbitalLimits'] = limits
    if v.get('type') in {
            'VEHICLETYPE_RAIL_LOCOMOTIVE', 'VEHICLETYPE_RAIL_SERVICE',
            'VEHICLETYPE_SHIP'}:
        v['electric'] = electric_trigger
    if v.get('type') == 'VEHICLETYPE_ROAD' and not road_recipe_malformed:
        if any(model_key != 'single' for model_key in horse_rows):
            v['roadRecipeBranch'] = 'horse-team'
        elif single_horse_power > 0:
            v['roadRecipeBranch'] = 'single-horse'
            v['singleHorsePower'] = single_horse_power
        else:
            v['roadRecipeBranch'] = 'ordinary'
    return v if ('type' in v or 'spaceRole' in v or 'spaceCargo' in v) else None


def is_space_hardware(vehicle):
    return bool(vehicle.get('spaceRole') or vehicle.get('spaceCargo'))


def load_vehicle_research_unlocks(media):
    """Map lowercased $UNLOCK_VEHICLE_IDENT tokens -> research key."""
    path = os.path.join(media, 'research', 'research.ini')
    if not os.path.isfile(path):
        return {}
    unlocks = {}
    current = None
    with open(path, encoding='utf-8', errors='replace') as fh:
        for raw in fh:
            line = raw.split('//', 1)[0].strip().lstrip('\ufeff')
            if not line.startswith('$'):
                continue
            parts = line[1:].split()
            if not parts:
                continue
            if parts[0] == 'RESEARCH' and len(parts) >= 2:
                current = parts[1]
            elif parts[0] == 'UNLOCK_VEHICLE_IDENT' and len(parts) >= 2 and current:
                unlocks[parts[1].lower()] = current
    return unlocks


def enrich_space_hardware(space_items, media=None):
    """Attach research unlocks and game-exact aggregated rocket fuelCapacity."""
    unlocks = load_vehicle_research_unlocks(media) if media else {}
    by_key = {}
    for item in space_items:
        ident = item.get('id')
        if not ident:
            continue
        by_key[ident.lower()] = item
        dlc = item.get('dlc')
        if dlc:
            by_key[f'{dlc}_{ident}'.lower()] = item

    for item in space_items:
        ident = item.get('id', '')
        dlc = item.get('dlc')
        candidates = [f'{dlc}_{ident}'.lower(), ident.lower()] if dlc else [ident.lower()]
        for cand in candidates:
            if cand in unlocks:
                item['unlockedBy'] = unlocks[cand]
                break

        nodes = item.pop('_rocketPartNodes', None)
        if item.get('spaceRole') == 'rocket' and 'fuelCapacity' not in item and nodes:
            # SOVIET64.exe 0x140415e50 sums part.fuelCapacity over every
            # rocket-part node entry (SPACE_ROCKETPART / SPACE_ROCKETPART_BIG),
            # excluding SPACE_SHIP payloads.
            total_fuel = 0.0
            for ref in nodes:
                part = by_key.get(ref.lower())
                if part and part.get('spaceRole') == 'rocket-part':
                    total_fuel += float(part.get('fuelCapacity', 0.0) or 0.0)
            if total_fuel > 0:
                item['fuelCapacity'] = round(total_fuel, 4)
    return space_items


def split_space_hardware(vehicles):
    regular, space = [], []
    for vehicle in vehicles:
        if is_space_hardware(vehicle):
            space.append(vehicle)
        else:
            vehicle.pop('_rocketPartNodes', None)
            regular.append(vehicle)
    return regular, space


def extract_vehicles(media):
    out = []
    roots = [(d, os.path.join(media, d)) for d in VEHICLE_DIRS]
    # DLC vehicle folders: <dlc>/vehicles/<name>/script.ini
    for dlc in sorted(os.listdir(media)):
        vroot = os.path.join(media, dlc, 'vehicles')
        if os.path.isdir(vroot):
            roots.append((f'{dlc}/vehicles', vroot))
    for cat, root in roots:
        if not os.path.isdir(root):
            continue
        for sub in sorted(os.listdir(root)):
            script = os.path.join(root, sub, 'script.ini')
            if os.path.isfile(script):
                v = parse_vehicle(script, cat)
                if v:
                    if '/' in cat:
                        v['dlc'] = cat.split('/')[0]
                    out.append(v)
    return out


# resource key -> building group (sheet group names), for buildings without a sheet match
GROUP_BY_RESOURCE = {
    'eletric': ('Strom', 'Electricity'),
    'heat': ('Heizwerk', 'Heating plant'),
    'water': ('Wasser & Abwasser', 'Water & Wastewater'),
    'usagewater': ('Wasser & Abwasser', 'Water & Wastewater'),
    'plants': ('Lebensmittel/Alkohol/Pflanzen', 'Food/Alcohol/Plants'),
    'food': ('Lebensmittel/Alkohol/Pflanzen', 'Food/Alcohol/Plants'),
    'alcohol': ('Lebensmittel/Alkohol/Pflanzen', 'Food/Alcohol/Plants'),
    'meat': ('Lebensmittel/Alkohol/Pflanzen', 'Food/Alcohol/Plants'),
    'livestock': ('Lebensmittel/Alkohol/Pflanzen', 'Food/Alcohol/Plants'),
    'fertiliser': ('Lebensmittel/Alkohol/Pflanzen', 'Food/Alcohol/Plants'),
    'fertiliser_liquid': ('Lebensmittel/Alkohol/Pflanzen', 'Food/Alcohol/Plants'),
    'gravel': ('Bauindustrie', 'Construction industry'),
    'rawgravel': ('Bauindustrie', 'Construction industry'),
    'cement': ('Bauindustrie', 'Construction industry'),
    'concrete': ('Bauindustrie', 'Construction industry'),
    'asphalt': ('Bauindustrie', 'Construction industry'),
    'bricks': ('Bauindustrie', 'Construction industry'),
    'boards': ('Bauindustrie', 'Construction industry'),
    'wood': ('Bauindustrie', 'Construction industry'),
    'prefabpanels': ('Bauindustrie', 'Construction industry'),
    'rawcoal': ('Fossile Brennstoffe', 'Fossil fuels'),
    'coal': ('Fossile Brennstoffe', 'Fossil fuels'),
    'oil': ('Fossile Brennstoffe', 'Fossil fuels'),
    'fuel': ('Fossile Brennstoffe', 'Fossil fuels'),
    'bitumen': ('Fossile Brennstoffe', 'Fossil fuels'),
    'chemicals': ('Fossile Brennstoffe', 'Fossil fuels'),
    'plastics': ('Fossile Brennstoffe', 'Fossil fuels'),
    'rawiron': ('Metallurgie', 'metallurgy'),
    'iron': ('Metallurgie', 'metallurgy'),
    'steel': ('Metallurgie', 'metallurgy'),
    'rawbauxite': ('Metallurgie', 'metallurgy'),
    'bauxite': ('Metallurgie', 'metallurgy'),
    'alumina': ('Metallurgie', 'metallurgy'),
    'aluminium': ('Metallurgie', 'metallurgy'),
}
ADVANCED = ('Fortschrittliche Industrie', 'Advanced Industry')
SPACE = ('Weltraumindustrie', 'Space industry')
WORKSHOPS = ('Werkstätten', 'Workshops')
MISC = ('Sonstiges', 'Miscellaneous')
for k in ('uranium', 'yellowcake', 'uf6', 'nuclearfuel', 'nuclearfuelburned',
          'ecomponents', 'mcomponents', 'eletronics', 'explosives', 'fabric',
          'clothes', 'vehicles'):
    GROUP_BY_RESOURCE[k] = ADVANCED
for k in ('kerosene', 'lox', 'udmh', 'n2o4'):
    GROUP_BY_RESOURCE[k] = SPACE

# game construction-resource key -> app material field
CONSTRUCTION_MAP = {
    'workers': 'workdays', 'gravel': 'gravel', 'bricks': 'bricks', 'steel': 'steel',
    'concrete': 'concrete', 'asphalt': 'asphalt', 'boards': 'boards',
    'prefabpanels': 'panels', 'ecomponents': 'ecomponents', 'mcomponents': 'mcomponents',
}

EXTRA_FIELDS = ['power', 'maxKW', 'water', 'hotwater', 'wastePerWorker', 'workdays',
                'gravel', 'bricks', 'steel', 'concrete', 'asphalt', 'boards', 'panels',
                'ecomponents', 'mcomponents']


def build_dataset(buildings, repo_root, loc):
    """Merge game rates with sheet-measured extras into the app's
    production_buildings.json shape -> data/game/production_buildings.json."""
    sheet = json.load(open(os.path.join(repo_root, 'data', 'production_buildings.json')))
    res = json.load(open(os.path.join(repo_root, 'data', 'resources.json')))['resources']
    bykey = {r['key']: r for r in res}
    de2key = {r['de']: r['key'] for r in res}

    # index sheet rows for extras lookup: exact name, then normalized token set
    # (handles "Kleines Heizwerk" vs "Heizwerk (klein)" word-order/inflection)
    SPELLING = {'kohlenerz': 'kohleerz', 'kunstoff': 'kunststoff',
                'herstellung': '', 'von': '', 'kernbrennstoff': 'kernbrennstofffabrik'}

    # sheet rows whose names can't be derived from the game name
    GAMEID_ALIASES = {
        'heating_plant_big': 'Kleine Wasseraufbereitung',  # sheet data-entry bug: big heating plant row is mislabeled
        'cement_plant': 'Zementwerk klein',
        'cwc/CementPlant': 'Zementwerk groß',
        'cwc/chemical_plant_big': 'Chemieanlage groß',
        'dlc5/refinery': 'Ölraffinerie',
    }

    def norm(name):
        name = name.lower().replace('kunstoff', 'kunststoff')
        tokens = re.sub(r'[(),/-]', ' ', name).split()
        out = set()
        for tk in tokens:
            tk = SPELLING.get(tk, tk)
            tk = re.sub(r'(es|er|en|e|s)$', '', tk) if len(tk) > 4 else tk
            if tk:
                out.add(tk)
        return frozenset(out)

    sheet_by_name, sheet_by_norm = {}, {}
    for s in sheet:
        sheet_by_name.setdefault(s['de'].lower(), []).append(s)
        sheet_by_norm.setdefault(norm(s['de']), []).append(s)

    # Per-group average per-worker rate (from sheet-measured buildings only),
    # for estimating extras on buildings with no sheet match at all: no game
    # file exposes water/waste for ordinary production buildings (checked —
    # only incinerators declare $WASTE_CONSUMPTION, and that's an input mix
    # ratio, not per-worker output), so a same-category average is the best
    # available fallback, clearly flagged as an estimate rather than measured.
    PER_WORKER_FIELDS = ['power', 'maxKW', 'water', 'hotwater', 'workdays',
                         'gravel', 'bricks', 'steel', 'concrete', 'asphalt',
                         'boards', 'panels', 'ecomponents', 'mcomponents']
    group_totals = {}
    for s in sheet:
        if not s.get('workers'):
            continue
        gname = s['group']['de']
        acc = group_totals.setdefault(gname, {f: [0.0, 0] for f in PER_WORKER_FIELDS + ['wastePerWorker']})
        for f in PER_WORKER_FIELDS:
            acc[f][0] += (s.get(f, 0) or 0) / s['workers']
            acc[f][1] += 1
        acc['wastePerWorker'][0] += s.get('wastePerWorker', 0) or 0
        acc['wastePerWorker'][1] += 1
    group_avg_per_worker = {
        gname: {f: (total / n if n else 0) for f, (total, n) in fields.items()}
        for gname, fields in group_totals.items()
    }

    def sheet_match(g, name):
        """Returns (sheet_row, scale). scale is 1.0 for an exact worker-count
        match; otherwise the candidate is a different capacity tier of the
        same building (e.g. a DLC variant with fewer workers) sharing the
        sheet's per-instance name, so its construction cost/utility totals
        are scaled by worker ratio rather than copied as-is (a smaller-tier
        variant needs proportionally less material/power/water, not the same
        amount the sheet measured for the bigger one)."""
        alias = GAMEID_ALIASES.get(g['id'])
        cands = (sheet_by_name.get(alias.lower(), []) if alias
                 else sheet_by_name.get(name.lower()) or sheet_by_norm.get(norm(name)) or [])
        for s in cands:
            if s['workers'] == g['workers']:
                return s, 1.0
        # The sheet tags lower-tier/DLC variants "X Early" (e.g. "Kohlemine
        # Early"), but the game's own localized name usually has no such
        # suffix — try that convention for an exact-worker real measurement
        # before falling back to scaling a different tier's numbers.
        early_cands = sheet_by_norm.get(norm(name) | {'early'}, [])
        for s in early_cands:
            if s['workers'] == g['workers']:
                return s, 1.0
        if cands:
            s = cands[0]
            return s, (g['workers'] / s['workers'] if s['workers'] else 1.0)
        return None, 1.0

    out, seen = [], {}
    for g in buildings:
        # The vanilla construction office unfortunately shares the repair-office
        # flag, but it is not a vehicle/horse workshop for the planner.
        is_workshop = ('TYPE_REPAIR_OFFICE' in g.get('types', [])
                       and g.get('id') != 'repair_service_office')
        if not is_workshop and not (g['production'] or g['consumption']):
            continue
        if not g.get('de') and not g.get('nameStr'):
            continue
        # farms produce via attached fields; their ini rate is not per-worker.
        # The app has a dedicated field/hectare calculator instead.
        if 'TYPE_FARM' in g['types'] or (not g['workers'] and sum(g['production'].values()) < 0.1):
            continue
        NAME_OVERRIDES = {
            'cwc/CementPlant': ('Zementwerk groß', 'Cement plant large'),
            'cwc/chemical_plant_big': ('Chemieanlage groß', 'Chemical plant large'),
            'dlc5/refinery': ('Ölraffinerie (Kerosin)', 'Oil refinery (Kerosene)'),
        }
        name_de = g.get('de') or g['nameStr']
        name_en = g.get('en') or g.get('nameStr') or name_de
        if g['id'] in NAME_OVERRIDES:
            name_de, name_en = NAME_OVERRIDES[g['id']]
        s, scale = sheet_match(g, name_de)

        # dedupe: visual variants (_v2/_v3) share name+stats -> keep first;
        # same name but different stats -> qualify with worker count
        sig = (name_de, g['workers'], tuple(sorted(g['production'].items())),
               tuple(sorted(g['consumption'].items())))
        if sig in seen:
            continue
        seen[sig] = True
        collision = any(k[0] == name_de and k != sig for k in seen)
        if collision:
            # Spelled out rather than pictured: the worker emoji has no glyph
            # in the shipped font stack and rendered as an empty box, which told
            # the reader neither "workers" nor anything else.
            name_de = f'{name_de} ({int(g["workers"])} Arbeiter)'
            name_en = f'{name_en} ({int(g["workers"])} workers)'

        # 'vehicles'/'trains' entries are service-vehicle transit markers in the
        # inis (produced AND consumed 1:1), not real economic output.
        PSEUDO = {'vehicles', 'trains'}
        heat_only = set(g['production']) - PSEUDO == {'heat'}
        prods, cons = [], []
        for key, rate in g['production'].items():
            r = bykey.get(key)
            if not r or key in PSEUDO:
                continue
            if heat_only:
                # Heating does follow a ×workers rule, just a different one: the
                # delivered hot water is rate × workers / 10. That reproduces
                # every vanilla plant the sheet measured — 300×7/10 = 210,
                # 350×30/10 = 1050, 450×15/10 = 675 — and agrees with the game's
                # own published heat figures through the documented 1:5 heat-to-
                # hot-water ratio: 300×7/50 = 42 MJ and 350×30/50 = 210 MJ.
                #
                # Trusting the sheet instead left the DLC plants wrong, because
                # nobody measured them: the tiny and small DLC plants both
                # carried the vanilla small plant's 210, and the 20-worker plant
                # fell through to the raw per-worker rate and reported 350
                # where it delivers 700.
                tday = rate * g['workers'] / 10 if g['workers'] else rate
            else:
                tday = rate * g['workers'] if g['workers'] else rate
            prods.append({'de': r['de'], 'en': r['en'], 'rate': round(tday, 4)})
        for key, rate in g['consumption'].items():
            r = bykey.get(key)
            # Electricity is a building utility, represented by power/maxKW in
            # the planner. Treating it as a priced t/day material input would
            # mix units and double-count it.
            if not r or key in PSEUDO or key == 'eletric':
                continue
            tday = rate * g['workers'] if g['workers'] else rate
            cons.append({'de': r['de'], 'en': r['en'], 'rate': round(tday, 4)})

        entry = {
            'gameId': g['id'],
            'group': None,
            'de': name_de, 'en': name_en,
            'workers': g['workers'],
            'production': prods,
            'consumption': cons,
            # exact sheet measurement vs. scaled from a different capacity tier
            'measured': bool(s) and scale == 1.0,
            'provenance': {
                'workers': 'game-file',
                # Heat-only output uses the sheet's planning-unit value when a
                # match exists because the raw game unit conversion is not yet
                # proven. Do not label that substituted number game-exact.
                # Heating output is computed from the building file by the
                # ×workers/10 rule above, not copied from the sheet, so it is
                # game-sourced like everything else here. It used to be labelled
                # sheet-measured because it used to be taken from the sheet.
                'production': 'game-file',
                'consumption': 'game-file',
            },
        }
        if g.get('dlc'):
            entry['dlc'] = g['dlc']
        if s:
            entry['group'] = s['group']
            for f in EXTRA_FIELDS:
                # wastePerWorker is already a per-worker rate; everything else
                # is a building total and scales with this variant's capacity.
                entry[f] = s.get(f, 0) if f == 'wastePerWorker' else round(s.get(f, 0) * scale, 4)
                entry['provenance'][f] = 'sheet-measured' if scale == 1.0 else 'sheet-scaled'
        else:
            main_key = next(iter(g['production']), None) or next(iter(g['consumption']), None)
            gr = WORKSHOPS if is_workshop else GROUP_BY_RESOURCE.get(main_key, MISC)
            entry['group'] = {'de': gr[0], 'en': gr[1]}
            avg = group_avg_per_worker.get(gr[0], {})
            for f in EXTRA_FIELDS:
                entry[f] = 0
                entry['provenance'][f] = 'unavailable'
            for ck, field in CONSTRUCTION_MAP.items():
                if ck in g.get('constructionResources', {}):
                    entry[field] = g['constructionResources'][ck]
                    entry['provenance'][field] = 'game-file'
            # Fill whatever construction resources didn't cover with a same-
            # group per-worker average — a rough estimate, not a measurement.
            if g['workers'] and avg:
                estimated = {}
                for f in EXTRA_FIELDS:
                    if entry[f]:
                        continue
                    per_worker = avg.get(f, 0)
                    if not per_worker:
                        continue
                    # already a rate, not a building total -> don't rescale by workers
                    entry[f] = per_worker if f == 'wastePerWorker' else round(per_worker * g['workers'], 4)
                    estimated[f] = True
                    entry['provenance'][f] = 'sheet-category-estimate'
                if estimated:
                    entry['estimated'] = sorted(estimated)
        # Explicit $COST_RESOURCE values are authoritative regardless of
        # whether a matching spreadsheet row exists. The spreadsheet is only
        # a fallback for fields the current game ini does not expose (notably
        # many utility totals and geometry-derived auto construction costs).
        for ck, field in CONSTRUCTION_MAP.items():
            if ck in g.get('constructionResources', {}):
                entry[field] = g['constructionResources'][ck]
                entry['provenance'][field] = 'game-file'
        out.append(entry)

    out.sort(key=lambda e: (e['group']['de'], e['de']))
    path = os.path.join(repo_root, 'data', 'game', 'production_buildings.json')
    with open(path, 'w') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    n_measured = sum(1 for e in out if e['measured'])
    print(f'game dataset: {len(out)} production buildings '
          f'({n_measured} with sheet-measured extras) -> data/game/production_buildings.json')
    return out


def build_rail_vehicles(vehicles, repo_root):
    """Game-only rail locomotives in the sheet's attr shape.

    Steam tenders are nested on their locomotive because the game attaches
    $TRAINSET components automatically; they are not purchasable vehicles.
    """
    sheet = json.load(open(os.path.join(repo_root, 'data', 'vehicles.json')))['vehicles']
    sheet_names = {v['name'].lower() for v in sheet}
    by_id = {v['id'].lower(): v for v in vehicles}

    def resolve(ref):
        direct = by_id.get(ref.lower())
        if direct:
            return direct
        local = ref.split('_', 1)[1] if '_' in ref else ref
        return by_id.get(local.lower())

    def tender_entry(v):
        attrs = {
            'Typ': 'Tender',
            'Länge': v.get('length'),
            'Leergewicht': v.get('emptyWeight'),
            'Von': v.get('from'), 'Bis': v.get('to'),
        }
        result = {
            'name': v.get('de') or v.get('en') or v['id'],
            'attrs': {k: x for k, x in attrs.items() if x is not None},
        }
        if v.get('dlc'):
            result['dlc'] = v['dlc']
        return result

    out = []
    for v in vehicles:
        t = v.get('type', '')
        group = v.get('trainGroup', '')
        is_loco = t == 'VEHICLETYPE_RAIL_LOCOMOTIVE' and group in ('locomotive', 'locomotive_steam')
        if not is_loco:
            continue
        name = v.get('de') or v.get('en') or v['id']

        tender = None
        if group == 'locomotive_steam':
            targets = [resolve(ref) for ref in v.get('trainSet', [])]
            unresolved = [ref for ref, target in zip(v.get('trainSet', []), targets) if not target]
            if unresolved:
                raise ValueError(f'{v["id"]}: unresolved $TRAINSET target(s): {unresolved}')
            tenders = [target for target in targets
                       if target.get('type') == 'VEHICLETYPE_RAIL_VAGON'
                       and (target.get('trainGroup') == 'locomotive'
                            or 'tender' in target['id'].lower())]
            if len(tenders) > 1:
                raise ValueError(f'{v["id"]}: multiple tender targets')
            if tenders:
                tender = tender_entry(tenders[0])

        in_sheet = name.lower() in sheet_names
        if in_sheet and not tender:
            # Already covered by data/vehicles.json with nothing extra to add.
            continue
        if in_sheet:
            # The roster entry is redundant, but the sheet doesn't know about
            # the tender - emit a tender-only patch instead of a full
            # duplicate (the app merges this onto the existing entry by name).
            out.append({'name': name, 'tenderOnly': True, 'tender': tender})
            continue

        attrs = {
            'Typ': 'Lokomotive',
            'Länge': v.get('length'),
            'Leergewicht': v.get('emptyWeight'),
            'Von': v.get('from'), 'Bis': v.get('to'),
            'Motorleistung': v.get('powerKW'),
            'Max. Geschwindigkeit': v.get('speed'),
            'Antriebsart': 'S' if group == 'locomotive_steam' else '?',
        }
        entry = {'name': name, 'attrs': {k: x for k, x in attrs.items() if x is not None}}
        if v.get('dlc'):
            entry['dlc'] = v['dlc']
        if tender:
            entry['tender'] = tender
        out.append(entry)
    path = os.path.join(repo_root, 'data', 'game', 'rail_vehicles.json')
    with open(path, 'w') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    n_steam = sum(1 for e in out if e.get('attrs', {}).get('Antriebsart') == 'S')
    n_paired = sum(1 for e in out if e.get('tender'))
    n_patch = sum(1 for e in out if e.get('tenderOnly'))
    print(f'game-only rail vehicles: {len(out)} ({n_steam} steam, {n_paired} paired, '
          f'{n_patch} tender-only patches for sheet locomotives) -> data/game/rail_vehicles.json')


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    media = sys.argv[1]
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    outdir = os.path.join(repo_root, 'data', 'game')
    os.makedirs(outdir, exist_ok=True)

    loc = load_localization(media)
    print(f'localization: {len(loc)} languages, {len(loc.get("en", {}))} strings (en)')

    buildings = extract_buildings(media)
    attach_names(buildings, loc)
    with open(os.path.join(outdir, 'buildings_raw.json'), 'w') as f:
        json.dump(buildings, f, ensure_ascii=False, indent=1)
    print(f'buildings with economic data: {len(buildings)} -> data/game/buildings_raw.json')

    if '--buildings-only' in sys.argv:
        return

    all_vehicles = extract_vehicles(media)
    attach_names(all_vehicles, loc)
    vehicles, space_hardware = split_space_hardware(all_vehicles)
    enrich_space_hardware(space_hardware, media)
    with open(os.path.join(outdir, 'vehicles_raw.json'), 'w') as f:
        json.dump(vehicles, f, ensure_ascii=False, indent=1)
    from collections import Counter
    print(f'vehicles: {len(vehicles)} -> data/game/vehicles_raw.json '
          f'{dict(Counter(v["category"] for v in vehicles))}')

    with open(os.path.join(outdir, 'space_hardware.json'), 'w') as f:
        json.dump(space_hardware, f, ensure_ascii=False, indent=1)
    print(f'space hardware: {len(space_hardware)} -> data/game/space_hardware.json')

    # full multi-language name table for every referenced id (for ROADMAP 5.2)
    ids = {it.get('nameId') for it in buildings + all_vehicles} - {None}
    names = {str(i): {code: tbl[i] for code, tbl in loc.items() if i in tbl} for i in sorted(ids)}
    with open(os.path.join(outdir, 'names.json'), 'w') as f:
        json.dump(names, f, ensure_ascii=False, indent=1)
    print(f'names: {len(names)} ids × {len(loc)} languages -> data/game/names.json')

    build_dataset(buildings, repo_root, loc)
    build_rail_vehicles(vehicles, repo_root)

    if '--validate' in sys.argv:
        validate(buildings, repo_root)


if __name__ == '__main__':
    main()
