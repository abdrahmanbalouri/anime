import json
from functools import lru_cache
from html.parser import HTMLParser
from http.client import HTTPException
from pathlib import Path
from tempfile import NamedTemporaryFile
from unicodedata import normalize
from urllib.error import HTTPError
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import Request, urlopen


CUBISM_CORE_FILE = "live2dcubismcore-v5.min.js"
CUBISM_RUNTIMES = {
    "pixi.min.js": "https://cdn.jsdelivr.net/npm/pixi.js@6.5.10/dist/browser/pixi.min.js",
    CUBISM_CORE_FILE: "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js",
    "cubism4.min.js": "https://cdn.jsdelivr.net/npm/pixi-live2d-display@0.4.0/dist/cubism4.min.js",
}


def asset_exists(path):
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def cubism_runtime_ready(static):
    return all(asset_exists(static / "vendor" / name) for name in CUBISM_RUNTIMES)


def asset_paths(value):
    if isinstance(value, dict):
        for key, item in value.items():
            if key != "Sound":
                yield from asset_paths(item)
    elif isinstance(value, list):
        for item in value:
            yield from asset_paths(item)
    elif isinstance(value, str) and value.lower().endswith((".moc3", ".png", ".jpg", ".jpeg", ".webp", ".json")):
        yield value


def model_files(manifest):
    refs = manifest["FileReferences"]
    moc, textures = refs["Moc"], refs["Textures"]
    if not isinstance(moc, str) or not moc.lower().endswith(".moc3"):
        raise ValueError("The Cubism manifest needs a .moc3 file")
    if not isinstance(textures, list) or not textures or not all(isinstance(texture, str) for texture in textures):
        raise ValueError("The Cubism manifest needs textures")
    filenames = {*asset_paths(refs), *textures}
    if any(
        not name or "\\" in name or ":" in name or Path(name).is_absolute() or ".." in Path(name).parts
        for name in filenames
    ):
        raise ValueError("Cubism assets must stay inside the model directory")
    return sorted(filenames)


def model_path(static, key, character):
    folder = static / "assets/characters" / key
    candidates = sorted(folder.glob("*.model3.json"))
    if character.get("model"):
        candidates.append(static / character["model"])
    for manifest in candidates:
        try:
            assets = model_files(json.loads(manifest.read_text(encoding="utf-8")))
            if all(asset_exists(manifest.parent / asset) for asset in assets):
                return manifest
        except (OSError, ValueError, TypeError, KeyError):
            continue
    return None


def cached_path(path):
    return path.with_suffix("") / "portrait"


def reference_path(static, character):
    if not character.get("reference"):
        return None
    path = static / character["reference"]
    for location in (path, cached_path(path).with_suffix(path.suffix)):
        for suffix in dict.fromkeys((location.suffix, ".jpg", ".png", ".jpeg", ".webp")):
            candidate = location.with_suffix(suffix)
            if candidate.is_file():
                return candidate
    return None


def name_key(name):
    name = normalize("NFKD", name.casefold()).encode("ascii", "ignore").decode()
    return tuple(sorted(name.replace(",", " ").split()))


class OpenGraph(HTMLParser):
    def __init__(self):
        super().__init__()
        self.metadata = {}

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            fields = dict(attrs)
            if fields.get("property") in ("og:title", "og:image") and fields.get("content"):
                self.metadata.setdefault(fields["property"], fields["content"])


def wiki_portrait(character):
    page_url = character["portrait_wiki"]
    page = OpenGraph()
    request = Request(page_url, headers={"User-Agent": "AnimeCall/1.0 (local portrait setup)"})
    with urlopen(request, timeout=8) as response:
        page.feed(response.read(512_000).decode("utf-8", errors="replace"))
    title = page.metadata.get("og:title", "").split(" | ", 1)[0]
    name = character["name"]
    if name_key(title) not in (name_key(name), name_key(character.get("portrait_name", name))):
        raise ValueError("The wiki page did not identify the requested character")

    source = urljoin(page_url, page.metadata.get("og:image", ""))
    media = urlsplit(source)
    wiki = urlsplit(page_url).hostname.split(".", 1)[0]
    path = media.path.split("/")
    if len(path) < 6 or path[1:3] != [wiki, "images"]:
        raise ValueError("The wiki page did not provide a character image")
    filename = unquote(path[5]).casefold()
    if any(label in filename for label in ("logo", "wordmark", "background", "community-header", "fandom")):
        raise ValueError("The wiki page supplied a site image")
    return source


