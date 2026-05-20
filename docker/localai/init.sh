#!/bin/sh
# LocalAI startup wrapper — disables audio, video, and image-generation models.
# Gallery metadata files (._gallery_*.yaml) are intentionally left in place so
# users can install any of these models on demand via the LocalAI web UI.
# Re-enabling a model: rename  /models/<name>.yaml.disabled  →  /models/<name>.yaml
# then restart the container.

# ── Disable model YAMLs by name ──────────────────────────────────────────────
for f in whisper-1.yaml tts-1.yaml silero-vad.yaml glm-ocr.yaml; do
    [ -f "/models/$f" ] && mv "/models/$f" "/models/${f}.disabled" \
        && echo "[init] Disabled: $f"
done

# ── Disable any YAML (including hash-named ones) referencing audio/image models
# Previous container runs may have written these into the volume via AIO startup.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    if grep -qiE "stablediffusion|DreamShaper|\.safetensors|whisper|piper|silero|image.gen|tts|speech" \
           "$yaml" 2>/dev/null; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (audio/image ref): $(basename $yaml)"
    fi
done

# ── Remove downloaded audio/image assets to reclaim disk space ───────────────
# Gallery metadata (._gallery_*.yaml) is left intact for browser-based install.

rm -rf /models/stablediffusion_assets 2>/dev/null       && echo "[init] Removed: stablediffusion_assets/"
rm -f  /models/DreamShaper_8_pruned.safetensors          2>/dev/null
rm -f  /models/DreamShaper_8_pruned.safetensors.partial  2>/dev/null && echo "[init] Removed: DreamShaper files"
rm -f  /models/ggml-whisper-base.bin                     2>/dev/null
rm -f  /models/ggml-whisper-base.bin.partial             2>/dev/null && echo "[init] Removed: Whisper model"
rm -f  /models/en-us-amy-low.onnx                        2>/dev/null
rm -f  /models/voice-en-us-amy-low.tar.gz                2>/dev/null && echo "[init] Removed: TTS voice model"
rm -f  /models/silero-vad.onnx                           2>/dev/null && echo "[init] Removed: VAD model"

# Remove all stale partial downloads
find /models -name "*.partial" -delete 2>/dev/null       && echo "[init] Removed: stale .partial files"

exec /local-ai "$@"
