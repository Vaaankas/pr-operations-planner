#!/usr/bin/env python3
"""Extract Project Reality map, layer, flag and vehicle-spawn data.

Reads the local PR installation (server.zip / client.zip / *.desc) and emits
static JSON + WebP minimaps into public/data, ready for the browser planner.

Usage:
  python extract.py            # all PvP layers
  python extract.py --only adak,albasrah_2
  python extract.py --skip-images
"""
from __future__ import annotations

import argparse
import io
from functools import lru_cache
import json
import math
import os
import re
import struct
import sys
import zipfile
from collections import Counter
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent.parent
PR_ROOT = Path(os.environ.get("PR_ROOT", r"C:\Games\Project Reality BF2\mods\pr"))
LEVELS_DIR = PR_ROOT / "levels"
OUT_DIR = PROJECT / "public" / "data"
CONTENT_ZIP = PR_ROOT / "content" / "objects_statics_server.zip"
MAPS_DIR = OUT_DIR / "maps"
THUMBS_DIR = OUT_DIR / "thumbs"
LAYERS_DIR = OUT_DIR / "layers"
ROUTES_DIR = OUT_DIR / "routes"
ICONS_DIR = OUT_DIR / "icons"
FLAGS_DIR = OUT_DIR / "flags"

PvP_MODES = {
    "gpm_cq": "AAS",
    "gpm_insurgency": "Insurgency",
    "gpm_skirmish": "Skirmish",
}

LAYER_NAMES = {
    "aasinfantry": "AAS Infantry",
    "aasalternative": "AAS Alternative",
    "aasfullassets": "AAS Standard",
    "aaslarge": "AAS Large",
    "aasfulllarge": "AAS Large",
    "aasstandard": "AAS Standard",
    "insurgency": "Insurgency",
    "skirmish": "Skirmish",
}

ROUTE_COLORS = ["#38bdf8", "#fb923c", "#a78bfa", "#34d399"]
EXCLUDED_LEVELS = {"saaremaa_winter", "grostok2", "daqing_oilfields_rmp", "desert_storm_rmp", "shikotan_island"}
SIZE_KM_OVERRIDES = {"gaza_2": 1, "fallujah_west": 1}

FACTIONS = {
    "us": ("United States", "US"),
    "usmc": ("United States", "USMC"),
    "usa": ("United States", "USA"),
    "ch": ("China", "CH"),
    "mec": ("Middle Eastern Coalition", "MEC"),
    "gb": ("United Kingdom", "UK"),
    "ru": ("Russia", "RU"),
    "rus": ("Russia", "RU"),
    "ins": ("Insurgents", "INS"),
    "tal": ("Taliban", "TAL"),
    "mil": ("Militia", "MIL"),
    "ger": ("Germany", "GER"),
    "fr": ("France", "FR"),
    "nl": ("Netherlands", "NL"),
    "pl": ("Poland", "PL"),
    "tr": ("Turkey", "TR"),
    "ca": ("Canada", "CA"),
    "aus": ("Australia", "AUS"),
    "nz": ("New Zealand", "NZ"),
    "idf": ("Israel", "IDF"),
    "hamas": ("Hamas", "HAMAS"),
    "arf": ("African Resistance", "ARF"),
    "vmf": ("Vietnam", "VMF"),
    "nva": ("North Vietnam", "NVA"),
    "usa_marines": ("United States", "USMC"),
    "us_iron": ("US Army", "US"),
    "meinsurgent": ("Insurgents", "INS"),
    "insurgent": ("Insurgents", "INS"),
    "taliban": ("Taliban", "TAL"),
    "militia": ("Militia", "MIL"),
    "germany": ("Germany", "GER"),
}

# Ordered classification rules. First match wins.
CATEGORY_RULES = [
    ("carrier", [r"carrier", r"uss_"]),
    ("boat", [r"boat", r"rhib", r"dinghy", r"barge", r"ship", r"shp", r"lcvp", r"frigate", r"sub_"]),
    ("jet", [r"c47_", r"jet", r"_f16", r"f16", r"f18", r"f_18", r"mig", r"su_?2", r"su_?3", r"a10", r"a_10", r"tornado", r"eurofighter", r"j10", r"j_10", r"j20", r"mirage", r"harrier"]),
    ("bomber", [r"bomber", r"b_?52"]),
    ("attack_heli", [r"ahe_", r"ah_?1", r"ah1", r"ah_?64", r"apache", r"cobra", r"mi_?24", r"mi24", r"mi_?28", r"mi28", r"ka_?52", r"havoc", r"z_?10", r"z10", r"atkheli", r"attackheli"]),
    ("transport_heli", [r"the_", r"hel", r"uh_?60", r"uh_?1", r"mh_?6", r"mh6", r"mi_?8", r"mi8", r"mi_?17", r"mi17", r"lynx", r"merlin", r"orca", r"z_?8", r"z_?9", r"z8", r"z9", r"huey", r"blackhawk", r"cas_?heli"]),
    ("mbt", [r"tnk_", r"mbt", r"tank", r"t_?72", r"t72", r"t_?90", r"t90", r"m1a1", r"m1a2", r"challenger", r"leopard", r"leclerc", r"ztz", r"type_?99", r"type99", r"merkava", r"pt_?76", r"t_?62", r"t62"]),
    ("ifv", [r"ifv", r"bmp", r"bradley", r"warrior", r"scimitar", r"sprut", r"cv90", r"puma"]),
    ("apc", [r"acv_", r"apc", r"btr", r"lav", r"m113", r"aav", r"stryker", r"piranha", r"vab", r"mastiff", r"wz551", r"wz_?551"]),
    ("recon", [r"brdm", r"recon", r"scout", r"drone", r"spandrel", r"vodnik_recon"]),
    ("aa", [r"zsu", r"shilka", r"tunguska", r"avenger", r"linebacker", r"aa_", r"_aa", r"aav_?aa", r"stationary_?aa", r"igla", r"stinger", r"oerlikon", r"gaskin", r"roland", r"2cm_flak", r"37mm", r"45mm", r"88mm", r"zpu4", r"zu232", r"flak", r"sam_tigercat", r"us_m51"]),
    ("artillery", [r"arty", r"artillery", r"howitzer", r"m109", r"d30", r"d_?30", r"2s1", r"gvozdika", r"mortar"]),
    ("crate", [r"crate", r"supply_crate", r"ammo_?cache", r"weapon_?cache"]),
    ("asset", [r"vehicle_depot", r"repair", r"commandpost", r"command_post", r"fob_", r"supply_drop"]),
    ("logistics", [r"logi", r"trk_", r"truck", r"ural", r"kamaz", r"m35", r"mtvr", r"hemtt", r"trans_?land", r"transport_?truck"]),
    ("dirtbike", [r"dirtbike", r"motorbike", r"civ_bik", r"_bik_"]),
    ("atv", [r"_atv", r"quad"]),
    ("forklift", [r"forklift"]),
    ("landrover", [r"landrover", r"land_?rover"]),
    ("tigr_rws", [r"tigr.*rws", r"arbalet"]),
    ("tigr", [r"tigr"]),
    ("car", [r"civ_jep_", r"civ_car", r"pickup", r"technical", r"datsun"]),
    ("jeep", [r"jep", r"jeep", r"hmmwv", r"humvee", r"uaz", r"vodnik", r"gaz"]),
    ("emplacement", [r"tow", r"atgm", r"konkurs", r"kornet", r"h_at", r"hmg", r"mg_", r"stationary", r"deployable_", r"fixed_", r"mortar_", r"pak", r"zis3", r"us_m1", r"ats_", r"atm_", r"pl_at", r"bipod", r"aa_?gun"]),
]

VEHICLE_TOKEN_RULES = CATEGORY_RULES


def clean_faction(key: str) -> tuple[str, str]:
    return FACTIONS.get(key, (key.upper(), key.upper()))


def size_km(world: int) -> int:
    return max(1, round(world / 1000))


def layer_display_name(mode: str, raw_type: str | None, players: int | None = None) -> str:
    raw = (raw_type or "").strip().lower()
    suffix = {16: "Infantry", 32: "Alternative", 64: "Standard", 128: "Large"}.get(players, "")
    if raw == "headon" and mode == "gpm_cq":
        return f"AAS {suffix}" if suffix else "AAS"
    if raw == "aasfullassets" and players == 128:
        return "AAS Large"
    if raw in LAYER_NAMES:
        return LAYER_NAMES[raw]
    if mode == "gpm_insurgency":
        return f"Insurgency {suffix}" if suffix else "Insurgency"
    if mode == "gpm_skirmish":
        return f"Skirmish {suffix}" if suffix else "Skirmish"
    return PvP_MODES.get(mode, mode)


def load_flag_names() -> dict[str, str]:
    """English display names for control points, from PR's prmaps.utxt."""
    path = PR_ROOT / "localization" / "english" / "prmaps.utxt"
    if not path.exists():
        return {}
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-16")
    except UnicodeDecodeError:
        text = raw.decode("latin-1")
    names: dict[str, str] = {}
    for line in text.splitlines():
        m = re.match(r"^(cpname_\S+)\s+(.+?)\s*$", line)
        if not m:
            continue
        value = m.group(2).replace("\x1b", "")
        value = re.sub(r"[\x00-\x1f]", "", value)
        value = re.sub(r"\s+", " ", value).strip()
        value = re.sub(r"\s+\d+m$", "", value)
        names[m.group(1).lower()] = value
    return names


def load_vehicle_names() -> dict[str, str]:
    """English vehicle names from PR's prvehicles.utxt."""
    path = PR_ROOT / "localization" / "english" / "prvehicles.utxt"
    if not path.exists():
        return {}
    raw = path.read_bytes()
    try:
        text = raw.decode("utf-16")
    except UnicodeDecodeError:
        text = raw.decode("latin-1")
    names: dict[str, str] = {}
    for line in text.splitlines():
        m = re.match(r"^([A-Z0-9_]+)\s+(.+?)\s*$", line)
        if not m:
            continue
        value = m.group(2).replace("\x1b", "")
        value = re.sub(r"[\x00-\x1f]", "", value)
        value = re.sub(r"\s+", " ", value).strip()
        if value:
            names[m.group(1).lower()] = value
    return names


