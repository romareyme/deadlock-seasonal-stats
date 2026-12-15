"""Build against preserved Deadlock 6913 layouts; never writes to the game directory."""
from pathlib import Path
import copy
import hashlib
import json
import re
import shutil
import struct
import sys
import xml.etree.ElementTree as ET
import zlib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent / 'tools'))
from kv3_material import Node, Reader, blocks, plain, serialize
from vpk_assets import index, extract

VERSION = '0.10.1'
GAME_VERSION = '6913'
GAME_BUILD = 27334807
PROTOCOL_VERSION = '100'
RUNTIME_SOURCE = 'source/seasonal_stats_v101.js'
ESCAPE_SOURCE = 'source/seasonal_stats_escape_v101.js'
ROSTER_SOURCE = 'source/seasonal_stats_roster_v101.js'
BRIDGE_SOURCE = 'source/bridge-v100.js'

# Where the static bridge is published. Override with:
#   python build.py --bridge https://example.com/some/path/
DEFAULT_BRIDGE = 'https://romareyme.github.io/deadlock-seasonal-stats/'
BRIDGE_PATTERN = re.compile(r'^https?://[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%-]+/$')

TEXT = '#ffefd7'
SOFT = '#ffefd7a6'
DIM = '#ffefd766'
LINE = '#ffefd714'
GREEN = '#69e799'
RED = '#ee5945'
TEAM1 = '#fbdca0'
TEAM2 = '#bdcbff'
POINTS = '#e6d38f'

PANEL_STYLE = ('flow-children: down; width: 100%; padding: 12px 14px; background-color: #10130d; '
               'border-top: 1px solid ' + LINE + ';')
PAGE_PANEL_STYLE = ('flow-children: down; width: 100%; padding: 14px 16px; background-color: #10130d; '
                    'border: 1px solid ' + LINE + '; border-radius: 6px;')

# Every id the Panorama script or the tests rely on must exist in the generated layout.
REQUIRED_IDS = [
    'SeasonalStats', 'SeasonalStatsRefresh', 'SeasonalStatsSeasons', 'SeasonalStatsHeroesTitle',
    'SeasonalStatsHeroesState', 'SeasonalStatsHeroes', 'SeasonalStatsHeroesCurrent', 'SeasonalStatsHeroesPrevious',
    'SeasonalStatsParty', 'SeasonalStatsPartyState', 'SeasonalStatsPartyMate0', 'SeasonalStatsPartyMate1',
    'SeasonalStatsPartyMate2', 'SeasonalStatsPartyBridge', 'SeasonalStatsOpen', 'SeasonalStatsUpdated',
    'SeasonalStatsBridge',
]
for _role in ('Current', 'Previous'):
    REQUIRED_IDS += [f'SeasonalStats{_role}{suffix}' for suffix in
                     ('Season', 'Value', 'Detail', 'RankName', 'RankImage', 'Remaining', 'FormRow', 'Points')]
    REQUIRED_IDS += [f'SeasonalStats{_role}Form{kind}{i}' for i in range(5) for kind in ('Win', 'Loss')]
for _side in ('Best', 'Worst'):
    for _i in range(3):
        REQUIRED_IDS += [f'SeasonalStats{_side}Name{_i}', f'SeasonalStats{_side}Value{_i}']

HUD_REQUIRED_IDS = ['SeasonalStatsTeamRank']
for _side in ('Team1', 'Team2'):
    HUD_REQUIRED_IDS += [f'SeasonalStatsTeamRank{_side}{suffix}' for suffix in ('Label', 'Image', 'Name', 'Points')]


def bridge_base():
    base = DEFAULT_BRIDGE
    if '--bridge' in sys.argv:
        base = sys.argv[sys.argv.index('--bridge') + 1]
    if not BRIDGE_PATTERN.match(base) or '"' in base or '<' in base or '>' in base or "'" in base or '\\' in base:
        raise SystemExit(f'bridge base must be an http(s) URL ending with "/", got: {base!r}')
    return base


def node(value):
    if isinstance(value, dict):
        return Node({key: node(item) for key, item in value.items()})
    if isinstance(value, list):
        return Node([node(item) for item in value])
    return Node(value)