@lru_cache(maxsize=16)
def cast(anime):
    with urlopen(f"https://api.jikan.moe/v4/anime/{anime}/characters", timeout=6) as response:
        entries = json.load(response)["data"]
    images = {}
    for entry in entries:
        character = entry["character"]
        jpeg = (character.get("images") or {}).get("jpg") or {}
        if source := jpeg.get("large_image_url") or jpeg.get("image_url"):
            images[name_key(character["name"])] = source
    return images


def anilist_portrait(character):
    name = character.get("portrait_name", character["name"])
    request = Request(
        "https://graphql.anilist.co",
        data=json.dumps({
            "query": "query ($name: String!) { Character(search: $name) { name { full } image { large } } }",
            "variables": {"name": name},
        }).encode(),
        headers={"Content-Type": "application/json", "Accept": "application/json"},
    )
    with urlopen(request, timeout=8) as response:
        result = json.load(response)["data"]["Character"]
    if name_key(result["name"]["full"] or "") in (name_key(name), name_key(character["name"])):
        return result["image"]["large"]


def jikan_portrait(character):
    portraits = cast(character["portrait_anime"])
    source = portraits.get(name_key(character["name"]))
    if not source and character.get("portrait_name"):
        source = portraits.get(name_key(character["portrait_name"]))
    return source


def portrait_image(source):
    if not source:
        raise ValueError("No matching character portrait")
    url = urlsplit(source)
    if url.scheme != "https" or url.netloc not in {
        "static.wikia.nocookie.net", "s4.anilist.co", "cdn.anilist.co", "cdn.myanimelist.net",
        "media.kitsu.app", "demonslayer-anime.com", "haremking.tv",
    }:
        raise ValueError("Unexpected portrait image source")
    if Path(url.path).stem.lower() in {"default", "questionmark", "placeholder"}:
        raise ValueError("The source has no portrait for this character")

    with urlopen(source, timeout=8) as response:
        image = response.read(8_000_001)
    if len(image) > 8_000_000:
        raise ValueError("Portrait exceeds 8 MB")
    if image.startswith(b"\xff\xd8\xff") and image.rstrip(b"\x00\r\n ").endswith(b"\xff\xd9"):
        return image, ".jpg"
    if image.startswith(b"\x89PNG\r\n\x1a\n") and image[-8:-4] == b"IEND":
        return image, ".png"
    if image.startswith(b"RIFF") and image[8:16] in (b"WEBPVP8 ", b"WEBPVP8L", b"WEBPVP8X"):
        if len(image) == int.from_bytes(image[4:8], "little") + 8:
            return image, ".webp"
    raise ValueError("The source returned an invalid image")


def download_portrait(static, character):
    if existing := reference_path(static, character):
        return existing

    providers = [("AniList", anilist_portrait), ("Jikan", jikan_portrait)]
    if character.get("portrait_wiki"):
        providers.insert(0, ("Character wiki", wiki_portrait))
    if character.get("portrait_url"):
        providers.insert(0, ("Direct artwork", lambda entry: entry["portrait_url"]))
    errors = []
    for provider, lookup in providers:
        try:
            image, suffix = portrait_image(lookup(character))
            break
        except (OSError, HTTPException, ValueError, KeyError, TypeError) as exc:
            host = f" at {urlsplit(exc.url).hostname}" if isinstance(exc, HTTPError) else ""
            errors.append(f"{provider} ({exc}{host})")
    else:
        raise RuntimeError(" / ".join(errors))

    destination = cached_path(static / character["reference"]).with_suffix(suffix)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            stream.write(image)
            stream.close()
            temporary.replace(destination)
        finally:
            temporary.unlink(missing_ok=True)
    return destination