VEHICLE_VARIANTS = {
    "pkp": "PKP",
    "m240b": "M240B",
    "m240d": "M240D",
    "m2": "M2 HMG",
    "pkm": "PKM HMG",
    "mk19": "Mk 19 AGL",
    "c6": "C6 GPMG",
    "l7a2": "L7A2 GPMG",
    "mg3": "MG3",
    "anf1": "ANF1",
    "gatling": "Gatling",
    "hmg": "HMG",
    "gpmg": "GPMG",
    "unarmed": "Unarmed",
}

VEHICLE_VARIANT_MODIFIERS = {
    "alt", "cage", "uparmored", "medevac", "militia",
    "black", "blue", "red", "white",
}


def _normalize_label(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def vehicle_variant_token(template: str) -> str:
    parts = template.lower().split("_")
    while parts and parts[-1] in VEHICLE_VARIANT_MODIFIERS:
        parts.pop()
    for token in reversed(parts):
        if token in VEHICLE_VARIANTS:
            return token
    return ""


def vehicle_variant_label(template: str) -> str:
    return VEHICLE_VARIANTS.get(vehicle_variant_token(template), "")


KIT_TEMPLATES_CACHE: set[str] | None = None
EXTRA_KIT_TEMPLATES = {"chechen90_at", "chechen90_engineer", "fsa_marksman_alt"}
DENY_TEMPLATES = {"arg_atc_argentina", "ru_atc_cuba", "usair_f15", "ammo_drop", "uav_fuel"}
KIT_LABELS = {
    "marksman": "Marksman Kit",
    "sniper": "Sniper Kit",
    "engineer": "Engineer Kit",
    "riflemanat": "Rifleman AT Kit",
    "support": "Automatic Rifleman Kit",
    "aa": "Anti-Air Kit",
    "at": "Rifleman AT Kit",
}


def kit_templates() -> set[str]:
    global KIT_TEMPLATES_CACHE
    if KIT_TEMPLATES_CACHE is not None:
        return KIT_TEMPLATES_CACHE
    found: set[str] = set()
    archive = PR_ROOT / "content" / "objects_common_server.zip"
    if archive.exists():
        with zipfile.ZipFile(archive) as z:
            for name in z.namelist():
                if "/pickup/" not in name.lower() or not name.endswith(".tweak"):
                    continue
                text = z.read(name).decode("latin-1", "ignore")
                for match in re.finditer(r"ObjectTemplate\.create\s+Kit\s+(\S+)", text):
                    found.add(match.group(1).lower())
    found.update(EXTRA_KIT_TEMPLATES)
    KIT_TEMPLATES_CACHE = found
    return found


def kit_label(template: str) -> str:
    parts = template.lower().split("_")
    for token, label in KIT_LABELS.items():
        if token in parts:
            return label
    return prettify_template(template)


def classify(template: str) -> str:
    t = template.lower()
    if t in DENY_TEMPLATES:
        return "other"
    if t.startswith("rallypoint_"):
        return "asset"
    if t.startswith("paradrop"):
        return "asset"
    if t == "iskander_obj_objective":
        return "objective"
    if t in kit_templates():
        return "kit"
    if "civ_trk_" in t and "bomb" in t:
        return "logistics"
    if "civ_jep_car_bomber" in t:
        return "car"
    if ("trk" in t or "truck" in t) and re.search(r"supp(?:ly|ort)?", t):
        return "supply"
    for cat, pats in CATEGORY_RULES:
        if any(re.search(p, t) for p in pats):
            return cat
    if "supply" in t or "crate" in t:
        return "crate"
    return "other"


@lru_cache(maxsize=1)
def shared_prefab_stems() -> set[str]:
    stems: set[str] = set()
    for archive in sorted((PR_ROOT / "content").glob("objects_*_server.zip")):
        try:
            with zipfile.ZipFile(archive) as z:
                for name in z.namelist():
                    if name.lower().endswith((".con", ".tweak")):
                        stems.add(Path(name).stem.lower())
        except (OSError, zipfile.BadZipFile):
            continue
    return stems


@lru_cache(maxsize=32)
def layer_prefab_stems(level_dir: Path) -> set[str]:
    stems = set(shared_prefab_stems())
    archive = level_dir / "objects_server.zip"
    if archive.exists():
        try:
            with zipfile.ZipFile(archive) as z:
                for name in z.namelist():
                    if name.lower().endswith((".con", ".tweak")):
                        stems.add(Path(name).stem.lower())
        except (OSError, zipfile.BadZipFile):
            pass
    return stems


def has_prefab(template: str, level_dir: Path) -> bool:
    """A spawner can name an object whose prefab is not shipped with the map."""
    key = template.lower()
    # Rally placeables are kit-side objects whose prefab filenames do not
    # consistently match the spawner template name.
    if key.startswith("rallypoint_"):
        return True
    return key in layer_prefab_stems(level_dir)


def is_vehicle_category(cat: str) -> bool:
    return cat != "other"


def vehicle_icon_key(cat: str, template: str) -> str:
    t = template.lower()
    if cat == "objective":
        return "cache_objective"
    if cat == "aa":
        if "jep" in t or "avenger" in t or "linebacker" in t:
            return "aa"
        return "aa_static"
    if cat == "emplacement":
        if "mortar" in t or "m252" in t:
            return "emplacement_mortar"
        if "mg" in t or "hmg" in t:
            return "emplacement_mg"
        return "emplacement"
    return cat


TEMPLATE_LABEL_OVERRIDES = {
    "insrg_bipod": "PKM Bipod",
    "gb_bipod": "L108A1 Bipod",
    "us_bipod": "M249 Bipod",
    "ru_bipod": "PKP Bipod",
    "ch_bipod": "QBB-95 Bipod",
    "mec_bipod": "MG3 Bipod",
    "pl_bipod": "NSVT Bipod",
    "cf_bipod": "C9 Bipod",
    "iskander_obj_objective": "Iskander Missile",
}

TOKEN_NAMES = {
    "the": "", "jep": "", "veh": "", "main": "", "op": "", "vehicle": "",
    "uparmored": "Up-Armored", "alt": "", "logi": "Logistics", "apc": "APC",
    "ifv": "IFV", "mbt": "MBT", "aa": "AA", "aav": "AAV", "tow": "TOW",
    "hmg": "HMG", "cas": "CAS", "z8": "Z-8", "z9": "Z-9", "z9b": "Z-9B",
    "z9wa": "Z-9WA", "z10": "Z-10", "wz551": "WZ-551", "wz551b": "WZ-551B",
    "m2a2": "M2A2", "m1a1": "M1A1", "m1a2": "M1A2", "bmp2": "BMP-2",
    "bmp3": "BMP-3", "btr60": "BTR-60", "btr80": "BTR-80", "t72": "T-72",
    "t90": "T-90", "t62": "T-62", "mh6": "MH-6", "uh60": "UH-60",
    "mi8": "Mi-8", "mi17": "Mi-17", "mi24": "Mi-24", "mi28": "Mi-28",
    "ka52": "Ka-52", "f16": "F-16", "f18": "F/A-18", "a10": "A-10",
    "su25": "Su-25", "su27": "Su-27", "su34": "Su-34", "j10": "J-10",
    "m109": "M109", "d30": "D-30", "zsu23": "ZSU-23", "brdm2": "BRDM-2",
    "rhib": "RHIB", "lav25": "LAV-25", "lav3": "LAV-3", "m113": "M113",
    "hmmwv": "HMMWV", "humvee": "Humvee", "m35": "M35", "mtvr": "MTVR",
    "hemtt": "HEMTT", "uaz": "UAZ", "ural": "Ural", "kamaz": "KamAZ",
    "technical": "Technical", "vodnik": "Vodnik", "stryker": "Stryker",
    "challenger": "Challenger", "leopard": "Leopard", "leclerc": "Leclerc",
    "warrior": "Warrior", "bradley": "Bradley", "scimitar": "Scimitar",
    "shilka": "Shilka", "tunguska": "Tunguska", "avenger": "Avenger",
    "apache": "Apache", "cobra": "Cobra", "havoc": "Havoc", "lynx": "Lynx",
    "merlin": "Merlin", "blackhawk": "Blackhawk", "huey": "Huey",
    "mtlb": "MT-LB", "acv": "ACV", "trk": "Truck", "gpmg": "GPMG",
    "m240b": "M240B", "m2": "M2", "bik": "Bike", "atv": "ATV",
    "jeep": "Jeep", "rhib": "RHIB", "hmg": "HMG", "spg": "SPG",
    "brdm": "BRDM", "btr": "BTR", "bmp": "BMP", "lav": "LAV",
    "m113": "M113", "m1": "M1", "t62": "T-62", "t72": "T-72",
    "t90": "T-90", "zsu": "ZSU", "aaa": "AAA", "sam": "SAM",
    "mlrs": "MLRS", "uh60": "UH-60", "uh1": "UH-1", "ch47": "CH-47",
    "mi8": "Mi-8", "mi17": "Mi-17", "a10": "A-10", "f16": "F-16",
    "f18": "F/A-18", "su25": "Su-25", "j10": "J-10", "civ": "Civ",
}

FACTION_PREFIX = re.compile(r"^(us|ch|mec|gb|rus|ger|fr|nl|pl|tr|ca|aus|nz|ins|tal|mil|idf|hamas|arf)_")


def prettify_template(template: str) -> str:
    t = FACTION_PREFIX.sub("", template)
    t = re.sub(r"_alt$", "", t)
    parts = [TOKEN_NAMES.get(p, p.upper() if p.isdigit() and len(p) <= 2 else p) for p in t.split("_")]
    parts = [p for p in parts if p]
    if not parts:
        return template
    text = " ".join(parts)
    text = re.sub(r"\b([a-z])", lambda m: m.group(1).upper(), text)
    return text


CP_ABBR = ["us", "ch", "mec", "gb", "uk", "ru", "ins", "tal", "un", "fob", "aa", "tow", "hmg"]


def pretty_label(raw: str) -> str:
    text = raw.replace("_", " ").strip()
    words = []
    for word in text.split(" "):
        low = word.lower()
        split = None
        for abbr in CP_ABBR:
            if low.startswith(abbr) and len(low) > len(abbr) + 1 and low[len(abbr)] not in "aeiou":
                split = (word[:len(abbr)].upper(), word[len(abbr):])
                break
        if split:
            words.extend(split)
        elif low in CP_ABBR:
            words.append(low.upper())
        else:
            words.append(word)
    out = " ".join(w.capitalize() if w.islower() else w for w in words if w)
    return out


def read_zip_text(z: zipfile.ZipFile, name: str) -> str | None:
    try:
        return z.read(name).decode("latin-1")
    except KeyError:
        return None


def parse_desc(level_dir: Path) -> dict:
    desc = level_dir / "info" / f"{level_dir.name}.desc"
    if not desc.exists():
        return {"name": level_dir.name.title(), "modes": {}}
    text = desc.read_text(encoding="utf-8", errors="replace")
    name_m = re.search(r"<name>\s*(.*?)\s*</name>", text, re.S)
    name = re.sub(r"\s+", " ", name_m.group(1)).strip() if name_m else level_dir.name.title()
    modes: dict[str, list[dict]] = {}
    for mm in re.finditer(r"<mode\s+type=\"([^\"]+)\"\s*>(.*?)</mode>", text, re.S):
        mode = mm.group(1)
        body = mm.group(2)
        maptypes = []
        for mt in re.finditer(r"<maptype\s+([^>]*?)/?>", body):
            attrs = dict(re.findall(r"(\w+)=\"([^\"]*)\"", mt.group(1)))
            if "players" in attrs:
                maptypes.append(attrs)
        modes[mode] = maptypes
    return {"name": name, "modes": modes}


def layer_is_night(server: zipfile.ZipFile, mode: str, players: int) -> bool:
    for init_name in layer_init_candidates(mode, players):
        raw = read_zip_text(server, init_name)
        if raw is None:
            continue
        expanded = expand_layer_includes(server, raw, mode, players)
        text = (raw + "\n" + expanded).lower()
        if any(marker in text for marker in (
            "terrain_night", "sky_night", "water_night", "ambientobjects_night", "tmp_night",
        )):
            return True
    return False


def layer_type_label(raw: str) -> str:
    return layer_display_name("", raw)


def world_size(server: zipfile.ZipFile) -> int:
    hd = read_zip_text(server, "heightdata.con") or ""
    m = re.search(r"heightmapcluster\.setHeightmapSize\s+(\d+)", hd)
    if m:
        return int(m.group(1))
    size = re.search(r"heightmap\.setSize\s+(\d+)\s+(\d+)", hd)
    scale = re.search(r"heightmap\.setScale\s+([\d.]+)/", hd)
    if size and scale:
        return round((int(size.group(1)) - 1) * float(scale.group(1)))
    return 1024


def parse_factions(init_text: str) -> dict[int, dict]:
    result: dict[int, dict] = {}
    for m in re.finditer(r"faction_init\.con\s+(\d+)\s+\"([^\"]+)\"", init_text):
        team = int(m.group(1))
        key = m.group(2)
        full, short = clean_faction(key)
        result[team] = {"key": key, "name": full, "short": short}
    return result


def parse_layer_factions(init_text: str, mode: str, players: int) -> dict[int, dict]:
    base: dict[int, dict] = {}
    matched: dict[int, dict] = {}
    conditions: list[bool] = []
    for raw in init_text.splitlines():
        line = raw.strip()
        if not line or line.lower().startswith("rem "):
            continue
        if line.lower().startswith("if "):
            condition = True
            mode_match = re.match(r'if\s+v_mode\s*==\s*"([^"]+)"', line, re.I)
            layer_match = re.match(r'if\s+v_layer\s*==\s*"([^"]+)"', line, re.I)
            editor_match = re.match(r"if\s+v_arg1\s*(==|!=)\s*BF2Editor", line, re.I)
            if mode_match:
                condition = mode_match.group(1).lower() == mode.lower()
            elif layer_match:
                condition = layer_match.group(1) == str(players)
            elif editor_match:
                condition = editor_match.group(1) == "!="
            conditions.append(condition)
            continue
        if line.lower().startswith("endif"):
            if conditions:
                conditions.pop()
            continue
        if line.lower().startswith("else"):
            if conditions:
                conditions[-1] = not conditions[-1]
            continue
        m = re.search(r"faction_init\.con\s+(\d+)\s+\"([^\"]+)\"", line)
        if not m:
            continue
        team = int(m.group(1))
        key = m.group(2)
        full, short = clean_faction(key)
        value = {"key": key, "name": full, "short": short}
        if conditions:
            if all(conditions):
                matched[team] = value
        else:
            base[team] = value
    return matched or base


TEMPLATE_CREATE = re.compile(r"ObjectTemplate\.create\s+(\w+)\s+(\S+)")
INSTANCE_CREATE = re.compile(r"^\s*Object\.create\s+(\S+)", re.M)


def parse_gpo(text: str) -> dict:
    template_type: dict[str, str] = {}
    spawners: dict[str, dict] = {}
    control_template: dict[str, dict] = {}
    current = None
    current_type = None
    for line in text.splitlines():
        m = TEMPLATE_CREATE.match(line.strip())
        if m:
            current_type, current = m.group(1), m.group(2)
            template_type[current] = current_type
            if current_type == "ObjectSpawner":
                spawners[current] = {}
            elif current_type == "ControlPoint":
                control_template[current] = {}
            continue
        if current is None:
            continue
        s = line.strip()
        if current_type == "ObjectSpawner":
            mm = re.match(r"ObjectTemplate\.setObjectTemplate\s+(\d+)\s+(\S+)", s)
            if mm:
                variant_team = int(mm.group(1))
                spawners[current].setdefault("variants", {})[variant_team] = mm.group(2)
                spawners[current]["template"] = mm.group(2)
                spawners[current]["templateTeam"] = variant_team
            mm = re.match(r"ObjectTemplate\.team\s+(\d+)", s)
            if mm:
                spawners[current]["team"] = int(mm.group(1))
            if re.match(r"ObjectTemplate\.hasMobilePhysics\s+0", s):
                spawners[current]["static"] = True
            mm = re.match(r"ObjectTemplate\.spawnDelayAtStart\s+(\d+)", s)
            if mm:
                spawners[current]["atStart"] = int(mm.group(1)) == 1
            mm = re.match(r"ObjectTemplate\.minSpawnDelay\s+([\d.]+)", s)
            if mm:
                spawners[current]["minDelay"] = float(mm.group(1))
            mm = re.match(r"ObjectTemplate\.maxSpawnDelay\s+([\d.]+)", s)
            if mm:
                spawners[current]["maxDelay"] = float(mm.group(1))
            mm = re.match(r"ObjectTemplate\.TimeToLive\s+([\d.]+)", s)
            if mm:
                spawners[current]["ttl"] = float(mm.group(1))
            mm = re.match(r"ObjectTemplate\.Distance\s+([\d.]+)", s)
            if mm:
                spawners[current]["distance"] = float(mm.group(1))
            mm = re.match(r"ObjectTemplate\.maxNrOfObjectSpawned\s+(\d+)", s)
            if mm:
                spawners[current]["maxNr"] = int(mm.group(1))
        if current_type == "ControlPoint":
            mm = re.match(r"ObjectTemplate\.setControlPointName\s+(\S+)", s)
            if mm:
                control_template[current]["name"] = mm.group(1)
            mm = re.match(r"ObjectTemplate\.supplyGroupId\s+(-?\d+)", s)
            if mm:
                control_template[current]["sgid"] = int(mm.group(1))
                control_template[current]["sgid_raw"] = mm.group(1)
            mm = re.match(r"ObjectTemplate\.controlPointId\s+(\d+)", s)
            if mm:
                control_template[current]["cpId"] = int(mm.group(1))
            mm = re.match(r"ObjectTemplate\.team\s+(\d+)", s)
            if mm:
                control_template[current]["team"] = int(mm.group(1))
            mm = re.match(r"ObjectTemplate\.radius\s+([\d.]+)", s)
            if mm:
                control_template[current]["radius"] = float(mm.group(1))
            if re.match(r"ObjectTemplate\.unableToChangeTeam\s+1", s):
                control_template[current]["unableToChangeTeam"] = True

    instances = []
    for m in INSTANCE_CREATE.finditer(text):
        name = m.group(1)
        block = text[m.end():m.end() + 700]
        pos = re.search(r"Object\.absolutePosition\s+([-\d.]+)/([-\d.]+)/([-\d.]+)", block)
        rot = re.search(r"Object\.rotation\s+([-\d.]+)/([-\d.]+)/([-\d.]+)", block)
        cp = re.search(r"Object\.setControlPointId\s+(\d+)", block)
        instances.append({
            "name": name,
            "type": template_type.get(name, "Unknown"),
            "pos": tuple(float(v) for v in pos.groups()) if pos else None,
            "rot": tuple(float(v) for v in rot.groups()) if rot else None,
            "cp": int(cp.group(1)) if cp else None,
        })
    return {"spawners": spawners, "instances": instances, "controlTemplates": control_template}


def pretty_cp_name(raw: str, level: str, mode: str, players: int) -> str:
    name = raw
    if name.startswith("cpname_"):
        name = name[len("cpname_"):]
    if name.lower().startswith(level.lower() + "_"):
        name = name[len(level) + 1:]
    name = re.sub(r"^(aas|insurgency|cnc|skirmish|coop)\d+_", "", name, flags=re.I)
    name = re.sub(r"^\d+_", "", name)
    return pretty_label(name) if name else raw


def sgid_parts(sgid: int, raw: str | None = None) -> tuple[int, int, int | None]:
    """AASv4 SupplyGroupId -> (order A, pick count B, route C).

    Three-digit SGIDs are ABC. Six-digit SGIDs are the padded expansion
    AABBCC, so leading zeroes are significant and the raw string must be
    used rather than the integer value.
    """
    if sgid < 0:
        return 999, 0, None
    text = raw if raw is not None and raw != "" else str(sgid)
    text = text.lstrip("+")
    if len(text) >= 6:
        padded = text.zfill(6)
        route = int(padded[4:6])
        return int(padded[0:2]), int(padded[2:4]), route if route else None
    if len(text) == 2:
        return int(text[0]), int(text[1]), None
    if len(text) >= 3:
        return int(text[:-2]), int(text[-2]), int(text[-1]) if int(text[-1]) else None
    return int(text), 0, None


def parse_tickets(init_text: str, players: int, mode: str) -> dict:
    start = {}
    for m in re.finditer(r"gameLogic\.setDefaultNumberOfTicketsEx\s+(\d+)\s+([12])\s+(\d+)", init_text):
        count, team, value = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if count == players:
            start[team] = value
        elif team not in start:
            start[team] = value
    bleed = {}
    for m in re.finditer(r"gameLogic\.setTicketLossPerMin\s+([12])\s+([\d.]+)", init_text):
        bleed[int(m.group(1))] = float(m.group(2))
    return {
        "start1": start.get(1, 0),
        "start2": start.get(2, 0),
        "bleed1": bleed.get(1, 10),
        "bleed2": bleed.get(2, 10),
        "loss": 10 if mode == "gpm_skirmish" else 30,
    }


def layer_init_candidates(mode: str, players: int) -> list[str]:
    if mode == "gpm_cq":
        sized = {
            16: "init_cqinf.con",
            32: "init_cqalt.con",
            64: "init_cqstd.con",
            128: "init_cqlrg.con",
        }
        return [sized[players], "init_aas.con", "init.con"]
    if mode == "gpm_insurgency":
        return ["init_insurgency.con", "init_ins.con", "init.con"]
    if mode == "gpm_skirmish":
        return ["init_skirmish.con", "init.con"]
    return ["init.con"]



STATIC_SUFFIX = {
    "aasinfantry": "aasinf",
    "aasalternative": "aasalt",
    "aasfullassets": "aasstd",
    "aasstandard": "aasstd",
    "aaslarge": "aaslrg",
    "insurgency": "insurgency",
    "skirmish": "skirmish",
}


def _convex_hull(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    points = sorted(set(points))
    if len(points) <= 2:
        return points

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower = []
    for point in points:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], point) <= 0:
            lower.pop()
        lower.append(point)
    upper = []
    for point in reversed(points):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], point) <= 0:
            upper.pop()
        upper.append(point)
    return lower[:-1] + upper[:-1]