def children(result, items):
    if len(items) == 1:
        result['child'] = items[0]
    elif items:
        result['vecChildren'] = items
    return result


def reference(value):
    if value.startswith('s2r://'):
        return dict(eType='REFERENCE_COMPILED', name=value[6:])
    return dict(eType='REFERENCE_PASSTHROUGH', name=value.removeprefix('file://'))


def ast(element):
    items = [ast(child) for child in element]
    tag = element.tag
    if tag == 'include':
        return dict(eType='INCLUDE', child=reference(element.attrib['src']), sourceLineColumn=[1, 1])
    if tag == 'script':
        return dict(eType='SCRIPT_BODY', name=element.text or '', sourceLineColumn=[1, 1])
    if tag in ('root', 'styles', 'scripts', 'snippets', 'snippet'):
        result = dict(eType=tag.upper())
        if tag == 'snippet':
            result['name'] = element.attrib['name']
    else:
        result = dict(eType='PANEL', name=tag)
        attrs = []
        for key, value in element.attrib.items():
            val = reference(value) if value.startswith(('s2r://', 'file://')) else dict(eType='PANEL_ATTRIBUTE_VALUE')
            if value and not value.startswith(('s2r://', 'file://')):
                val['name'] = value
            attrs.append(dict(eType='PANEL_ATTRIBUTE', name=key, child=val))
        items = attrs + items
    children(result, items)
    result['sourceLineColumn'] = [] if tag == 'root' else [1, 1]
    return result


def resource(version, parts):
    offset = 16 + 12 * len(parts)
    table, payload = bytearray(), bytearray()
    for tag, data in parts:
        padding = (-offset) % 4
        payload += b'\0' * padding
        offset += padding
        position = 16 + len(table)
        table += struct.pack('<4sII', tag, offset - position - 4, len(data))
        payload += data
        offset += len(data)
    return struct.pack('<IHHII', offset, 12, version, 8, len(parts)) + table + payload


def pack(files, target):
    groups = {}
    for path in files:
        folder, filename = path.rsplit('/', 1)
        name, extension = filename.rsplit('.', 1)
        groups.setdefault(extension, {}).setdefault(folder, []).append((name, path))
    tree, payload = bytearray(), bytearray()
    for extension, folders in sorted(groups.items()):
        tree += extension.encode() + b'\0'
        for folder, names in sorted(folders.items()):
            tree += folder.encode() + b'\0'
            for name, path in sorted(names):
                blob = files[path]
                tree += name.encode() + b'\0' + struct.pack('<IHHIIH', zlib.crc32(blob), 0, 0x7fff, len(payload), len(blob), 65535)
                payload += blob
            tree += b'\0'
        tree += b'\0'
    tree += b'\0'
    output = struct.pack('<7I', 0x55aa1234, 2, len(tree), len(payload), 0, 48, 0) + tree + payload
    output += hashlib.md5(tree).digest() + hashlib.md5(b'').digest()
    output += hashlib.md5(output).digest()
    target.write_bytes(output)
    entries, data, end = index(target)
    assert set(entries) == set(files)
    for key, blob in files.items():
        assert extract(target, entries[key], data, end) == blob


def edit_info(path, source, compiler, fingerprint, guid):
    deps = []
    for filename, exists in [(path, True), (path.rsplit('.', 1)[0] + '.v' + path.rsplit('.', 1)[1], False)]:
        deps.append(dict(m_RelativeFilename=filename, m_SearchPath='citadel',
                         m_nFileCRC=zlib.crc32(source) if exists else 0,
                         m_bOptional=not exists, m_bFileExists=exists, m_bIsGameFile=False))
    return serialize(node(dict(m_InputDependencies=deps, m_AdditionalInputDependencies=[],
        m_ArgumentDependencies=[], m_SpecialDependencies=[dict(m_String='Panorama Layout Compiler Version' if compiler == 'CompilePanorama' else 'JavaScript Compiler Version',
        m_CompilerIdentifier=compiler, m_nFingerprint=fingerprint, m_nUserData=0)],
        m_SpecialInputDependencies=[], m_AdditionalRelatedFiles=[], m_ChildResourceList=[],
        m_WeakReferenceList=[], m_SearchableUserData=dict(IsChildResource=0),
        m_SubassetReferences=None, m_SubassetDefinitions=None)), guid)


