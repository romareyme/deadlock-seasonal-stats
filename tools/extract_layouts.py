"""Refresh the preserved Deadlock base layouts from a local game install.

Usage:
    python tools/extract_layouts.py [--game <Deadlock root or game/citadel dir>]

The mod never reads the game at build time; this helper only updates the
checked-in base layouts in seasonal-stats/decompiled and seasonal-stats/stock
when Deadlock ships a new UI build.
"""
from pathlib import Path
import argparse
import os
import re
import sys

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from kv3_material import blocks, Reader, plain
from vpk_assets import extract, index

LAYOUTS = ('citadel_db_page_profile', 'citadel_ui_context_menu_player', 'hud_escape_menu', 'citadel_hud_top_bar', 'profile_card')
CANDIDATES = (
    r'C:\Steam\steamapps\common\Deadlock',
    r'D:\Steam\steamapps\common\Deadlock',
    r'E:\Steam\steamapps\common\Deadlock',
    r'C:\Program Files (x86)\Steam\steamapps\common\Deadlock',
)


def find_vpk(game):
    if game:
        base = Path(game)
        for candidate in (base / 'game/citadel/pak01_dir.vpk', base / 'citadel/pak01_dir.vpk', base / 'pak01_dir.vpk', base):
            if candidate.is_file() and candidate.name == 'pak01_dir.vpk':
                return candidate
        raise SystemExit(f'pak01_dir.vpk not found under {base}')
    env = os.environ.get('DEADLOCK_GAME')
    for candidate in ((Path(env) if env else None), *(Path(item) for item in CANDIDATES)):
        if not candidate:
            continue
        for vpk in (candidate / 'game/citadel/pak01_dir.vpk', candidate / 'citadel/pak01_dir.vpk'):
            if vpk.is_file():
                return vpk
    raise SystemExit('Deadlock install not found; pass --game <Deadlock root>')


def kids(node):
    out = []
    if isinstance(node, dict):
        child = node.get('child')
        if isinstance(child, dict):
            out.append(child)
        elif isinstance(child, list):
            out.extend(child)
        children = node.get('vecChildren')
        if isinstance(children, list):
            out.extend(children)
    return out


def escape(value):
    return value.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')


def dump(node, indent=0):
    kind = node.get('eType')
    pad = '\t' * indent
    if kind == 'PANEL':
        attrs, children = [], []
        for child in kids(node):
            if child.get('eType') == 'PANEL_ATTRIBUTE':
                value = child.get('child')
                if isinstance(value, list):
                    value = value[0] if value else {}
                name = value.get('name', '') if isinstance(value, dict) else ''
                if isinstance(value, dict) and value.get('eType') == 'REFERENCE_COMPILED':
                    name = 's2r://' + name
                attrs.append(f'{child["name"]}="{escape(name)}"')
            else:
                children.append(child)
        suffix = (' ' + ' '.join(attrs)) if attrs else ''
        tag = node['name']
        if not children:
            return [f'{pad}<{tag}{suffix} />']
        lines = [f'{pad}<{tag}{suffix}>']
        for child in children:
            lines += dump(child, indent + 1)
        lines.append(f'{pad}</{tag}>')
        return lines
    if kind == 'INCLUDE':
        reference = node['child']
        src = reference['name']
        if reference.get('eType') == 'REFERENCE_COMPILED' and not src.startswith('s2r://'):
            src = 's2r://' + src
        return [f'{pad}<include src="{escape(src)}" />']
    if kind == 'SCRIPT_BODY':
        return [f'{pad}<script>{node.get("name", "")}</script>']
    if kind in ('ROOT', 'STYLES', 'SCRIPTS', 'SNIPPETS'):
        tag = kind.lower()
        lines = [f'{pad}<{tag}>']
        for child in kids(node):
            lines += dump(child, indent + 1)
        lines.append(f'{pad}</{tag}>')
        return lines
    if kind == 'SNIPPET':
        lines = [f'{pad}<snippet name="{escape(node["name"])}">']
        lines += dump(node['child'], indent + 1)
        lines.append(f'{pad}</snippet>')
        return lines
    raise ValueError(f'unsupported AST node: {kind}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--game', help='Deadlock install root or game/citadel directory')
    args = parser.parse_args()
    vpk = find_vpk(args.game)
    entries, data, end = index(vpk)
    header = '<!-- Extracted from the Deadlock client with tools/extract_layouts.py -->'
    steam = vpk.with_name('steam.inf')
    if steam.is_file():
        info = dict(line.split('=', 1) for line in steam.read_text(encoding='utf-8', errors='replace').splitlines() if '=' in line)
        version, date = info.get('ClientVersion', '?'), info.get('VersionDate', '?')
        header = f'<!-- Deadlock client {version} ({date}); extracted with tools/extract_layouts.py -->'
    decompiled = ROOT / 'seasonal-stats/decompiled/panorama/layout'
    stock = ROOT / 'seasonal-stats/stock/panorama/layout'
    for name in LAYOUTS:
        key = f'panorama/layout/{name}.vxml_c'
        blob = extract(vpk, entries[key], data, end)
        if name == 'profile_card':
            stock.mkdir(parents=True, exist_ok=True)
            (stock / f'{name}.vxml_c').write_bytes(blob)
        root = plain(Reader(dict(blocks(blob))[b'LaCo']).root)
        text = header + '\n' + '\n'.join(dump(root['m_AST']['m_pRoot'])) + '\n'
        # Every dumped document must be valid XML that round-trips through ElementTree.
        import xml.etree.ElementTree as ET
        ET.fromstring(text)
        decompiled.mkdir(parents=True, exist_ok=True)
        (decompiled / f'{name}.xml').write_text(text, encoding='utf-8', newline='\n')
        print(f'{name}: {len(blob)} bytes -> {len(text)} chars')


if __name__ == '__main__':
    main()