def protection_polygon(template: str) -> list[tuple[float, float]]:
    if not template.startswith("base_protection") or not CONTENT_ZIP.exists():
        return []
    member = f"staticobjects/pr/misc/base_protection/{template}/meshes/{template}.collisionmesh"
    with zipfile.ZipFile(CONTENT_ZIP) as content:
        if member not in content.namelist():
            return []
        data = content.read(member)
    if len(data) < 28:
        return []
    _u1, version, geom_count = struct.unpack_from("<III", data, 0)
    offset = 12
    points = []
    for _geom in range(geom_count):
        sub_count = struct.unpack_from("<I", data, offset)[0]
        offset += 4
        for _sub in range(sub_count):
            lod_count = struct.unpack_from("<I", data, offset)[0]
            offset += 4
            for _lod in range(lod_count):
                if version >= 9:
                    offset += 4  # collider type
                face_count = struct.unpack_from("<I", data, offset)[0]
                offset += 4 + face_count * 8
                vertex_count = struct.unpack_from("<I", data, offset)[0]
                offset += 4
                for _vertex in range(vertex_count):
                    x, _y, z = struct.unpack_from("<fff", data, offset)
                    points.append((round(x, 2), round(z, 2)))
                    offset += 12
                # Remaining vertex IDs/bounds/tree data are unnecessary for
                # the top-down convex footprint.
                return _convex_hull(points)
    return _convex_hull(points)