def add_label(parent, text, style, id=None, **attrs):
    data = {'text': text, 'style': style}
    if id:
        data['id'] = id
    data.update({key.replace('_', '-'): value for key, value in attrs.items()})
    return ET.SubElement(parent, 'Label', data)


def add_panel(parent, style, id=None, **attrs):
    data = {'style': style}
    if id:
        data['id'] = id
    data.update({key.replace('_', '-'): value for key, value in attrs.items()})
    return ET.SubElement(parent, 'Panel', data)


def secondary_button(parent, id, caption, activate, active=False, width=None, extra=''):
    style = ('margin: 0px; padding: 0px 8px; height: 24px; border-width: 1px; border-radius: 4px; '
             'vertical-align: center;' + extra)
    if width:
        style += f' width: {width};'
    button = ET.SubElement(parent, 'Button', {
        'id': id, 'class': 'SecondaryButton light' if active else 'SecondaryButton',
        'onactivate': activate, 'style': style,
    })
    add_label(button, caption, 'font-size: 11px; font-family: sans; font-weight: semi-bold; margin-bottom: 0px;')
    return button


def build_stats_panel():
    stats = ET.Element('Panel', {'id': 'SeasonalStats', 'style': PANEL_STYLE})

    header = add_panel(stats, 'flow-children: right; width: 100%;')
    add_label(header, 'СТАТИСТИКА СЕЗОНА',
              f'font-size: 12px; font-weight: bold; letter-spacing: 1px; color: {GREEN}; '
              'width: fill-parent-flow(1.0); vertical-align: center;')
    refresh = ET.SubElement(header, 'Button', {
        'id': 'SeasonalStatsRefresh', 'class': 'SecondaryButton light',
        'onactivate': '$.GetContextPanel().SeasonalStatsRefresh();',
        'style': 'margin: 0px; padding: 0px 10px; height: 28px; border-width: 1px; border-radius: 4px; vertical-align: center;',
    })
    add_label(refresh, '↻ Обновить', 'font-size: 12px; font-family: sans; font-weight: semi-bold; margin-bottom: 0px;')

    seasons = add_panel(stats, 'flow-children: right; width: 100%; margin-top: 10px;', id='SeasonalStatsSeasons')
    for role, caption in [('Current', 'ТЕКУЩИЙ СЕЗОН'), ('Previous', 'ПРОШЛЫЙ СЕЗОН')]:
        pad = 'padding-right: 4px;' if role == 'Current' else 'padding-left: 4px;'
        column = add_panel(seasons, f'flow-children: down; width: 50%; {pad}')
        tile = add_panel(column, 'flow-children: down; width: 100%; padding: 8px 9px; '
                                 'background-color: #ffefd70a; border-radius: 6px;')
        caption_row = add_panel(tile, 'flow-children: right; width: 100%;')
        add_label(caption_row, caption,
                  'font-size: 10px; font-weight: bold; letter-spacing: 0.6px; color: #ffefd780; '
                  'width: fill-parent-flow(1.0); vertical-align: center;')
        add_label(caption_row, '', f'font-size: 10px; font-weight: semi-bold; color: {GREEN}; text-align: right; '
                                   'vertical-align: center;', id=f'SeasonalStats{role}Remaining')
        add_label(tile, '…', f'font-size: 14px; font-weight: bold; color: {TEXT}; width: 100%; margin-top: 2px; '
                             'text-overflow: ellipsis; white-space: nowrap;', id=f'SeasonalStats{role}Season')
        rank_row = add_panel(tile, 'flow-children: right; width: 100%; margin-top: 6px;')
        ET.SubElement(rank_row, 'Image', {
            'id': f'SeasonalStats{role}RankImage', 'visible': 'false', 'hittest': 'false',
            'scaling': 'stretch-to-fit-preserve-aspect',
            'style': 'width: 50px; height: 42px; vertical-align: center; margin-right: 6px;',
        })
        numbers = add_panel(rank_row, 'flow-children: down; width: fill-parent-flow(1.0); vertical-align: center;')
        add_label(numbers, '—', f'font-size: 21px; font-weight: bold; color: {TEXT};', id=f'SeasonalStats{role}Value')
        add_label(numbers, '—', f'font-size: 12px; font-weight: semi-bold; color: #ffefd7cc; width: 100%; '
                                 'text-overflow: ellipsis; white-space: nowrap;', id=f'SeasonalStats{role}RankName')
        add_label(numbers, '', f'font-size: 10px; font-weight: semi-bold; color: {POINTS}; width: 100%; '
                              'margin-top: 1px; white-space: nowrap; text-overflow: ellipsis;',
                  id=f'SeasonalStats{role}Points', visible='false')
        add_label(tile, 'Загрузка…', f'font-size: 11px; color: {SOFT}; width: 100%; margin-top: 4px; white-space: normal;',
                  id=f'SeasonalStats{role}Detail')
        form = add_panel(tile, 'flow-children: right; width: 100%; margin-top: 5px; height: 12px;',
                         id=f'SeasonalStats{role}FormRow', visible='false')
        add_label(form, 'Последние матчи', f'font-size: 10px; color: {DIM}; vertical-align: center; margin-right: 5px;')
        for i in range(5):
            add_panel(form, f'width: 10px; height: 4px; border-radius: 2px; background-color: {GREEN}; '
                            'margin-right: 2px; vertical-align: center;', id=f'SeasonalStats{role}FormWin{i}', visible='false')
            add_panel(form, f'width: 10px; height: 4px; border-radius: 2px; background-color: {RED}; '
                            'margin-right: 2px; vertical-align: center;', id=f'SeasonalStats{role}FormLoss{i}', visible='false')

    hero_head = add_panel(stats, 'flow-children: right; width: 100%; margin-top: 10px;')
    add_label(hero_head, 'Герои · текущий сезон',
              f'font-size: 12px; font-weight: bold; color: {TEXT}; width: fill-parent-flow(1.0); '
              'vertical-align: center; text-overflow: ellipsis; white-space: nowrap;', id='SeasonalStatsHeroesTitle')
    secondary_button(hero_head, 'SeasonalStatsHeroesCurrent', 'Текущий',
                     "$.GetContextPanel().SeasonalStatsHeroes('current');", active=True)
    secondary_button(hero_head, 'SeasonalStatsHeroesPrevious', 'Прошлый',
                     "$.GetContextPanel().SeasonalStatsHeroes('previous');", extra=' margin-left: 4px;')
    add_label(stats, 'Минимум 10 матчей на герое за сезон',
              f'font-size: 10px; color: {DIM}; margin-top: 2px; width: 100%; white-space: normal;',
              id='SeasonalStatsHeroesState')

    heroes = add_panel(stats, 'flow-children: right; width: 100%; margin-top: 5px;', id='SeasonalStatsHeroes')
    for side, heading, color, pad in [('Best', 'ЛУЧШИЕ', GREEN, 'padding-right: 8px;'),
                                      ('Worst', 'ХУДШИЕ', RED, 'padding-left: 8px;')]:
        column = add_panel(heroes, f'flow-children: down; width: 50%; {pad}')
        add_label(column, heading, f'font-size: 10px; font-weight: bold; letter-spacing: 0.6px; color: {color}; margin-bottom: 3px;')
        for i in range(3):
            row = add_panel(column, 'flow-children: right; width: 100%; height: 21px;')
            add_label(row, '—', f'font-size: 12px; color: {TEXT}; width: 55%; vertical-align: center; '
                                'text-overflow: ellipsis; white-space: nowrap;', id=f'SeasonalStats{side}Name{i}')
            add_label(row, '', f'font-size: 11px; color: {SOFT}; width: 45%; text-align: right; '
                               'vertical-align: center; white-space: nowrap;', id=f'SeasonalStats{side}Value{i}')

    party = add_panel(stats, 'flow-children: down; width: 100%; margin-top: 10px; padding-top: 8px; '
                             f'border-top: 1px solid {LINE};', id='SeasonalStatsParty')
    party_head = add_panel(party, 'flow-children: right; width: 100%;')
    add_label(party_head, 'ПАТИ', f'font-size: 10px; font-weight: bold; letter-spacing: 0.8px; color: {GREEN}; '
                                  'margin-right: 8px; vertical-align: center;')
    add_label(party_head, 'Ожидание игрока…', f'font-size: 11px; color: {SOFT}; width: fill-parent-flow(1.0); '
                                              'vertical-align: center; white-space: normal;', id='SeasonalStatsPartyState')
    for i in range(3):
        add_label(party, '', f'font-size: 12px; color: {TEXT}; width: 100%; margin-top: 3px; '
                             'text-overflow: ellipsis; white-space: nowrap;', id=f'SeasonalStatsPartyMate{i}')
    ET.SubElement(party, 'CitadelHTMLPanel', {
        'id': 'SeasonalStatsPartyBridge', 'visible': 'false', 'hittest': 'false', 'acceptsfocus': 'false',
        'style': 'width: 260px; height: 24px; opacity: 1; margin-top: 2px;',
    })

    ET.SubElement(stats, 'CitadelButton', {
        'id': 'SeasonalStatsOpen', 'class': 'CTA Medium', 'enabled': 'false', 'text': 'Открыть Statlocker ↗',
        'onactivate': '$.GetContextPanel().SeasonalStatsOpen();',
        'style': 'width: 100%; margin-top: 12px; horizontal-align: center;',
    })
    add_label(stats, f'Seasonal Stats {VERSION} · Deadlock API',
              f'font-size: 10px; color: {DIM}; margin-top: 6px; width: 100%; text-align: center;',
              id='SeasonalStatsUpdated')
    ET.SubElement(stats, 'CitadelHTMLPanel', {
        'id': 'SeasonalStatsBridge', 'visible': 'false', 'hittest': 'false', 'acceptsfocus': 'false',
        'style': 'width: 260px; height: 24px; opacity: 1; margin-top: 4px;',
    })
    return stats


