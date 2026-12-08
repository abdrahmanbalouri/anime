import base64
import binascii
from functools import lru_cache
import importlib.util
import io
import os
from pathlib import Path


MODEL_DIR = Path(os.getenv("WHISPER_MODEL_DIR") or Path(__file__).parent / "models/whisper")
SETUP_HINT = "Microphone transcription needs faster-whisper and its model. Run python setup_assets.py speech."


class SpeechError(Exception):
    pass


def available():
    return (
        importlib.util.find_spec("faster_whisper") is not None
        and all((MODEL_DIR / name).is_file() for name in ("model.bin", "config.json", "tokenizer.json"))
    )


@lru_cache(maxsize=1)
def load_model():
    if not available():
        raise SpeechError(SETUP_HINT)
    from faster_whisper import WhisperModel

    return WhisperModel(str(MODEL_DIR), device="cpu", compute_type="int8", local_files_only=True)


def decode_recording(data):
    import av
    import numpy as np

    # Give Whisper the same mono PCM for every browser container and PyAV version.
    resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
    try:
        with av.open(io.BytesIO(data), mode="r") as media:
            if not media.streams.audio:
                raise SpeechError("The recording contains no audio. Hold to talk and try again.")
            chunks = [
                pcm.to_ndarray().ravel()
                for frame in media.decode(audio=0)
                for pcm in resampler.resample(frame)
            ]
        chunks.extend(pcm.to_ndarray().ravel() for pcm in resampler.resample(None))
    except av.error.FFmpegError as exc:
        raise SpeechError("The recording could not be read. Hold to talk and try again.") from exc
    if not chunks:
        raise SpeechError("The recording contains no audio. Hold to talk and try again.")
    return np.concatenate(chunks)


def transcribe(audio):
    if len(audio) > 1_400_000:
        raise SpeechError("That recording is too large. Try a shorter voice message.")
    try:
        data = base64.b64decode(audio, validate=True)
        segments, _ = load_model().transcribe(
            decode_recording(data), language="en", beam_size=1, vad_filter=True,
            condition_on_previous_text=False,
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()
    except (binascii.Error, ValueError) as exc:
        raise SpeechError("The recording could not be read. Hold to talk and try again.") from exc
    if not text:
        raise SpeechError("No speech heard. Hold to talk and try again.")
    return text[:600]
