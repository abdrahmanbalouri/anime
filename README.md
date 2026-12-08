# AnimeCall

An anime voice call with Naruto, Sasuke, Gyomei Himejima, Rias Gremory, Akeno Himejima, Grayfia Lucifuge, and Haru. Ollama streams in-character replies, faster-whisper transcribes microphone recordings locally, and Piper synthesizes speech. The call stage animates Live2D rigs and anime artwork from the character's voice and reactions.

## Start on Linux

Use Python 3.11 or later, Bash, `curl`, `tar`, and `zstd`. The first run downloads any missing tools and models.

```bash
bash run.sh
```

The launcher prepares the Cubism 5 runtime, checks the local models, and downloads missing character portraits before starting the server. Naruto and Haru have Live2D rigs. Sasuke, Gyomei, Rias, Akeno, and Grayfia use anime artwork animated with a PixiJS mesh. Canvas animation is available when WebGL is unavailable. The launcher reuses an active Ollama server or starts one, pulls `llama3.2:1b` when the server has no models, and prepares the speech assets. If Ollama is missing on Linux x86-64 or ARM64, the launcher downloads the official runtime into `.ollama-runtime`.

Open the app, choose a character, and select **Start call**. Hold the talk button or **Space** and speak in English. Release to send the recording. Hold to talk again to interrupt a reply. Select **Transcript** to show or hide the chat panel. [AnimeCall](http://127.0.0.1:8000)

## Manual setup

Install and start Ollama on your platform. [Ollama downloads](https://ollama.com/download)

```bash
ollama pull llama3.2:1b
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python setup_assets.py live2d portraits speech
python -m uvicorn app:app
```

The app checks the local Ollama server at `127.0.0.1:11434` when you send a message. It prefers an installed `llama3.2:3b` or `qwen2.5:3b`, then `llama3.2:1b`. Set `OLLAMA_MODEL` to a specific model from `ollama list` or `OLLAMA_HOST` to another server address. The greeting plays locally while Ollama is unavailable.

```bash
curl http://127.0.0.1:8000/api/health
```

The health response reports Ollama, transcription, voice engines, reference images, and animation configuration. `live2d.characters` lists characters with complete model files, and `live2d.ready` also checks the runtime assets. If microphone access is blocked, allow it on localhost or HTTPS, or use the transcript's message field. To use voice with a missing transcription model, run `python setup_assets.py speech` in the virtual environment.

## Character references

Run `python3 setup_assets.py portraits` to prepare portraits without starting the app. Setup tries the configured image URLs first, then the character wiki, AniList, and MyAnimeList through Jikan. It caches artwork under `static/assets/characters/<character-id>/` for offline use. Rias and Akeno use transparent artwork from High School DxD HERO. Gyomei's artwork is from the official Demon Slayer site. The Naruto, Sasuke, and Grayfia references come from the Kitsu character catalog. [High School DxD HERO](https://haremking.tv/character/) · [Demon Slayer](https://demonslayer-anime.com/hta/character/) · [Kitsu](https://kitsu.app/)

To use your own artwork, save a front-facing image with a visible mouth at the matching path.

| Character | Local image |
| --- | --- |
| Naruto Uzumaki | `static/assets/characters/naruto.png` |
| Sasuke Uchiha | `static/assets/characters/sasuke.png` |
| Gyomei Himejima | `static/assets/characters/himejima.png` |
| Rias Gremory | `static/assets/characters/rias.png` |
| Akeno Himejima | `static/assets/characters/akeno.png` |
| Grayfia Lucifuge | `static/assets/characters/grayfia.png` |

The same filenames with `.jpg`, `.jpeg`, or `.webp` work too. These files take precedence over the saved portrait. If a manually launched server shows a missing portrait, **Check files** reloads the local list. Refresh the page to see replacements for already loaded images.

The mesh moves the reference's eyes, brows, head, jaw, and shoulders independently. The cached portraits have face landmarks and framing in `characters.json`, matched to the image filename. For your own image, select **Align face** and click the on-screen left eye, right eye, and mouth. For an image of Gyomei with closed eyes, click the centers of his eyelids. The browser saves the alignment for the current artwork.

## Optional talking-face stream

Set `TALKING_FACE_URL` to an endpoint that accepts the contract below, such as a local streaming adapter for an audio-driven GPU renderer. Set `TALKING_FACE_TOKEN` if the endpoint expects a bearer token. Restart AnimeCall after setting these variables.

For each WAV sentence, the endpoint receives a JSON POST with `character`, `reference`, `reference_mime`, `audio`, and `audio_mime`. The reference image and synthesized WAV are base64-encoded. The endpoint streams newline-delimited JSON with each frame's time in seconds from the start of the WAV, its base64-encoded image, and its MIME type.

```json
{"time":0.04,"mime":"image/jpeg","image":"<base64 frame>"}
```

Return frames in ascending time order and keep the reference's full framing. AnimeCall displays frames that arrive in time for playback and uses the local face animation while frames are late or unavailable. Interrupting a reply stops its WAV and frame request. The service receives the character reference and synthesized reply audio.

## Voice and characters

The speech setup downloads faster-whisper `base.en` and English Piper voices. eSpeak supplies offline audio if Piper or its models are missing. On Ubuntu or Debian, install `libespeak-ng1` and `espeak-ng-data` to enable that fallback. A browser with local system voices can also read replies. Piper and eSpeak output drive mouth opening and the waveform through Web Audio.

Ollama can start a sentence with cues such as `[happy] [nod]`. The browser applies them at playback, changing the expression and lighting and animating a nod, tilt, shake, or lean. Listening and thinking have their own poses. Only the dialogue reaches the transcript and speech synthesizer.

Edit `characters.json` to change character prompts, greetings, voice models, or speaking rates. Voices are generated from the reply text, with expression-specific changes to pace and energy. Piper voice licenses and credits are saved next to their model files during setup. [Piper voices](https://huggingface.co/rhasspy/piper-voices)

Gyomei uses a lower, measured voice and restrained motion. Rias speaks with steady confidence, and Akeno uses a lighter voice with more expressive reactions.

## Live2D

Run `python3 setup_assets.py live2d` to prepare the rigs without launching the server. Setup uses the official Cubism 5 runtime or its pinned jsDelivr fallback. Naruto's fan-made rig is from Charactor-AI and Haru is from Live2D's Web Samples. [Naruto rig source](https://github.com/asli-nobita/Charactor-AI/tree/9216fbe46f4bb1ed714fe9d75ecabb275197768f/live2d-models/naruto) · [Cubism Core mirror](https://cdn.jsdelivr.net/npm/@hazart-pkg/live2d-core@1.0.1/) · [Cubism Web Samples](https://github.com/Live2D/CubismWebSamples) · [Live2D sample terms](https://www.live2d.com/en/terms/live2d-sample-data/)

Copy a Cubism `.model3.json`, its `.moc3`, textures, and referenced motion and expression files into `static/assets/characters/<character-id>/`. For example, place Naruto's rig in `static/assets/characters/naruto/`. Existing `model` paths in `characters.json` also work. AnimeCall opens on an installed rig and renders a character's local reference image if its rig is unavailable. Eye movement, blinks, head and body motion, breathing, and mouth opening respond to the call. Rigs with a Cubism `LipSync` group use their exported mouth parameters.

For automatic installation, set a character's `model_urls` in `characters.json` to direct URLs for its `.model3.json` manifest. Setup fetches each referenced file relative to the manifest URL and reuses complete local models. Haru's entry shows how to list two mirrors of the same model.