def build_team_rank_panel():
    # Shown at the top of Escape menu -> Players tab, above the two team rosters.
    panel = ET.Element('Panel', {
        'id': 'SeasonalStatsTeamRank', 'visible': 'false', 'hittest': 'false', 'hittestchildren': 'false',
        'style': 'flow-children: right; width: 400px; horizontal-align: right; margin-right: 16px; margin-bottom: 8px;',
    })
    for side, caption, color, radius in [
        ('Team1', 'КОМАНДА 1', TEAM1, 'border-radius: 4px 0px 0px 4px;'),
        ('Team2', 'КОМАНДА 2', TEAM2, 'border-radius: 0px 4px 4px 0px;'),
    ]:
        card = add_panel(panel, 'flow-children: down; width: 50%; padding: 5px 10px; background-color: #10130de6; '
                                f'{radius} border-left: 3px solid {color};')
        add_label(card, caption, f'font-size: 10px; font-weight: bold; letter-spacing: 0.5px; color: {color}; '
                                 'width: 100%; text-overflow: ellipsis; white-space: nowrap;',
                  id=f'SeasonalStatsTeamRank{side}Label')
        row = add_panel(card, 'flow-children: right; width: 100%; margin-top: 2px;')
        ET.SubElement(row, 'Image', {
            'id': f'SeasonalStatsTeamRank{side}Image', 'visible': 'false', 'hittest': 'false',
            'scaling': 'stretch-to-fit-preserve-aspect',
            'style': 'width: 28px; height: 24px; margin-right: 6px; vertical-align: center;',
        })
        column = add_panel(row, 'flow-children: down; width: fill-parent-flow(1.0); vertical-align: center;')
        add_label(column, '—', f'font-size: 13px; font-weight: bold; color: {TEXT}; width: 100%; '
                               'text-overflow: ellipsis; white-space: nowrap;',
                  id=f'SeasonalStatsTeamRank{side}Name')
        add_label(column, '', f'font-size: 11px; color: {SOFT}; width: 100%; white-space: nowrap;',
                  id=f'SeasonalStatsTeamRank{side}Points')
    return panel


