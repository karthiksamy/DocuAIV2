#!/bin/sh
# LocalAI startup wrapper.
# Ensures NO models are auto-downloaded at startup — every model must be
# explicitly installed by the user via the Models page.
#
# Pass order:
#   1. Disable known audio / image / video model YAMLs by filename.
#   2. Disable any YAML that references audio / image content by keyword.
#   3. Remove already-downloaded audio / image / video asset files.
#   4. Disable vllm-backend embedding configs (vllm doesn't run on CPU).
#   5. Disable ANY YAML that references a remote URL (huggingface://, https://, etc.).
#      These are AIO preload configs — they would trigger auto-downloads.
#      Users install models on demand via the Models page instead.
#   6. Disable YAMLs whose local model file is missing (interrupted downloads).
#
# Re-enable a model: rename  /models/<name>.yaml.disabled → /models/<name>.yaml
# then restart the container.

# ── 1. Disable known audio / image model YAMLs by filename ───────────────────
for f in whisper-1.yaml tts-1.yaml silero-vad.yaml; do
    [ -f "/models/$f" ] && mv "/models/$f" "/models/${f}.disabled" \
        && echo "[init] Disabled: $f"
done

# ── 2. Disable any YAML that references audio / image content ─────────────────
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    if grep -qiE \
        "stablediffusion|DreamShaper|\.safetensors|whisper|piper|silero|image.gen|tts|speech" \
        "$yaml" 2>/dev/null; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (audio/image ref): $(basename "$yaml")"
    fi
done

# ── 3. Remove downloaded audio / image asset files ───────────────────────────
rm -rf /models/stablediffusion_assets                    2>/dev/null \
    && echo "[init] Removed: stablediffusion_assets/"
rm -f  /models/DreamShaper_8_pruned.safetensors         2>/dev/null
rm -f  /models/DreamShaper_8_pruned.safetensors.partial 2>/dev/null \
    && echo "[init] Removed: DreamShaper files"
rm -f  /models/ggml-whisper-base.bin                    2>/dev/null
rm -f  /models/ggml-whisper-base.bin.partial            2>/dev/null \
    && echo "[init] Removed: Whisper model"
rm -f  /models/en-us-amy-low.onnx                       2>/dev/null
rm -f  /models/voice-en-us-amy-low.tar.gz               2>/dev/null \
    && echo "[init] Removed: TTS voice model"
rm -f  /models/silero-vad.onnx                          2>/dev/null \
    && echo "[init] Removed: VAD model"
find /models -name "*.partial" -delete 2>/dev/null       \
    && echo "[init] Removed: stale .partial files"

# Remove GGUF files that belong to disabled model categories.
for f in /models/*.gguf /models/*.safetensors; do
    [ -f "$f" ] || continue
    base=$(basename "$f" | tr '[:upper:]' '[:lower:]')
    if echo "$base" | grep -qiE \
        "whisper|silero|piper|stable.diff|dreamshaper|mmproj|stable-diffusion|glm-ocr|minicpm-v"; then
        rm -f "$f"
        echo "[init] Removed (audio/image GGUF): $(basename $f)"
    fi
done

# ── 4. Disable vllm-backend embedding YAMLs ──────────────────────────────────
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    if grep -qiE "backend:[[:space:]]*vllm" "$yaml" 2>/dev/null && \
       grep -qiE "^embeddings:[[:space:]]*true"     "$yaml" 2>/dev/null; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (vllm embedding): $(basename "$yaml")"
    fi
done

# ── 5. Disable any YAML that references a remote model URL ───────────────────
# AIO ships YAMLs that point to huggingface:// / https:// / s3:// URLs.
# When LOCALAI_DISABLE_AUTODOWNLOAD is not fully honoured these trigger
# background downloads of hundreds of MB on every restart.
# Disable them all — users install models explicitly via the Models page.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    # Check every "model:" value line in the file (top-level and nested)
    if grep -E "^\s+model:\s" "$yaml" 2>/dev/null | \
       grep -qiE "huggingface://|https?://|s3://|hf\.co/"; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (remote URL ref): $(basename "$yaml")"
    fi
done

# ── 6. Disable YAMLs whose local model file is missing ───────────────────────
# Interrupted downloads leave a YAML behind but no GGUF on disk.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue

    model_ref=$(grep -E "^[[:space:]]+model:[[:space:]]" "$yaml" 2>/dev/null \
                | head -1 \
                | sed 's/[[:space:]]*model:[[:space:]]*//' \
                | tr -d '"'"'"' \r\n')
    [ -z "$model_ref" ] && continue

    # Remote URLs are already handled in step 5; skip here
    case "$model_ref" in
        http://*|https://*|huggingface://*|s3://*|hf.co/*) continue ;;
    esac

    case "$model_ref" in
        /*) model_path="$model_ref" ;;
        *)  model_path="/models/$model_ref" ;;
    esac

    [ -f "$model_path" ] && continue

    mv "$yaml" "${yaml}.disabled"
    echo "[init] Disabled (model file missing: $model_ref): $(basename "$yaml")"
done

exec /local-ai "$@"
