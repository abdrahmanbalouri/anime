import argparse
from http.client import HTTPException
import json
from pathlib import Path
import shutil
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import urlopen

from artwork import CUBISM_CORE_FILE, CUBISM_RUNTIMES, asset_exists, download_portrait, model_files, model_path, reference_path
from stt import MODEL_DIR, available


ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
PIPER = "https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US"
CUBISM_CORE_MIRROR = "https://cdn.jsdelivr.net/npm/@hazart-pkg/live2d-core@1.0.1/live2dcubismcore.js"


def download(url, destination, *, required_symbols=()):
    if asset_exists(destination):
        return
    print(f"Downloading {destination.name} from {urlsplit(url).hostname}", flush=True)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            with urlopen(url, timeout=30) as response:
                shutil.copyfileobj(response, stream)
            stream.close()
            if not asset_exists(temporary):
                raise OSError(f"{destination.name} download was empty")
            if required_symbols:
                script = temporary.read_bytes()
                if script.lstrip().startswith(b"<") or any(symbol not in script for symbol in required_symbols):
                    raise ValueError(f"{destination.name} download did not contain Cubism Core JavaScript")
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)


def speech():
    if not available():
        from faster_whisper.utils import download_model

        print("Downloading faster-whisper base.en", flush=True)
        download_model("base.en", output_dir=str(MODEL_DIR))

    for voice in ("joe", "ryan", "amy"):
        name = f"en_US-{voice}-medium.onnx"
        directory = ROOT / "models/piper"
        for asset in (name, f"{name}.json"):
            download(f"{PIPER}/{voice}/medium/{asset}", directory / asset)
        download(f"{PIPER}/{voice}/medium/MODEL_CARD", directory / f"{voice}-MODEL_CARD")


def portraits():
    failed = []
    characters = json.loads((ROOT / "characters.json").read_text(encoding="utf-8"))
    for character in characters.values():
        if not (character.get("portrait_url") or character.get("portrait_anime")) or reference_path(STATIC, character):
            continue
        try:
            path = download_portrait(STATIC, character)
            print(f"Saved {character['name']} to {path.relative_to(ROOT)}", flush=True)
        except (OSError, RuntimeError) as exc:
            print(f"Missing {character['name']} artwork at static/{character['reference']} ({exc})", flush=True)
            failed.append(character["name"])
    if failed:
        raise RuntimeError(f"Missing portraits for {', '.join(failed)}")


def download_from(sources, destination, *, required_symbols=()):
    if asset_exists(destination):
        return
    errors = []
    for url in sources:
        try:
            download(url, destination, required_symbols=required_symbols)
            return
        except (OSError, HTTPException, ValueError) as exc:
            errors.append(f"{url} ({exc})")
    raise RuntimeError(" / ".join(errors))


def install_model(key, character):
    sources = character["model_urls"]
    manifest = STATIC / character.get("model", f"assets/characters/{key}/model.model3.json")
    directory = manifest.parent
    directory.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=directory) as scratch:
        draft = Path(scratch) / manifest.name
        if asset_exists(manifest):
            model = json.loads(manifest.read_text(encoding="utf-8"))
        else:
            download_from(sources, draft)
            model = json.loads(draft.read_text(encoding="utf-8"))
        for asset in model_files(model):
            download_from((urljoin(url, quote(asset)) for url in sources), directory / asset)
        for group in (model["FileReferences"].get("Motions") or {}).values():
            for motion in group:
                motion.pop("Sound", None)
        draft.write_text(json.dumps(model, indent=2), encoding="utf-8")
        draft.replace(manifest)


def live2d():
    errors = []
    for name, url in CUBISM_RUNTIMES.items():
        destination = STATIC / "vendor" / name
        try:
            if name == CUBISM_CORE_FILE:
                download_from(
                    (url, CUBISM_CORE_MIRROR),
                    destination,
                    required_symbols=(b"Live2DCubismCore", b"csmGetVersion", b"csmHasMocConsistency"),
                )
            else:
                download(url, destination)
        except (OSError, HTTPException, RuntimeError) as exc:
            errors.append(f"{name} ({exc})")
    characters = json.loads((ROOT / "characters.json").read_text(encoding="utf-8"))
    installed = []
    missing = []
    for key, character in characters.items():
        model = model_path(STATIC, key, character)
        if not model and character.get("model_urls"):
            try:
                install_model(key, character)
                model = model_path(STATIC, key, character)
            except (OSError, RuntimeError, ValueError, TypeError, KeyError) as exc:
                print(f"Could not install {character['name']} ({exc})", flush=True)
        (installed if model else missing).append(character["name"])

    if missing:
        print(f"Live2D models missing for {', '.join(missing)}.", flush=True)
    if errors:
        raise RuntimeError(f"Missing Live2D assets for {', '.join(errors)}")
    if not installed:
        raise RuntimeError("No complete Live2D models are installed")
    print(f"Live2D model ready for {', '.join(installed)}.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Set up local speech, character portraits, or animated Live2D models.")
    installers = {"speech": speech, "portraits": portraits, "live2d": live2d}
    parser.add_argument("assets", nargs="+", choices=list(installers))
    failed = False
    for asset in parser.parse_args().assets:
        try:
            installers[asset]()
        except (OSError, HTTPException, ValueError, ImportError, RuntimeError, KeyError) as exc:
            print(f"{asset} setup failed: {exc}", flush=True)
            failed = True
    raise SystemExit(int(failed))