def check_ids(element, required):
    ids = [item.attrib['id'] for item in element.iter() if 'id' in item.attrib]
    assert len(ids) == len(set(ids)), 'duplicate ids in generated panel'
    missing = sorted(set(required) - set(ids))
    assert not missing, f'missing required ids: {missing}'


def main():
    source_dir = ROOT / 'source/panorama'
    compiled = ROOT / 'compiled'
    dist = ROOT / 'dist'
    dist.mkdir(exist_ok=True)
    # Generated sources are rebuilt from scratch so removed panels/scripts never linger in the VPK.
    shutil.rmtree(source_dir, ignore_errors=True)
    shutil.rmtree(compiled, ignore_errors=True)
    for folder in ('layout', 'scripts'):
        (source_dir / folder).mkdir(parents=True, exist_ok=True)
    card_name = 'profile_card'
    context_name = 'citadel_ui_context_menu_player'
    page_name = 'citadel_db_page_profile'
    stats = build_stats_panel()
    check_ids(stats, REQUIRED_IDS)

    scripts = ET.Element('scripts')
    ET.SubElement(scripts, 'include', {'src': 's2r://panorama/scripts/seasonal_stats.vjs'})

    card = ET.parse(ROOT / f'decompiled/panorama/layout/{card_name}.xml')
    ET.SubElement(card.getroot().find('CitadelProfileCard'), 'Label', {
        'id': 'SeasonalStatsAccount', 'text': '{i:r:account_id}', 'hittest': 'false',
        'style': 'visibility: collapse; width: 0px; height: 0px;'
    })
    card.getroot().insert(1, copy.deepcopy(scripts))
    card_stats = copy.deepcopy(stats)
    card_stats.set('visible', 'false')
    card.getroot().find('CitadelProfileCard/Panel[@id="MiniProfileContainer"]').append(card_stats)

    page = ET.parse(ROOT / f'decompiled/panorama/layout/{page_name}.xml')
    page.getroot().insert(1, copy.deepcopy(scripts))
    page_root = page.getroot().find('CitadelProfilePage')
    ET.SubElement(page_root, 'Label', {
        'id': 'SeasonalStatsAccount', 'text': '{i:r:account_id}', 'hittest': 'false',
        'style': 'visibility: collapse; width: 0px; height: 0px;'
    })
    left = page_root.find('.//Panel[@class="LeftPanel"]')
    assert left is not None
    page_stats = copy.deepcopy(stats)
    page_stats.set('style', PAGE_PANEL_STYLE)
    host = ET.SubElement(left, 'Panel', {
        'id': 'SeasonalStatsHost',
        'style': 'flow-children: down; width: 100%; padding-right: 16px; z-index: 10;',
    })
    host.append(page_stats)

    # Top bar only hosts the invisible roster capture script; no HUD overlay is added.
    hud_name = 'citadel_hud_top_bar'
    hud = ET.parse(ROOT / f'decompiled/panorama/layout/{hud_name}.xml')
    hud_scripts = ET.Element('scripts')
    ET.SubElement(hud_scripts, 'include', {'src': 's2r://panorama/scripts/seasonal_stats_roster.vjs'})
    hud.getroot().insert(1, hud_scripts)

    # Escape menu -> Players tab: team rank panel goes above the two team rosters.
    escape_name = 'hud_escape_menu'
    escape = ET.parse(ROOT / f'decompiled/panorama/layout/{escape_name}.xml')
    escape_scripts = ET.Element('scripts')
    ET.SubElement(escape_scripts, 'include', {'src': 's2r://panorama/scripts/seasonal_stats_escape.vjs'})
    escape.getroot().insert(1, escape_scripts)
    players_tab = escape.getroot().find('.//TabContents[@id="PlayersTabContents"]')
    assert players_tab is not None
    escape_panel = build_team_rank_panel()
    check_ids(escape_panel, HUD_REQUIRED_IDS)
    players_tab.insert(0, escape_panel)
    # The collapsed HTML bridge sits directly in the Escape menu root (like other HUD HTML panels),
    # so it still loads while the visual panel is hidden until the first response arrives.
    escape_root = escape.getroot().find('CitadelHudEscapeMenu')
    assert escape_root is not None
    ET.SubElement(escape_root, 'CitadelHTMLPanel', {
        'id': 'SeasonalStatsRankBridge', 'visible': 'false', 'hittest': 'false', 'acceptsfocus': 'false',
        'style': 'width: 260px; height: 24px; visibility: collapse;',
    })
    for name, tree in [(card_name, card), (page_name, page), (hud_name, hud), (escape_name, escape)]:
        ET.indent(tree, space='\t')
        tree.write(source_dir / f'layout/{name}.xml', encoding='utf-8', xml_declaration=False)

    bridge = (ROOT / 'source/bridge.js').read_text(encoding='utf-8').split('if (typeof module')[0].strip()
    rank_catalog = json.loads((ROOT / 'reference/ranks.json').read_text(encoding='utf-8-sig'))
    rank_names = [''] * 12
    for rank in rank_catalog:
        if 0 <= rank['tier'] <= 11:
            rank_names[rank['tier']] = rank['name']
    assert all(rank_names)

    def expand(source_name):
        source = (ROOT / source_name).read_text(encoding='utf-8')
        assert source.count('__BRIDGE_BASE__') == 1, 'bridge base placeholder must appear exactly once'
        assert source.count('__RANK_NAMES__') == 1, 'rank names placeholder must appear exactly once'
        return (source.replace('__RANK_NAMES__', json.dumps(rank_names, ensure_ascii=False))
            .replace('__BRIDGE_BASE__', bridge_base()))

    runtime = expand(RUNTIME_SOURCE)
    if '--probe' in sys.argv:
        runtime = runtime.rsplit('}());', 1)[0] + (ROOT / 'source/probe.js').read_text(encoding='utf-8') + '\n}());'
    (source_dir / 'scripts/seasonal_stats.js').write_text(runtime, encoding='utf-8')
    (source_dir / 'scripts/seasonal_stats_escape.js').write_text(expand(ESCAPE_SOURCE), encoding='utf-8')
    (source_dir / 'scripts/seasonal_stats_roster.js').write_text((ROOT / ROSTER_SOURCE).read_text(encoding='utf-8'), encoding='utf-8')
    sample = dict(blocks((ROOT / 'stock/panorama/layout/profile_card.vxml_c').read_bytes()))
    guid = Reader(sample[b'LaCo']).guid
    files = {}
    for path in sorted(source_dir.rglob('*')):
        if not path.is_file():
            continue
        if path.name == 'citadel_ui_context_menu_player.xml':
            continue
        relative = path.relative_to(ROOT / 'source').as_posix()
        data = path.read_bytes()
        if path.suffix == '.xml':
            parsed = dict(m_AST=dict(m_pRoot=ast(ET.fromstring(data))))
            laco = serialize(node(parsed), guid)
            assert plain(Reader(laco).root) == parsed
            blob = resource(3, [(b'RED2', edit_info(relative, data, 'CompilePanorama', 14, guid)),
                (b'DATA', struct.pack('<IH', zlib.crc32(data), 0)), (b'LaCo', laco)])
        else:
            assert path.suffix == '.js'
            blob = resource(4, [(b'RED2', edit_info(relative, data, 'CompileJavaScript', 4, guid)), (b'DATA', data)])
        output = str(Path(relative).with_suffix('.v' + path.suffix[1:] + '_c')).replace('\\', '/')
        files[output] = blob
        dest = compiled / output
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(blob)
    # The published bridge script is always a byte-for-byte copy of the source.
    (ROOT / 'https-bridge/dist/bridge-v100.js').write_bytes((ROOT / BRIDGE_SOURCE).read_bytes())
    target = dist / 'pak80_dir.vpk'
    pack(files, target)
    sha = hashlib.sha256(target.read_bytes()).hexdigest()
    (dist / 'SHA256.txt').write_text(sha + '  pak80_dir.vpk\n')
    report = dict(version=VERSION, game_version=GAME_VERSION, game_build=GAME_BUILD, protocol=PROTOCOL_VERSION,
                  bridge=bridge_base(), vpk=target.name, sha256=sha,
                  files={key: hashlib.sha256(value).hexdigest() for key, value in files.items()},
                  archive_roundtrip=True, resource_roundtrip=True, in_game_tested=False)
    (dist / 'verification.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