def parse_static_protection(server: zipfile.ZipFile, raw_type: str, mode: str, cps: list[dict]) -> list[dict]:
    suffix = STATIC_SUFFIX.get((raw_type or "").lower(), mode.replace("gpm_", ""))
    wanted = {"staticobjects.con", f"staticobjects_{suffix}.con"}
    areas = []
    seen = set()
    for name in server.namelist():
        base = Path(name).name
        if not name.endswith(".con"):
            continue
        if base not in wanted and not base.startswith("baseprotection") and not base.startswith("staticobjects_baseprotection"):
            continue
        text = read_zip_text(server, name) or ""
        for block in re.split(r"(?=Object\.create )", text):
            match = re.match(r"Object\.create\s+(base_protection_\S+)", block)
            if not match:
                continue
            template = match.group(1)
            polygon = protection_polygon(template)
            if len(polygon) < 3:
                continue
            pos = re.search(r"Object\.absolutePosition\s+([-\d.]+)/([-\d.]+)/([-\d.]+)", block)
            if not pos:
                continue
            x, z = round(float(pos.group(1)), 2), round(float(pos.group(3)), 2)
            rotation = re.search(r"Object\.rotation\s+([-\d.]+)", block)
            angle = math.radians(float(rotation.group(1))) if rotation else 0.0
            cos_a, sin_a = math.cos(angle), math.sin(angle)
            world_polygon = [
                (x + px * cos_a - pz * sin_a, z + px * sin_a + pz * cos_a)
                for px, pz in polygon
            ]
            key = (x, z, template)
            if key in seen:
                continue
            seen.add(key)
            bases = [cp for cp in cps if cp["team"] in (1, 2) and cp["radius"] == 0] or cps
            nearest = min(bases, key=lambda cp: (cp["x"] - x) ** 2 + (cp["z"] - z) ** 2, default=None)
            areas.append({
                "points": [{"x": round(wx, 2), "z": round(wz, 2)} for wx, wz in world_polygon],
                "team": int(nearest["team"]) if nearest else 0,
            })
    return areas


def parse_combat_areas(text: str) -> list[dict]:
    areas = []
    for block in re.split(r"(?=(?:CombatArea|CombatAreaPython)\.create )", text):
        match = re.match(r"(?:CombatArea|CombatAreaPython)\.create\s+(\S+)", block)
        if not match:
            continue
        points = [
            {"x": round(float(x), 2), "z": round(float(z), 2)}
            for x, z in re.findall(r"(?:CombatArea|CombatAreaPython)\.addAreaPoint\s+([-\d.]+)/([-\d.]+)", block)
        ]
        if len(points) < 3:
            continue
        team = re.search(r"(?:CombatArea|CombatAreaPython)\.team\s+(\d+)", block)
        areas.append({
            "name": match.group(1),
            "points": points,
            "team": int(team.group(1)) if team else 0,
            "inverted": bool(re.search(r"(?:CombatArea|CombatAreaPython)\.Inverted\s+1", block)),
        })
    return areas

def expand_layer_includes(server: zipfile.ZipFile, text: str, mode: str, players: int) -> str:
    lines = []
    conditions: list[bool] = []
    for raw in text.splitlines():
        line = raw.strip()
        low = line.lower()
        if low.startswith("if "):
            condition = True
            mode_match = re.match(r'if\s+v_mode\s*==\s*"([^"]+)"', line, re.I)
            layer_match = re.match(r'if\s+v_layer\s*==\s*"([^"]+)"', line, re.I)
            editor_match = re.match(r"if\s+v_arg1\s*(==|!=)\s*BF2Editor", line, re.I)
            if mode_match:
                condition = mode_match.group(1).lower() == mode.lower()
            elif layer_match:
                condition = layer_match.group(1) == str(players)
            elif editor_match:
                condition = editor_match.group(1) == "!="
            conditions.append(condition)
            lines.append(raw)
            continue
        if low.startswith("endif"):
            if conditions:
                conditions.pop()
            lines.append(raw)
            continue
        if low.startswith("else"):
            if conditions:
                conditions[-1] = not conditions[-1]
            lines.append(raw)
            continue
        if low.startswith("include ") and all(conditions):
            name = line.split(None, 1)[1].strip()
            included = read_zip_text(server, name)
            if included:
                lines.append(included)
        else:
            lines.append(raw)
    return "\n".join(lines)


def point_in_polygon(x: float, z: float, points: list[dict]) -> bool:
    inside = False
    j = len(points) - 1
    for i, point in enumerate(points):
        xi, zi = point["x"], point["z"]
        xj, zj = points[j]["x"], points[j]["z"]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        j = i
    return inside


