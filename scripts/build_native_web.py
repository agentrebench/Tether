"""Bundle the syntax worker from locked, already installed desktop dependencies."""
from pathlib import Path
import json
import shutil
import tempfile
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def build_syntax(vendor: Path):
    vendor.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        metadata = Path(tmp) / "worker.json"
        bundle = Path(tmp) / "worker.js"
        subprocess.run([str(ROOT / 'desktop/node_modules/.bin/esbuild'),
                    str(ROOT / 'native/web/highlight-worker.entry.js'), '--bundle', '--minify', '--conditions=worker',
                    '--format=iife', '--target=safari17', f'--metafile={metadata}', f'--outfile={bundle}'],
                    cwd=ROOT, check=True)
        inputs = json.loads(metadata.read_text())["inputs"]
        source = json.dumps(bundle.read_text())
    (vendor / 'highlight-source.js').write_text('window.tetherSyntaxWorkerSource=' + source + ';\n')
    modules = ROOT / 'desktop/node_modules'
    licenses = []
    for name in sorted({file.split('/')[2] for file in inputs if file.startswith('desktop/node_modules/')}):
        folder = modules / name
        license_file = next(path for path in folder.iterdir()
                            if path.is_file() and path.stem.lower() in ('license', 'licence'))
        licenses.append(f'{name}\n\n{license_file.read_text()}')
    (vendor / 'worker-LICENSES.txt').write_text('\n\n'.join(licenses))


def copy_squid(web: Path):
    source = ROOT / 'emote_assets/Tether_Sea_Mascot_Assets/squid'
    (web / 'squid').mkdir(exist_ok=True)
    for state in ('idle', 'thinking', 'working', 'waiting', 'success'):
        shutil.copy2(source / f'{state}.svg', web / 'squid')
