#!/bin/sh
# LocalAI startup wrapper — disables audio, video, and image-generation models.
# Gallery metadata files (._gallery_*.yaml) are intentionally left in place so
# users can install any of these models on demand via the LocalAI web UI.
# Re-enabling a model: rename  /models/<name>.yaml.disabled  →  /models/<name>.yaml
# then restart the container.

DISABLE_MODELS="
whisper-1.yaml
tts-1.yaml
silero-vad.yaml
"

for f in $DISABLE_MODELS; do
    path="/models/${f}"
    if [ -f "$path" ]; then
        mv "$path" "${path}.disabled"
        echo "[init] Disabled model config: $path"
    fi
done

# Remove downloaded audio/image model assets to reclaim disk space.
# These are re-downloaded automatically if the user installs the model via browser.
rm -rf /models/stablediffusion_assets 2>/dev/null                  && echo "[init] Removed: stablediffusion_assets/"
rm -f  /models/DreamShaper_8_pruned.safetensors.partial 2>/dev/null && echo "[init] Removed: DreamShaper partial download"
rm -f  /models/ggml-whisper-base.bin 2>/dev/null                   && echo "[init] Removed: whisper model binary"
rm -f  /models/en-us-amy-low.onnx 2>/dev/null                      && echo "[init] Removed: TTS voice model"
rm -f  /models/voice-en-us-amy-low.tar.gz 2>/dev/null              && echo "[init] Removed: TTS voice archive"
rm -f  /models/silero-vad.onnx 2>/dev/null                         && echo "[init] Removed: VAD model"

exec /build/local-ai "$@"