def build_layer(level: str, level_dir: Path, mode: str, players: int, maptype: dict | None, flag_names: dict[str, str], vehicle_names: dict[str, str]) -> dict | None:
    layer_id = f"{level}__{mode.replace('gpm_', '')}__{players}"
    server_path = level_dir / "server.zip"
    gpo_name = f"gamemodes/{mode}/{players}/gameplayobjects.con"
    caches = []
    try:
        with zipfile.ZipFile(server_path) as server:
            text = read_zip_text(server, gpo_name)
            init_text = read_zip_text(server, "init.con") or ""
            if text is None:
                return None
            parsed = parse_gpo(text)
            world = world_size(server)
            night = layer_is_night(server, mode, players)
            factions = {}
            for init_name in layer_init_candidates(mode, players):
                layer_init = read_zip_text(server, init_name)
                if not layer_init:
                    continue
                layer_init = expand_layer_includes(server, layer_init, mode, players)
                parsed_factions = parse_layer_factions(layer_init, mode, players)
                if parsed_factions:
                    factions = parsed_factions
                    break
            if not factions:
                factions = parse_factions(init_text)
            tickets = parse_tickets(init_text, players, mode)
            if mode == "gpm_insurgency":
                cache_text = read_zip_text(server, f"gamemodes/gpm_insurgency/{players}/caches.json")
                if cache_text:
                    try:
                        cache_entries = json.loads(cache_text)
                        for entry in cache_entries:
                            position = entry.get("position") or []
                            if len(position) >= 3:
                                caches.append({
                                    "x": round(float(position[0]), 2),
                                    "z": round(float(position[2]), 2),
                                })
                    except (ValueError, TypeError):
                        caches = []
    except (zipfile.BadZipFile, FileNotFoundError):
        return None

    cp_teams_by_id: dict[int, int] = {}
    for inst in parsed["instances"]:
        if inst["type"] != "ControlPoint" or not inst["pos"]:
            continue
        tpl = parsed["controlTemplates"].get(inst["name"], {})
        cp_teams_by_id[int(tpl.get("cpId", -1))] = int(tpl.get("team", 0))

    def crate_matches_cp(obj: str, cp_team: int | None) -> bool:
        if not obj.lower().startswith("fixed_supply_crate"):
            return False
        suffix = obj.lower()[len("fixed_supply_crate"):].strip("_")
        if not suffix:
            return True
        faction = factions.get(cp_team) or factions.get(str(cp_team)) or {}
        faction_key = faction.get("key", "").lower()
        aliases = {
            "us": {"usa", "usmc", "usa_para"},
            "ru": {"ru90", "ru_iron", "ru_ziptie_iron"},
            "ww2usa": {"ww2usa"},
            "ww2rus": {"ww2rus", "ww2rusearly"},
        }
        if suffix == faction_key or faction_key in aliases.get(suffix, set()):
            return True
        if faction_key.startswith(suffix + "_") or suffix.startswith(faction_key + "_"):
            return True
        return False

    vehicles = []
    used_vehicle_ids: set[str] = set()
    for inst in parsed["instances"]:
        if inst["type"] != "ObjectSpawner" or not inst["pos"]:
            continue
        tpl = parsed["spawners"].get(inst["name"], {})
        variant_team = tpl.get("team")
        variants = tpl.get("variants", {})
        cp_team = cp_teams_by_id.get(inst.get("cp") or -1)
        unresolved_neutral = (
            len(variants) > 1
            and len(set(variants.values())) > 1
            and variant_team not in variants
            and cp_team not in variants
        )
        targets: list[tuple[str, int | None, int | None]] = []
        neutral_crate = False
        if unresolved_neutral and all(classify(value) == "crate" for value in variants.values()):
            neutral_crate = True
            targets.append(("fixed_supply_crate", None, None))
        elif unresolved_neutral:
            for target_team, target_obj in variants.items():
                targets.append((target_obj, target_team, target_team))
        else:
            if variant_team in variants:
                obj = variants[variant_team]
                team = variant_team
            elif cp_team in variants:
                obj = variants[cp_team]
                team = cp_team
            else:
                obj = tpl.get("template")
                team = tpl.get("templateTeam", variant_team)
                # Neutral spawners whose variants are identical have no
                # meaningful team ownership; keep generic crates/boats neutral.
                if variant_team is None and cp_team not in (1, 2) and len(set(variants.values())) == 1:
                    team = None
            if obj:
                targets.append((obj, team, None))

        for obj, team, required_team in targets:
            if not has_prefab(obj, level_dir):
                continue
            cat = classify(obj)
            if not is_vehicle_category(cat):
                continue
            # In BF2, spawnDelayAtStart=1 marks an asset that is held back at round
            # start for its spawn delay. Default (field absent) is on the pad.
            at_start = not tpl.get("atStart", False)
            base_label = (
                "Supply Crate" if neutral_crate
                else "Rally Point" if obj.lower().startswith("rallypoint_")
                else "Paradrop Spawn" if obj.lower().startswith("paradrop")
                else TEMPLATE_LABEL_OVERRIDES.get(obj.lower())
                or (kit_label(obj) if cat == "kit" else (vehicle_names.get(obj.lower()) or prettify_template(obj)))
            )
            variant_token = "" if cat == "kit" else vehicle_variant_token(obj)
            variant = VEHICLE_VARIANTS.get(variant_token, "")
            append_variant = bool(variant) and _normalize_label(variant_token) not in _normalize_label(base_label)
            label = f"{base_label} {variant}" if append_variant else base_label
            vehicle_id = inst["name"] + (f"__team{required_team}" if required_team else "")
            if vehicle_id in used_vehicle_ids:
                suffix = 2
                while f"{vehicle_id}__{suffix}" in used_vehicle_ids:
                    suffix += 1
                vehicle_id = f"{vehicle_id}__{suffix}"
            used_vehicle_ids.add(vehicle_id)
            row = {
                "id": vehicle_id,
                "template": obj,
                "label": label,
                "variantLabel": variant if append_variant else "",
                "category": cat,
                "icon": vehicle_icon_key(cat, obj),
                "team": team,
                "x": round(inst["pos"][0], 2),
                "z": round(inst["pos"][2], 2),
                "rotation": round((inst["rot"] or (0, 0, 0))[0], 2),
                "atStart": bool(at_start),
                "static": bool(tpl.get("static", False)),
                "respawn": tpl.get("minDelay"),
                "ttl": tpl.get("ttl"),
                "paradropDistance": tpl.get("distance"),
                "paradropMax": tpl.get("maxNr"),
                "cp": inst["cp"],
            }
            # Supply crates belong to the flag that hosts them; the spawner's
            # team field is sometimes stale, especially on carrier/main decks.
            if cat == "crate" and cp_team in (1, 2) and crate_matches_cp(obj, cp_team):
                row["team"] = cp_team
            if required_team is not None:
                row["requiredTeam"] = required_team
            if neutral_crate:
                row["neutralCrate"] = True
            vehicles.append(row)

    # Rallyplaceable objects are map-authored spawn positions. Collapse nearby
    # positions assigned to the same CP/team/expiry into one map marker, while
    # keeping separate clusters at distant positions.
    ordinary_vehicles = []
    rally_buckets: dict[tuple, list[dict]] = {}
    for vehicle in vehicles:
        if not vehicle["template"].lower().startswith("rallypoint_"):
            ordinary_vehicles.append(vehicle)
            continue
        key = (
            vehicle.get("cp"),
            vehicle.get("team"),
            vehicle["template"].endswith("_noexpire"),
            vehicle.get("ttl"),
        )
        rally_buckets.setdefault(key, []).append(vehicle)

    rally_groups = []
    for bucket in rally_buckets.values():
        clusters: list[list[dict]] = []
        for vehicle in bucket:
            for cluster in clusters:
                center_x = sum(item["x"] for item in cluster) / len(cluster)
                center_z = sum(item["z"] for item in cluster) / len(cluster)
                if (vehicle["x"] - center_x) ** 2 + (vehicle["z"] - center_z) ** 2 <= 200 ** 2:
                    cluster.append(vehicle)
                    break
            else:
                clusters.append([vehicle])
        for cluster in clusters:
            first = cluster[0]
            count = len(cluster)
            rally_groups.append({
                **first,
                "id": f"rally_{first.get('cp')}_{first.get('team')}_{len(rally_groups)}",
                "label": "Rally Point",
                "x": round(sum(item["x"] for item in cluster) / count, 2),
                "z": round(sum(item["z"] for item in cluster) / count, 2),
                "rallyCount": count,
            })
    vehicles = ordinary_vehicles + rally_groups

    cps = []
    for inst in parsed["instances"]:    cps = []
    for inst in parsed["instances"]:
        if inst["type"] != "ControlPoint" or not inst["pos"]:
            continue
        tpl = parsed["controlTemplates"].get(inst["name"], {})
        sgid = int(tpl.get("sgid", -1))
        order, pick, route = sgid_parts(sgid, tpl.get("sgid_raw"))
        localized = (
            flag_names.get(inst["name"].lower())
            or flag_names.get(f"{inst['name']}_noAiAreaAttack".lower())
        )
        cps.append({
            "id": len(cps) + 1,
            "cpId": int(tpl.get("cpId", len(cps) + 1)),
            "raw": inst["name"],
            "name": localized or pretty_cp_name(inst["name"], level, mode, players),
            "x": round(inst["pos"][0], 2),
            "z": round(inst["pos"][2], 2),
            "team": int(tpl.get("team", 0)),
            "radius": round(float(tpl.get("radius", 0)), 1),
            "sgid": sgid,
            "order": order,
            "pick": pick,
            "route": route,
            "capturable": not bool(tpl.get("unableToChangeTeam", False)),
        })

    cp_teams = {str(cp["cpId"]): cp["team"] for cp in cps}
    for vehicle in vehicles:
        if vehicle["category"] == "kit" and vehicle["team"] is None and vehicle["cp"] is not None:
            vehicle["team"] = cp_teams.get(str(vehicle["cp"]))

    # Deployment-only bases with SGID -1 are sometimes duplicated for a team
    # that already has a positive-SGID main base. Those duplicates are spawn
    # points, not capture objectives, and must not enter the AASv4 route.
    positive_base_teams = {
        cp["team"] for cp in cps
        if cp["route"] is None and cp["radius"] == 0 and cp["sgid"] > 0
    }
    stray_base_ids = {
        cp["id"] for cp in cps
        if cp["route"] is None and cp["radius"] == 0 and cp["sgid"] < 0
        and cp["team"] in positive_base_teams
    }
    route_numbers = sorted({cp["route"] for cp in cps if cp["route"] is not None})
    if not route_numbers:
        route_numbers = []
    if route_numbers:
        routes = []
        for route_index, number in enumerate(route_numbers):
            members = [
                cp for cp in cps
                if cp["id"] not in stray_base_ids
                and (
                    cp["route"] == number
                    or (cp["route"] is None and (
                        cp["radius"] == 0 or cp["sgid"] >= 1
                    ))
                )
            ]
            # AASv4 route digits run away from the negative-SGID starting
            # deployment. Capture objectives descend by order, and the
            # positive-SGID main base closes the route.
            start_bases = sorted(
                [cp for cp in members if cp["route"] is None and cp["radius"] == 0 and cp["sgid"] < 0],
                key=lambda c: c["name"],
            )
            end_bases = sorted(
                [cp for cp in members if cp["route"] is None and cp["radius"] == 0 and cp["sgid"] > 0 and cp["order"] == 1],
                key=lambda c: c["name"],
            )
            objectives = [
                cp for cp in members
                if cp not in start_bases and cp not in end_bases
            ]
            objectives.sort(key=lambda c: (-c["order"], c["pick"], c["name"]))
            members = start_bases + objectives + end_bases
            deployment_flags = [
                cp for cp in cps
                if not cp["capturable"] and cp["id"] not in stray_base_ids
            ]
            members = [cp for cp in deployment_flags if cp not in members] + members
            routes.append({
                "id": str(number),
                "label": f"Route {route_index}",
                "cps": [cp["id"] for cp in members],
            })
    else:
        members = sorted(
            [cp for cp in cps if cp["id"] not in stray_base_ids],
            key=lambda c: (c["order"], c["pick"], c["name"]),
        )
        routes = [{"id": "default", "label": "Capture order", "cps": [cp["id"] for cp in members]}] if members else []

    # Some custom levels ship no heightdata.con. Infer their world size from
    # the spread of placed objects (BF2 worlds are 1, 2 or 4 km).
    if world == 1024 and level not in SIZE_KM_OVERRIDES:
        max_abs = max([abs(cp["x"]) for cp in cps] + [abs(cp["z"]) for cp in cps] +
                      [abs(v["x"]) for v in vehicles] + [abs(v["z"]) for v in vehicles], default=0)
        if max_abs > 1200:
            world = 4096
        elif max_abs > 600:
            world = 2048
    if level in SIZE_KM_OVERRIDES:
        world = SIZE_KM_OVERRIDES[level] * 1024

    combat_areas = parse_combat_areas(text)
    protection_areas = [
        {"points": area["points"], "team": area["team"]}
        for area in combat_areas
        if area["inverted"] and area["team"] in (1, 2)
    ]
    if not protection_areas:
        with zipfile.ZipFile(level_dir / "server.zip") as static_server:
            protection_areas = parse_static_protection(static_server, (maptype or {}).get("type", ""), mode, cps)
    restricted_areas = [
        area for area in combat_areas
        if not area["inverted"] and area["team"] == 0 and "flyablearea" not in area.get("name", "").lower()
    ]
    for vehicle in vehicles:
        if vehicle["team"] is None and vehicle["category"] in {"aa", "emplacement", "asset"}:
            if vehicle["cp"] is not None:
                vehicle["team"] = cp_teams.get(str(vehicle["cp"]))
            if vehicle["team"] is None:
                for area in protection_areas:
                    if point_in_polygon(vehicle["x"], vehicle["z"], area["points"]):
                        vehicle["team"] = area["team"]
                        break
    counts = Counter(v["category"] for v in vehicles)
    raw_type = (maptype or {}).get("type", "")
    display = layer_display_name(mode, raw_type, players)
    return {
        "id": layer_id,
        "levelId": level,
        "mode": mode,
        "modeLabel": PvP_MODES[mode],
        "players": players,
        "layerType": raw_type,
        "layerTypeLabel": display,
        "displayName": display,
        "name": display,
        "sizeKm": SIZE_KM_OVERRIDES.get(level, size_km(world)),
        "world": world,
        "night": night,
        "factions": {str(k): v for k, v in factions.items()},
        "tickets": tickets,
        "controlPoints": cps,
        "routes": routes,
        "protectionAreas": protection_areas,
        "restrictedAreas": restricted_areas,
        "caches": caches,
        "vehicles": vehicles,
        "vehicleAtStart": sum(1 for v in vehicles if v["atStart"]),
        "counts": dict(counts),
    }


