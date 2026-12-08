#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

echo 'Preparing animated Live2D characters.'
python3 setup_assets.py live2d || echo 'Live2D setup is incomplete. Available portraits will animate locally.' >&2
python3 setup_assets.py portraits || echo 'Some character portraits are unavailable.' >&2

ollama_host="${OLLAMA_HOST:-http://127.0.0.1:11434}"
[[ "$ollama_host" == *://* ]] || ollama_host="http://$ollama_host"
ollama_host="${ollama_host%/}"
ollama_bin="$(command -v ollama || true)"
ollama_pid=""
trap 'if [[ -n "$ollama_pid" ]]; then kill "$ollama_pid" 2>/dev/null || true; fi' EXIT

ollama_tags() {
    curl --noproxy '*' --fail --silent --max-time 3 "$ollama_host/api/tags"
}

prepare_ollama() {
    if ! tags="$(ollama_tags)"; then
        if [[ "$ollama_host" != http://127.0.0.1:11434 && "$ollama_host" != http://localhost:11434 ]]; then
            echo "Could not reach Ollama at the configured OLLAMA_HOST." >&2
            return 1
        fi
        if [[ -z "$ollama_bin" ]]; then
            runtime="$PWD/.ollama-runtime"
            ollama_bin="$runtime/bin/ollama"
            if [[ ! -x "$ollama_bin" ]]; then
                case "$(uname -s):$(uname -m)" in
                    Linux:x86_64) arch=amd64 ;;
                    Linux:aarch64|Linux:arm64) arch=arm64 ;;
                    *) echo 'Install Ollama from https://ollama.com/download and run this script again.' >&2; return 1 ;;
                esac
                scratch="$(mktemp -d "$PWD/.ollama-download.XXXXXX")" || return 1
                echo 'Downloading Ollama for this project.'
                if curl --fail --location --show-error --connect-timeout 10 --output "$scratch/ollama.tar.zst" \
                    "https://ollama.com/download/ollama-linux-$arch.tar.zst" &&
                    mkdir -p "$scratch/runtime" && tar --zstd -xf "$scratch/ollama.tar.zst" -C "$scratch/runtime" &&
                    [[ -x "$scratch/runtime/bin/ollama" ]] && mv -T "$scratch/runtime" "$runtime"; then
                    rm -rf -- "$scratch"
                else
                    rm -rf -- "$scratch"
                    echo 'Ollama setup failed. Check internet access and that tar and zstd are installed.' >&2
                    return 1
                fi
            fi
        fi
        mkdir -p models || return 1
        OLLAMA_HOST="$ollama_host" "$ollama_bin" serve > models/ollama.log 2>&1 &
        ollama_pid=$!
        tags=""
        for ((attempt=0; attempt<30; attempt++)); do
            if tags="$(ollama_tags)"; then break; fi
            if ! kill -0 "$ollama_pid" 2>/dev/null; then break; fi
            sleep 1
        done
        if [[ -z "$tags" ]]; then
            echo 'Ollama did not start. See models/ollama.log.' >&2
            return 1
        fi
    fi

    if ! python3 -c '
import json
import sys

names = {model["name"] for model in (json.load(sys.stdin)["models"] or [])}
name = sys.argv[1]
if name:
    sys.exit(name not in names and f"{name}:latest" not in names)
sys.exit(not names)
' "${OLLAMA_MODEL:-}" <<< "$tags"; then
        model="${OLLAMA_MODEL:-llama3.2:1b}"
        if [[ -z "$ollama_bin" && -x .ollama-runtime/bin/ollama ]]; then ollama_bin="$PWD/.ollama-runtime/bin/ollama"; fi
        if [[ -z "$ollama_bin" ]]; then
            echo "Pull $model on the Ollama server, then run this script again." >&2
            return 1
        fi
        OLLAMA_HOST="$ollama_host" "$ollama_bin" pull "$model"
    fi
}

prepare_ollama || echo 'Ollama is unavailable. The local greeting still works with eSpeak or a system voice.' >&2

if [[ ! -x .venv/bin/python ]]; then python3 -m venv .venv; fi
if ! .venv/bin/python -m pip install --disable-pip-version-check -r requirements.txt; then
    .venv/bin/python -c 'import fastapi, httpx, uvicorn' || exit 1
    echo 'Some speech dependencies are missing. The app can still start with available voices and typed input.' >&2
fi
.venv/bin/python setup_assets.py speech || echo 'Some speech assets could not be downloaded. The app will use available fallbacks.' >&2
echo 'Open http://127.0.0.1:8000 in your browser.'
.venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000
