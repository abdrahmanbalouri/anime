import asyncio
import base64
from collections import defaultdict
from contextlib import aclosing, asynccontextmanager, suppress
import json
import logging
from mimetypes import guess_type
import os
from pathlib import Path
import re
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
import httpx
from pydantic import BaseModel, Field

from artwork import cached_path, cubism_runtime_ready, model_path, reference_path as find_reference
from stt import SpeechError, SETUP_HINT, available as stt_available, transcribe
from voice import engine, speech_wav


ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
CHARACTERS = json.loads((ROOT / "characters.json").read_text(encoding="utf-8"))
OLLAMA_HOST = os.getenv("OLLAMA_HOST") or "http://127.0.0.1:11434"
if "://" not in OLLAMA_HOST:
    OLLAMA_HOST = f"http://{OLLAMA_HOST}"
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "").strip()
DEFAULT_MODEL = "llama3.2:1b"
TALKING_FACE_URL = os.getenv("TALKING_FACE_URL", "").strip()
TALKING_FACE_TOKEN = os.getenv("TALKING_FACE_TOKEN", "")
EMOTIONS = ("happy", "determined", "smug", "annoyed", "serious", "surprised")
GESTURES = ("nod", "tilt", "shake", "lean", "still")
TAG = re.compile(r"^\s*\[([^\]\n]{1,23})\]\s*")
CUE_WORD = "(?:" + "|".join((*EMOTIONS, *GESTURES)) + ")"
OTHER_TAGS = re.compile(r"\[" + CUE_WORD + r"(?:[\s,:]+" + CUE_WORD + r")?\]\s*", re.I)
SENTENCE = re.compile(r"[.!?…]+[\"”’')]*(?=\s|$)")
RULES = (
    "This is a live voice call. Start with an emotion tag from "
    + ", ".join(f"[{emotion}]" for emotion in EMOTIONS)
    + " and then one gesture tag from [nod], [tilt], [shake], [lean], [still]. "
    "For example: [happy] [nod] That sounds like a good plan. "
    "Add new tags before a later sentence only if the reaction changes. "
    "Use 1 to 3 short spoken sentences in English, usually under 45 words. "
    "Respond to the caller's latest point first. Carry forward a relevant detail from the conversation "
    "and let your own values shape the answer. Give a concrete thought, reaction, or next step; "
    "avoid repeating a greeting, catchphrase, or question you just used. Use plain spoken text "
    "without markdown or other stage directions."
)
log = logging.getLogger(__name__)


class OllamaError(Exception):
    pass


class AnimationAudio(BaseModel):
    audio: str = Field(min_length=58, max_length=2_000_000)


def reference_path(character):
    return find_reference(STATIC, character)


@asynccontextmanager
async def lifespan(app):
    async with httpx.AsyncClient(
        base_url=OLLAMA_HOST, timeout=httpx.Timeout(120, connect=3), trust_env=False
    ) as client:
        app.state.http = client
        yield


