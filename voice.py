import ctypes
import ctypes.util
from functools import lru_cache
import importlib.util
import io
import logging
from pathlib import Path
from threading import Lock
import wave


espeak_lock = Lock()
piper_lock = Lock()
ROOT = Path(__file__).resolve().parent
log = logging.getLogger(__name__)
SynthCallback = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p)

# Duration, gain, and eSpeak pitch change for each expression.
PROSODY = {
    "happy": (.93, 1.06, 7),
    "determined": (.95, 1.08, 2),
    "smug": (1.02, .98, -2),
    "annoyed": (.94, 1.04, -3),
    "serious": (1.04, .97, -4),
    "surprised": (.92, 1.06, 9),
}


@lru_cache(maxsize=1)
def load_espeak():
    name = ctypes.util.find_library("espeak-ng") or ctypes.util.find_library("espeak")
    if not name:
        return None, 0
    try:
        library = ctypes.CDLL(name)
    except OSError:
        return None, 0
    # Synchronous PCM callback mode. A missing voice data directory must not exit Python.
    rate = library.espeak_Initialize(2, 0, None, 0x8000)
    library.espeak_SetSynthCallback.argtypes = [ctypes.c_void_p]
    library.espeak_Synth.argtypes = [
        ctypes.c_char_p, ctypes.c_size_t, ctypes.c_uint, ctypes.c_int,
        ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p,
    ]
    return library, rate


def offline_wav(text, voice, emotion="neutral"):
    pcm = bytearray()

    @SynthCallback
    def collect(samples, count, _events):
        if samples and count > 0:
            pcm.extend(ctypes.string_at(samples, count * 2))
        return 0

    data = text.encode("utf-8")
    # eSpeak stores the active voice and callback in process-wide state.
    with espeak_lock:
        library, rate = load_espeak()
        if rate <= 0 or library.espeak_SetVoiceByName(voice["offline"].encode()) != 0:
            return b""
        length, gain, pitch = PROSODY.get(emotion, (1, 1, 0))
        library.espeak_SetParameter(1, round(voice["offline_rate"] / length), 0)
        library.espeak_SetParameter(2, round(100 * gain), 0)
        library.espeak_SetParameter(3, min(100, max(0, voice["offline_pitch"] + pitch)), 0)
        library.espeak_SetSynthCallback(collect)
        try:
            library.espeak_Synth(data, len(data) + 1, 0, 0, 0, 1, None, None)
        finally:
            library.espeak_SetSynthCallback(None)

    if not pcm:
        return b""
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes(pcm)
    return out.getvalue()


def piper_model(voice):
    model = ROOT / voice.get("piper", "")
    if model.is_file() and model.with_suffix(".onnx.json").is_file() and importlib.util.find_spec("piper"):
        return model
    return None


@lru_cache(maxsize=4)
def load_piper(model):
    from piper import PiperVoice

    return PiperVoice.load(str(model))


def adjust_pitch(audio, pitch):
    output = io.BytesIO()
    with wave.open(audio, "rb") as source, wave.open(output, "wb") as target:
        target.setparams(source.getparams())
        target.setframerate(round(source.getframerate() * pitch))
        target.writeframes(source.readframes(source.getnframes()))
    return output.getvalue()


def speech_wav(text, voice, emotion="neutral"):
    if model := piper_model(voice):
        try:
            from piper import SynthesisConfig

            length, gain, _ = PROSODY.get(emotion, (1, 1, 0))
            pitch = voice.get("piper_pitch", 1)
            out = io.BytesIO()
            with piper_lock, wave.open(out, "wb") as wav:
                load_piper(model).synthesize_wav(
                    text, wav, syn_config=SynthesisConfig(
                        length_scale=voice.get("piper_length", 1) * length * pitch, volume=gain,
                    ),
                )
            # Adjust the clip's sample rate and offset the tempo change in synthesis.
            if pitch != 1:
                out.seek(0)
                return adjust_pitch(out, pitch)
            return out.getvalue()
        except Exception as exc:
            log.warning("Piper synthesis failed (%s); using eSpeak", type(exc).__name__)
    return offline_wav(text, voice, emotion)


def engine(voice):
    if piper_model(voice):
        return "piper"
    with espeak_lock:
        if load_espeak()[1] > 0:
            return "espeak"
    return "browser"
