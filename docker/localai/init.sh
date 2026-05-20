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
glm-ocr.yaml
"

for f in $DISABLE_MODELS; do
    path="/models/${f}"
    if [ -f "$path" ]; then
        mv "$path" "${path}.disabled"
        echo "[init] Disabled model config: $path"
    fi
done

# Remove downloaded audio/image assets from the volume to reclaim disk space.
# Gallery metadata (._gallery_*.yaml) is left intact for browser-based install.
# Any .partial files are stale incomplete downloads — always safe to remove.

# Stable Diffusion assets (image generation)
rm -rf /models/stablediffusion_assets                     2>/dev/null && echo "[init] Removed: stablediffusion_assets/"
rm -f  /models/DreamShaper_8_pruned.safetensors           2>/dev/null
rm -f  /models/DreamShaper_8_pruned.safetensors.partial   2>/dev/null && echo "[init] Removed: DreamShaper files"

# Whisper (speech-to-text)
rm -f  /models/ggml-whisper-base.bin                      2>/dev/null
rm -f  /models/ggml-whisper-base.bin.partial              2>/dev/null && echo "[init] Removed: Whisper model"

# TTS voice (text-to-speech)
rm -f  /models/en-us-amy-low.onnx                         2>/dev/null
rm -f  /models/voice-en-us-amy-low.tar.gz                 2>/dev/null && echo "[init] Removed: TTS voice model"

# VAD (voice activity detection)
rm -f  /models/silero-vad.onnx                            2>/dev/null && echo "[init] Removed: VAD model"

# Remove any other .partial files left from interrupted downloads
find /models -name "*.partial" -delete                    2>/dev/null && echo "[init] Removed: stale .partial downloads"

exec /local-ai "$@"