app = FastAPI(title="AnimeCall", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.get("/", include_in_schema=False)
async def index():
    return FileResponse(STATIC / "index.html")


def character_card(key, character):
    model = model_path(STATIC, key, character)
    reference = reference_path(character)
    reference_url = None
    face = {}
    if reference:
        filename = reference.relative_to(STATIC).as_posix()
        try:
            reference_url = f"/static/{filename}?v={reference.stat().st_mtime_ns}"
            profiles = character.get("reference_face", [])
            if isinstance(profiles, dict):
                profiles = [profiles]
            face = next((profile for profile in profiles if profile.get("file") == filename), {})
        except FileNotFoundError:
            pass
    if character.get("requires_model") and not (model or reference_url):
        return None
    return {
        "id": key,
        **{field: character[field] for field in (
            "name", "label", "description", "affiliation", "theme"
        )},
        "avatar": character.get("avatar", key),
        "motion": character.get("motion", {}),
        "model": f"/static/{model.relative_to(STATIC).as_posix()}" if model else None,
        "model_zoom": character.get("model_zoom", 1),
        "reference": reference_url,
        "reference_face": face,
        "reference_file": f"static/{character['reference']}" if character.get("reference") else None,
        "reference_cached": bool(reference_url and reference.with_suffix("") == cached_path(STATIC / character["reference"])),
        "talking_face": bool(reference_url and TALKING_FACE_URL),
        "pitch": character["voice"]["browser_pitch"],
        "rate": character["voice"]["browser_rate"],
    }


@app.get("/api/characters")
async def characters():
    return [card for key, character in CHARACTERS.items() if (card := character_card(key, character))]


@app.post("/api/talking-face/{character_id}")
async def talking_face(character_id: str, payload: AnimationAudio, request: Request):
    origin = request.headers.get("origin")
    if origin and urlsplit(origin).netloc != request.headers.get("host"):
        raise HTTPException(403, "Use the animation endpoint from AnimeCall.")
    character = CHARACTERS.get(character_id)
    reference = reference_path(character) if character else None
    if not TALKING_FACE_URL or not reference:
        raise HTTPException(404, "Talking-face streaming is unavailable for this character.")
    try:
        header = base64.b64decode(payload.audio, validate=True)[:12]
    except ValueError:
        header = b""
    if not header.startswith(b"RIFF") or header[8:12] != b"WAVE":
        raise HTTPException(400, "Animation requires WAV audio.")
    if reference.stat().st_size > 8_000_000:
        raise HTTPException(413, "Use a reference image smaller than 8 MB for streaming animation.")

    image = await asyncio.to_thread(reference.read_bytes)
    headers = {"Authorization": f"Bearer {TALKING_FACE_TOKEN}"} if TALKING_FACE_TOKEN else {}

    async def frames():
        try:
            async with request.app.state.http.stream(
                "POST", TALKING_FACE_URL, timeout=httpx.Timeout(8, connect=2), headers=headers,
                json={
                    "character": character_id,
                    "reference": base64.b64encode(image).decode("ascii"),
                    "reference_mime": guess_type(reference.name)[0],
                    "audio": payload.audio, "audio_mime": "audio/wav",
                },
            ) as response:
                response.raise_for_status()
                async for line in response.aiter_lines():
                    if line:
                        yield line + "\n"
        except (httpx.HTTPError, ValueError) as error:
            log.info("Talking-face stream unavailable (%s)", type(error).__name__)

    return StreamingResponse(frames(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


async def select_model(client):
    try:
        response = await client.get("/api/tags", timeout=3)
        response.raise_for_status()
        names = [model["name"] for model in (response.json()["models"] or [])]
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        log.warning("Ollama model lookup failed (%s)", type(exc).__name__)
        raise OllamaError("Ollama is unreachable. Start it with ollama serve and try again.") from exc

    if OLLAMA_MODEL:
        for name in (OLLAMA_MODEL, f"{OLLAMA_MODEL}:latest"):
            if name in names:
                return name
        raise OllamaError(f"Model {OLLAMA_MODEL} is missing. Pull it or set OLLAMA_MODEL to an installed model.")
    if not names:
        raise OllamaError(f"Ollama has no models. Run ollama pull {DEFAULT_MODEL} and try again.")
    for name in ("llama3.2:3b", "qwen2.5:3b", DEFAULT_MODEL):
        if name in names:
            return name
    return names[0]


@app.get("/api/health")
async def health():
    try:
        ollama = {"ready": True, "model": await select_model(app.state.http)}
    except OllamaError as exc:
        ollama = {"ready": False, "message": str(exc)}
    ready = stt_available()
    models = [key for key, char in CHARACTERS.items() if model_path(STATIC, key, char)]
    return {
        "status": "ok",
        "ollama": ollama,
        "stt": {"ready": ready, "message": "" if ready else SETUP_HINT},
        "voices": {key: await asyncio.to_thread(engine, char["voice"]) for key, char in CHARACTERS.items()},
        "references": {key: bool(reference_path(char)) for key, char in CHARACTERS.items() if char.get("reference")},
        "talking_face": {"configured": bool(TALKING_FACE_URL)},
        "live2d": {"ready": cubism_runtime_ready(STATIC) and bool(models), "characters": models},
    }


async def ollama_tokens(client, model, character, history, text):
    messages = [
        {"role": "system", "content": f"{character['prompt']}\n\n{RULES}"},
        *history,
        {"role": "user", "content": text},
    ]
    async with client.stream(
        "POST", "/api/chat", json={
            "model": model, "messages": messages, "stream": True,
            "think": False, "options": {"num_predict": 120, "temperature": .72, "repeat_penalty": 1.12},
        },
    ) as response:
        if response.is_error:
            await response.aread()
            raise OllamaError(f"Ollama could not generate a reply. {response.json().get('error') or response.status_code}")
        async for line in response.aiter_lines():
            if not line.strip():
                continue
            frame = json.loads(line)
            if error := frame.get("error"):
                raise OllamaError(f"Ollama could not finish the reply. {error}")
            if content := frame.get("message", {}).get("content"):
                yield content
            if frame.get("done"):
                return


def speech_cues(text, emotion):
    gesture = None
    while tag := TAG.match(text):
        for word in re.split(r"[\s,:]+", tag[1].strip().lower()):
            if word in EMOTIONS:
                emotion = word
            elif word in GESTURES:
                gesture = word
        text = text[tag.end():]
    return emotion, gesture, OTHER_TAGS.sub("", text).strip()


async def sentences(tokens):
    emotion = "serious"
    buffer = ""
    count = 0
    async for token in tokens:
        buffer += token
        while end := SENTENCE.search(buffer):
            text, buffer = buffer[:end.end()], buffer[end.end():]
            emotion, gesture, sentence = speech_cues(text, emotion)
            if sentence:
                yield emotion, gesture, sentence
                count += 1
                if count == 3:
                    return
    emotion, gesture, sentence = speech_cues(buffer, emotion)
    if sentence and not sentence.startswith("["):
        yield emotion, gesture, sentence


async def cancel(task):
    if task is not None:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def speak(socket, character, turn_id, emotion, text, gesture=None):
    frame = {"type": "speech", "id": turn_id, "emotion": emotion, "text": text}
    if gesture:
        frame["gesture"] = gesture
    audio = await asyncio.to_thread(speech_wav, text, character["voice"], emotion)
    if audio:
        frame.update(audio=base64.b64encode(audio).decode("ascii"), mime="audio/wav")
    await socket.send_json(frame)


async def chat(socket, character, history, message):
    turn_id = message["id"]
    if message["type"] == "voice":
        text = await asyncio.to_thread(transcribe, message["audio"])
        await socket.send_json({"type": "transcript", "id": turn_id, "text": text})
    else:
        text = message["text"].strip()[:600]
    client = socket.app.state.http
    model = await select_model(client)
    await socket.send_json({"type": "model", "id": turn_id, "model": model})
    queue = asyncio.Queue()

    async def produce():
        try:
            async with aclosing(ollama_tokens(client, model, character, history, text)) as tokens:
                async for sentence in sentences(tokens):
                    queue.put_nowait(sentence)
        finally:
            queue.put_nowait(None)

    producer = asyncio.create_task(produce())
    spoken = []
    last_emotion = None
    try:
        while (segment := await queue.get()) is not None:
            emotion, gesture, sentence = segment
            await speak(socket, character, turn_id, emotion, sentence, gesture)
            if emotion != last_emotion or gesture:
                spoken.append(f"[{emotion}]")
            if gesture:
                spoken.append(f"[{gesture}]")
            spoken.append(sentence)
            last_emotion = emotion
        await producer
    finally:
        await cancel(producer)

    if not spoken:
        raise OllamaError("Ollama returned an empty reply. Try again.")
    history.extend([
        {"role": "user", "content": text},
        {"role": "assistant", "content": " ".join(spoken)},
    ])
    del history[:-12]


async def reply(socket, character, history, message):
    turn_id = message["id"]
    problem = None
    try:
        if message["type"] == "select":
            greeting = character["greeting"]
            await speak(socket, character, turn_id, greeting["emotion"], greeting["text"])
        else:
            await chat(socket, character, history, message)
    except WebSocketDisconnect:
        return
    except (OllamaError, SpeechError) as exc:
        problem = str(exc)
    except httpx.RequestError:
        problem = "Connection to Ollama failed. Check that Ollama is running and try again."
    except Exception:
        log.exception("A reply could not be completed")
        problem = "The reply stopped. Check the server log and try again."
    with suppress(WebSocketDisconnect, OSError, RuntimeError):
        if problem:
            await socket.send_json({"type": "notice", "text": problem, "id": turn_id})
        await socket.send_json({"type": "done", "id": turn_id})


@app.websocket("/ws")
async def call(socket: WebSocket):
    origin = socket.headers.get("origin")
    if origin and urlsplit(origin).netloc != socket.headers.get("host"):
        await socket.close(code=1008)
        return

    await socket.accept()
    histories = defaultdict(list)
    character_id = None
    active = None
    try:
        while True:
            try:
                message = await socket.receive_json()
            except (json.JSONDecodeError, KeyError):
                continue
            if not isinstance(message, dict):
                continue
            action = message.get("type")
            if action == "interrupt":
                await cancel(active)
                active = None
                continue
            if not isinstance(message.get("id"), int):
                continue

            if action == "select":
                selected = message.get("character")
                if not isinstance(selected, str) or selected not in CHARACTERS:
                    continue
                if character_id is None:
                    await socket.send_json({"type": "ready", "stt": stt_available()})
                character_id = selected
            elif action in {"turn", "voice"} and character_id is not None:
                field = "audio" if action == "voice" else "text"
                if not isinstance(value := message.get(field), str) or not value.strip():
                    continue
            else:
                continue
            await cancel(active)
            active = asyncio.create_task(reply(socket, CHARACTERS[character_id], histories[character_id], message))
    except WebSocketDisconnect:
        pass
    finally:
        await cancel(active)