def find_layers(level_dir: Path, desc: dict) -> list[tuple[str, int, dict | None]]:
    found: list[tuple[str, int, dict | None]] = []
    for mode in PvP_MODES:
        maptypes = desc["modes"].get(mode) or []
        listed = {int(mt["players"]): mt for mt in maptypes if mt.get("players", "").isdigit()}
        for players, mt in sorted(listed.items()):
            gpo = level_dir / "server.zip"
            found.append((mode, players, mt))
        if not listed:
            # No maptypes declared: fall back to actual layer folders.
            with zipfile.ZipFile(level_dir / "server.zip") as server:
                names = server.namelist()
            for name in names:
                m = re.match(rf"gamemodes/{mode}/(\d+)/gameplayobjects\.con$", name)
                if m:
                    found.append((mode, int(m.group(1)), None))
    return found


def extract_minimap(level: str, level_dir: Path, world: int) -> dict | None:
    img = None
    try:
        with zipfile.ZipFile(level_dir / "client.zip") as client:
            data = client.read("hud/minimap/ingamemap.dds")
        img = Image.open(io.BytesIO(data)).convert("RGB")
    except (KeyError, FileNotFoundError, zipfile.BadZipFile):
        # A few custom maps ship no in-game minimap. Fall back to the square
        # top-down area of the loading-screen overview.
        overviews = sorted((level_dir / "info").glob("mapOverview_*.png"))
        if overviews:
            img = Image.open(overviews[0]).convert("RGB")
            side = min(img.width, img.height)
            img = img.crop((0, 0, side, side))
    if img is None:
        return None
    if img.width != img.height:
        side = min(img.width, img.height)
        img = img.crop((0, 0, side, side))
    if img.width > 2048:
        img = img.resize((2048, 2048), Image.LANCZOS)
    elif img.width < 1024:
        img = img.resize((1024, 1024), Image.LANCZOS)
    MAPS_DIR.mkdir(parents=True, exist_ok=True)
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)
    webp = MAPS_DIR / f"{level}.webp"
    img.save(webp, "WEBP", quality=82, method=6)
    thumb = THUMBS_DIR / f"{level}.webp"
    img.resize((384, 384), Image.LANCZOS).save(thumb, "WEBP", quality=78, method=6)
    return {"image": webp.name, "thumb": thumb.name, "width": img.width, "height": img.height}


VEHICLE_ICON_DIR = "hud/texture/ingame/vehicles/icons/minimap/"
VEHICLE_ICONS = {
    "mbt": VEHICLE_ICON_DIR + "mini_tank_heavy.tga",
    "ifv": VEHICLE_ICON_DIR + "mini_ifv_heavy.tga",
    "apc": VEHICLE_ICON_DIR + "mini_apc_medium.tga",
    "jeep": VEHICLE_ICON_DIR + "mini_jep_light.tga",
    "logistics": VEHICLE_ICON_DIR + "mini_trk_logi.tga",
    "supply": VEHICLE_ICON_DIR + "mini_trk_supp.tga",
    "dirtbike": VEHICLE_ICON_DIR + "mini_civ_dirtbike.tga",
    "atv": VEHICLE_ICON_DIR + "mini_civ_atv.tga",
    "forklift": VEHICLE_ICON_DIR + "mini_civ_forklift.tga",
    "car": VEHICLE_ICON_DIR + "mini_civ_car.tga",
    "landrover": VEHICLE_ICON_DIR + "mini_jep_medium.tga",
    "tigr": VEHICLE_ICON_DIR + "mini_jep_heavy.tga",
    "tigr_rws": VEHICLE_ICON_DIR + "mini_jep_rws_mg.tga",
    "aa": VEHICLE_ICON_DIR + "mini_jep_aa.tga",
    "aa_static": VEHICLE_ICON_DIR + "mini_stw_aa_medium.tga",
    "artillery": VEHICLE_ICON_DIR + "mini_stw_artillery.tga",
    "emplacement": VEHICLE_ICON_DIR + "mini_stw_atgm.tga",
    "emplacement_mg": VEHICLE_ICON_DIR + "mini_stw_mg.tga",
    "emplacement_mortar": VEHICLE_ICON_DIR + "mini_stw_mortar.tga",
    "asset": VEHICLE_ICON_DIR + "firebase_mini_white.tga",
    "crate": VEHICLE_ICON_DIR + "mini_box_unarmed.tga",
    "recon": VEHICLE_ICON_DIR + "mini_rec_light.tga",
    "transport_heli": VEHICLE_ICON_DIR + "mini_the_medium.tga",
    "attack_heli": VEHICLE_ICON_DIR + "mini_ahe_heavy.tga",
    "jet": VEHICLE_ICON_DIR + "mini_jet_asf.tga",
    "bomber": VEHICLE_ICON_DIR + "mini_jet_figherbomber.tga",
    "boat": VEHICLE_ICON_DIR + "mini_shp_light.tga",
    "carrier": VEHICLE_ICON_DIR + "mini_shp_ssac.tga",
    "other": VEHICLE_ICON_DIR + "mini_misc_prbot.tga",
}

MARKER_ICONS = {
    "objective": "hud/texture/ingame/flags/icons/minimap/aas/minimap_objectiveattack.dds",
    "attack": "hud/texture/ingame/flags/icons/minimap/aas/minimap_attack.dds",
    "defend": "hud/texture/ingame/flags/icons/minimap/aas/minimap_defend.dds",
    "observe": "hud/texture/ingame/minimap/icons/unitspotted.dds",
    "lz": "hud/texture/ingame/minimap/icons/icon_lz.tga",
    "mine": "hud/texture/ingame/minimap/icons/icon_mine.tga",
    "repair": "hud/texture/ingame/minimap/icons/icon_repair.tga",
    "supply": "hud/texture/ingame/minimap/icons/icon_supply.tga",
    "mortar": "hud/texture/ingame/minimap/icons/icon_mortar.tga",
    "tow": "hud/texture/ingame/minimap/spotted/icon_atgmspotted.tga",
    "aa": "hud/texture/ingame/minimap/spotted/icon_antiairmissilespotted.tga",
    "fob": "hud/texture/ingame/minimap/spotted/icon_firebasespotted.tga",
    "rally": "hud/texture/ingame/minimap/spotted/icon_rallyspotted.tga",
    "cache": "hud/texture/ingame/minimap/icons/supplycrate.tga",
    "phase": "hud/texture/ingame/minimap/icons/icon_move.tga",
    "waypoint": "hud/texture/ingame/minimap/icons/icon_target.tga",
    "star": "hud/texture/ingame/minimap/icons/icon_reinforcements.tga",
    "cache_objective": "hud/texture/ingame/communication/rose/icons/spotted/objective.tga",
}

ORDER_NAMES = ["move", "attack", "defend", "repair", "build", "observe"]

UNIT_ICONS = {
    "inf": "hud/texture/ingame/minimap/icons/unitspotted.dds",
    "armor": "hud/texture/ingame/minimap/spotted/icon_tankspotted.tga",
    "recon": "hud/texture/ingame/minimap/spotted/icon_sniperspotted.tga",
    "air": "hud/texture/ingame/minimap/icons/icon_cas.tga",
    "hq": "hud/texture/ingame/minimap/spotted/icon_firebasespotted.tga",
    "mech": "hud/texture/ingame/minimap/spotted/icon_ifvspotted.tga",
    "support": "hud/texture/ingame/minimap/spotted/icon_supplyspotted.tga",
    "artillery": "hud/texture/ingame/minimap/icons/icon_artillery.tga",
}


def _save_asset(im: Image.Image, path: Path, size: int = 64, color_key: bool = True, key_black: bool = False, trim: bool = False) -> None:
    im = im.convert("RGBA")
    if key_black:
        # Vehicle glyphs must be pure silhouette: no black backing or outline remains.
        pixels = im.load()
        for y in range(im.height):
            for x in range(im.width):
                r, g, b, a = pixels[x, y]
                if r < 24 and g < 24 and b < 24:
                    pixels[x, y] = (0, 0, 0, 0)
    if color_key and im.getchannel("A").getextrema() == (255, 255):
        # A few old TGA glyphs use an opaque black background instead of alpha.
        pixels = im.load()
        for y in range(im.height):
            for x in range(im.width):
                r, g, b, a = pixels[x, y]
                if r + g + b < 12:
                    pixels[x, y] = (0, 0, 0, 0)
    if trim:
        bbox = im.getchannel("A").getbbox()
        if bbox:
            content = im.crop(bbox)
            scale = min((size * 0.92) / content.width, (size * 0.92) / content.height)
            content = content.resize(
                (max(1, round(content.width * scale)), max(1, round(content.height * scale))),
                Image.NEAREST,
            )
            canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
            canvas.alpha_composite(content, ((size - content.width) // 2, (size - content.height) // 2))
            im = canvas
    elif im.size != (size, size):
        im = im.resize((size, size), Image.NEAREST)
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "WEBP", lossless=True, quality=100)


MARKER_ALIASES = {
    "friendly_chevron": "hud/texture/ingame/minimap/objectives/icon_squad1.tga",
    "friendly_mortarstrike": "hud/texture/ingame/minimap/icons/icon_artillery.tga",
    "friendly_demolish": "hud/texture/ingame/minimap/objectives/icon_demolish.tga",
    "friendly_recon": "hud/texture/ingame/minimap/objectives/icon_recon.tga",
    "friendly_sniper": "hud/texture/ingame/minimap/objectives/icon_sniper.tga",
    "friendly_medic": "hud/texture/ingame/minimap/icons/icon_medic.tga",
    "friendly_reinforcements": "hud/texture/ingame/minimap/icons/icon_reinforcements.tga",
    "friendly_repaircrate": "hud/texture/ingame/minimap/icons/icon_repaircrate.tga",
    "friendly_buildfob": "hud/texture/ingame/minimap/objectives/icon_buildfob.tga",
    "friendly_minefield": "hud/texture/ingame/minimap/objectives/icon_buildminefield.tga",
    "friendly_mortarplacement": "hud/texture/ingame/minimap/objectives/icon_buildmortar.tga",
    "friendly_antiairmissile": "hud/texture/ingame/minimap/spotted/icon_antiairmissilealliedspotted.tga",
    "friendly_atgm": "hud/texture/ingame/minimap/spotted/icon_atgmalliedspotted.tga",
    "friendly_hmg": "hud/texture/ingame/minimap/spotted/icon_hmgalliedspotted.tga",
    "friendly_mortar": "hud/texture/ingame/minimap/spotted/icon_mortaralliedspotted.tga",
    "friendly_supply": "hud/texture/ingame/minimap/icons/icon_supply.tga",
    "friendly_forwardoutpost": "hud/texture/ingame/communication/rose/icons/spotted/forwardoutpost.tga",
    "friendly_repairdepot": "hud/texture/ingame/minimap/icons/repairdepot.tga",
    "friendly_uav": "hud/texture/ingame/minimap/icons/icon_uav.tga",
    "spotted_enemyforces": "hud/texture/ingame/minimap/spotted/icon_enemyforcesspotted.tga",
    "spotted_heavyat": "hud/texture/ingame/minimap/spotted/icon_heavyatspotted.tga",
    "spotted_sniper": "hud/texture/ingame/minimap/spotted/icon_sniperspotted.tga",
    "spotted_spotter": "hud/texture/ingame/minimap/spotted/icon_spotterspotted.tga",
    "spotted_saboteur": "hud/texture/ingame/minimap/spotted/icon_saboteurspotted.tga",
    "spotted_aav": "hud/texture/ingame/minimap/spotted/icon_aavspotted.tga",
    "spotted_apc": "hud/texture/ingame/minimap/spotted/icon_apcspotted.tga",
    "spotted_atgmvehicle": "hud/texture/ingame/minimap/spotted/icon_atgmvehiclespotted.tga",
    "spotted_ifv": "hud/texture/ingame/minimap/spotted/icon_ifvspotted.tga",
    "spotted_jeep": "hud/texture/ingame/minimap/spotted/icon_jeepspotted.tga",
    "spotted_tank": "hud/texture/ingame/minimap/spotted/icon_tankspotted.tga",
    "spotted_truck": "hud/texture/ingame/minimap/spotted/icon_truckspotted.tga",
    "spotted_firebase": "hud/texture/ingame/minimap/spotted/icon_firebasespotted.tga",
    "spotted_bunker": "hud/texture/ingame/minimap/spotted/icon_bunkerspotted.tga",
    "spotted_rally": "hud/texture/ingame/minimap/spotted/icon_rallyspotted.tga",
    "spotted_heavyaa": "hud/texture/ingame/minimap/spotted/icon_heavyaaspotted.tga",
    "spotted_antiairmissile": "hud/texture/ingame/minimap/spotted/icon_antiairmissilespotted.tga",
    "spotted_hmg": "hud/texture/ingame/minimap/spotted/icon_hmgspotted.tga",
    "spotted_atgm": "hud/texture/ingame/minimap/spotted/icon_atgmspotted.tga",
    "spotted_mortar": "hud/texture/ingame/minimap/spotted/icon_mortarspotted.tga",
    "spotted_objective": "hud/texture/ingame/minimap/spotted/icon_objectivespotted.tga",
    "spotted_mine": "hud/texture/ingame/communication/rose/icons/spotted/mines.tga",
    "spotted_razorwire": "hud/texture/ingame/minimap/spotted/icon_razorwirespotted.tga",
    "spotted_bridge": "hud/texture/ingame/minimap/spotted/icon_bridgespotted.tga",
    "spotted_destroyedbridge": "hud/texture/ingame/minimap/spotted/icon_destroyedbridgespotted.tga",
    "spotted_supply": "hud/texture/ingame/minimap/spotted/icon_supplyspotted.tga",
}


def extract_assets() -> dict:
    """Copy PR's HUD flags and minimap glyphs into the static dataset."""
    archive = PR_ROOT / "content" / "menu_client.zip"
    manifest: dict = {"factionFlags": {}, "cpFlags": {}, "scoreFlags": {}, "vehicles": {}, "vehicleTemplates": {}, "markers": {}, "squads": {}, "commander": ""}
    FLAGS_DIR.mkdir(parents=True, exist_ok=True)
    if not archive.exists():
        return manifest
    with zipfile.ZipFile(archive) as z:
        names = set(z.namelist())

        for name in names:
            m = re.match(r"External/flashmenu/images/joingame/flag_(\w+)\.png$", name)
            if m:
                key = m.group(1)
                im = Image.open(io.BytesIO(z.read(name)))
                out = FLAGS_DIR / f"{key}.webp"
                im.convert("RGBA").save(out, "WEBP", lossless=True, quality=100)
                manifest["factionFlags"][key] = f"flags/{out.name}"

        for name in names:
            m = re.match(r"hud/texture/ingame/flags/icons/minimap/([^/]+)/minimap_cp\.tga$", name)
            if m and m.group(1) not in {"aas", "supplyline", "neutral"}:
                key = m.group(1)
                im = Image.open(io.BytesIO(z.read(name)))
                out = FLAGS_DIR / f"cp_{key}.webp"
                _save_asset(im, out, trim=True)
                manifest["cpFlags"][key] = f"flags/{out.name}"

        neutral_name = "hud/texture/ingame/flags/icons/minimap/neutral/minimap_cp.tga"
        if neutral_name in names:
            _save_asset(Image.open(io.BytesIO(z.read(neutral_name))), FLAGS_DIR / "cp_neutral.webp", trim=True)
            manifest["cpFlags"]["neutral"] = "flags/cp_neutral.webp"

        for name in names:
            m = re.match(r"hud/texture/ingame/flags/icons/hud/score/([^/]+)/scoreboard_flag\.tga$", name)
            if not m:
                continue
            key = m.group(1)
            im = Image.open(io.BytesIO(z.read(name)))
            out = FLAGS_DIR / f"score_{key}.webp"
            _save_asset(im, out, key_black=True)
            manifest["scoreFlags"][key] = f"flags/{out.name}"

        for category, name in VEHICLE_ICONS.items():
            if name not in names:
                continue
            out = ICONS_DIR / "vehicles" / f"{category}.webp"
            icon = Image.open(io.BytesIO(z.read(name))).convert("RGBA")
            if icon.size != (32, 32):
                icon = icon.resize((32, 32), Image.NEAREST)
            _save_asset(icon, out, key_black=False, trim=False)
            manifest["vehicles"][category] = f"icons/vehicles/{out.name}"

        template_icons = ICONS_DIR / "vehicles"
        icon_cache: dict[str, str] = {}
        for archive_name in ("objects_vehicles_server.zip", "objects_weapons_server.zip"):
            archive_path = PR_ROOT / "content" / archive_name
            if not archive_path.exists():
                continue
            with zipfile.ZipFile(archive_path) as vehicles:
                for tweak_name in vehicles.namelist():
                    if not tweak_name.endswith(".tweak"):
                        continue
                    template_name = Path(tweak_name).stem
                    if classify(template_name) == "boat" and any(token in template_name.lower() for token in ("rib", "rhib")):
                        continue
                    tweak = vehicles.read(tweak_name).decode("latin-1")
                    icon_path = None
                    for line in tweak.splitlines():
                        if "miniMapIcon " in line:
                            icon_path = line.split()[-1].replace("\\", "/")
                            break
                    if not icon_path:
                        continue
                    icon_base = Path(icon_path).name
                    source_name = next(
                        (name for name in names if name.lower().endswith("/" + icon_base.lower())),
                        None,
                    )
                    if not source_name:
                        continue
                    if icon_base not in icon_cache:
                        icon = Image.open(io.BytesIO(z.read(source_name))).convert("RGBA")
                        if icon.size != (32, 32):
                            icon = icon.resize((32, 32), Image.NEAREST)
                        out = template_icons / f"template_{Path(icon_base).stem}.webp"
                        _save_asset(icon, out, key_black=False, trim=False)
                        icon_cache[icon_base] = f"icons/vehicles/{out.name}"
                    manifest["vehicleTemplates"][template_name] = icon_cache[icon_base]

        kit_icons = {
            "marksman": "kit_marksman_outline.tga",
            "sniper": "kit_sniper_outline.tga",
            "engineer": "kit_engineer_outline.tga",
            "riflemanat": "kit_at_outline.tga",
            "support": "kit_mg_outline.tga",
            "aa": "kit_aa_outline.tga",
            "at": "kit_ataa_outline.tga",
        }
        kit_fallback = None
        for template_name in kit_templates():
            parts = template_name.lower().split("_")
            token = next((part for part in parts if part in kit_icons), None)
            if not token:
                continue
            icon_name = "hud/texture/ingame/kits/icons/" + kit_icons[token]
            if icon_name not in names:
                continue
            out = ICONS_DIR / "vehicles" / f"kit_{token}.webp"
            icon = Image.open(io.BytesIO(z.read(icon_name))).convert("RGBA")
            if icon.size != (32, 32):
                icon = icon.resize((32, 32), Image.NEAREST)
            _save_asset(icon, out, key_black=False, trim=False)
            icon_path = f"icons/vehicles/{out.name}"
            manifest["vehicleTemplates"][template_name] = icon_path
            kit_fallback = icon_path
        if kit_fallback:
            manifest["vehicles"]["kit"] = kit_fallback

        commander_name = "hud/texture/ingame/player/icons/minimap/mini_commander2.dds"
        if commander_name in names:
            out = ICONS_DIR / "commander.webp"
            commander = Image.open(io.BytesIO(z.read(commander_name))).convert("RGBA")
            bbox = commander.getchannel("A").getbbox()
            if bbox:
                commander = commander.crop(bbox).resize((64, 64), Image.NEAREST)
                out.parent.mkdir(parents=True, exist_ok=True)
                commander.save(out, "WEBP", lossless=True, quality=100)
                manifest["commander"] = f"icons/{out.name}"

        for number in range(1, 10):
            name = f"hud/texture/ingame/player/icons/minimap/mini_squad_{number}_small.dds"
            if name not in names:
                continue
            out = ICONS_DIR / "squads" / f"{number}.webp"
            _save_asset(Image.open(io.BytesIO(z.read(name))), out, trim=True)
            manifest["squads"][str(number)] = f"icons/squads/{out.name}"

        orders_name = "nametag/commanderorders.dds"
        manifest["orders"] = {}
        if orders_name in names:
            atlas = Image.open(io.BytesIO(z.read(orders_name))).convert("RGBA")
            frames = []
            for i in range(atlas.width // 32):
                frame = atlas.crop((i * 32, 0, (i + 1) * 32, 32))
                if frame.getchannel("A").getbbox():
                    frames.append(frame)
            for i, frame in enumerate(frames[: len(ORDER_NAMES)]):
                key = ORDER_NAMES[i]
                out = ICONS_DIR / "orders" / f"{key}.webp"
                _save_asset(frame, out)
                manifest["orders"][key] = f"icons/orders/{out.name}"

    # Markers are standalone curated sprites in public/data/markers.json.
    # Extraction must never regenerate or rewrite their paths.
    markers_manifest = OUT_DIR / "markers.json"
    if markers_manifest.exists():
        manifest["markers"] = json.loads(markers_manifest.read_text(encoding="utf-8"))

    (OUT_DIR / "assets.json").write_text(json.dumps(manifest, separators=(",", ":")), encoding="utf-8")
    return manifest


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", default="")
    ap.add_argument("--skip-images", action="store_true")
    ap.add_argument("--skip-layers", action="store_true")
    args = ap.parse_args()

    only = {s.strip() for s in args.only.split(",") if s.strip()}
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    LAYERS_DIR.mkdir(parents=True, exist_ok=True)
    flag_names = load_flag_names()
    vehicle_names = load_vehicle_names()
    print(f"Localized flag names: {len(flag_names)}; vehicles: {len(vehicle_names)}", flush=True)
    assets = extract_assets()
    print(
        f"Assets: {len(assets['vehicles'])} vehicles, {len(assets['markers'])} markers, "
        f"{len(assets['cpFlags'])} CP flags, {len(assets['scoreFlags'])} score flags",
        flush=True,
    )

    level_dirs = sorted([
        d for d in LEVELS_DIR.iterdir()
        if d.is_dir() and d.name not in EXCLUDED_LEVELS
    ])
    if only:
        level_dirs = [d for d in level_dirs if d.name in only]

    existing_images = {}
    existing_index = OUT_DIR / "index.json"
    if args.skip_images and existing_index.exists():
        try:
            previous = json.loads(existing_index.read_text(encoding="utf-8"))
            existing_images = {m["id"]: m.get("images") for m in previous.get("maps", [])}
        except (ValueError, KeyError):
            existing_images = {}

    index = []
    all_templates = Counter()
    for i, level_dir in enumerate(level_dirs, 1):
        level = level_dir.name
        desc = parse_desc(level_dir)
        try:
            with zipfile.ZipFile(level_dir / "server.zip") as server:
                world = world_size(server)
                init_text = read_zip_text(server, "init.con") or ""
                factions = parse_factions(init_text)
        except (FileNotFoundError, zipfile.BadZipFile) as exc:
            print(f"[skip] {level}: {exc}", file=sys.stderr)
            continue

        layers_meta = []
        for mode, players, maptype in find_layers(level_dir, desc):
            if args.skip_layers:
                layers_meta.append({
                    "id": f"{level}__{mode.replace('gpm_', '')}__{players}",
                    "mode": mode, "modeLabel": PvP_MODES[mode], "players": players,
                    "name": layer_display_name(mode, (maptype or {}).get("type", ""), players),
                    "displayName": layer_display_name(mode, (maptype or {}).get("type", ""), players),
                    "layerType": (maptype or {}).get("type", ""),
                    "layerTypeLabel": layer_display_name(mode, (maptype or {}).get("type", ""), players),
                    "night": False,
                    "sizeKm": size_km(world),
                    "file": None, "vehicles": 0, "vehiclesAtStart": 0, "controlPoints": 0,
                })
                continue
            layer = build_layer(level, level_dir, mode, players, maptype, flag_names, vehicle_names)
            if not layer:
                continue
            path = LAYERS_DIR / f"{layer['id']}.json"
            path.write_text(json.dumps(layer, separators=(",", ":")), encoding="utf-8")
            for v in layer["vehicles"]:
                all_templates[v["template"]] += 1
            layers_meta.append({
                "id": layer["id"], "mode": mode, "modeLabel": layer["modeLabel"],
                "players": players, "name": layer["displayName"], "displayName": layer["displayName"],
                "layerType": layer["layerType"], "layerTypeLabel": layer["layerTypeLabel"],
                "night": bool(layer.get("night")),
                "sizeKm": layer["sizeKm"],
                "factions": layer["factions"],
                "tickets": layer["tickets"],
                "file": path.name, "vehicles": len(layer["vehicles"]),
                "vehiclesAtStart": layer["vehicleAtStart"],
                "controlPoints": len(layer["controlPoints"]),
                "routes": len(layer["routes"]),
                "world": layer["world"],
            })

        if not layers_meta:
            continue
        images = existing_images.get(level) if args.skip_images else extract_minimap(level, level_dir, world)
        map_world = max([l.get("world", world) for l in layers_meta] or [world])
        index.append({
            "id": level,
            "name": desc["name"],
            "world": map_world,
            "sizeKm": SIZE_KM_OVERRIDES.get(level, size_km(map_world)),
            "factions": {str(k): v for k, v in factions.items()},
            "images": images,
            "layers": layers_meta,
        })
        print(f"[{i}/{len(level_dirs)}] {level}: {len(layers_meta)} layers, {len(desc['name'])} chars", flush=True)

    index.sort(key=lambda m: m["name"].lower())
    if not args.skip_layers:
        (OUT_DIR / "index.json").write_text(json.dumps({
            "generated": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
            "modes": PvP_MODES,
            "maps": index,
        }, separators=(",", ":")), encoding="utf-8")

    with open(OUT_DIR / "vehicle-templates.txt", "w", encoding="utf-8") as fh:
        for tpl, count in sorted(all_templates.items()):
            fh.write(f"{classify(tpl):16s} {count:4d} {tpl}\n")

    print(f"\nMaps: {len(index)}  Layers: {sum(len(m['layers']) for m in index)}")
    print(f"Output: {OUT_DIR}")


if __name__ == "__main__":
    main()
