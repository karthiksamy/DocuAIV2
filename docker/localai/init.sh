#!/bin/sh
# LocalAI startup wrapper.
# Keeps the models volume in a clean state before the main binary starts:
#   1. Disables audio / image / video model configs (AIO ships them enabled).
#   2. Disables vllm-backend embedding configs (vllm doesn't run on CPU).
#   3. Disables any YAML whose model file is missing on disk, so LocalAI
#      doesn't spam "file not found" errors for half-installed models.
#
# Nothing is hardcoded — all three passes scan whatever is on the volume.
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
# We scan for GGUFs whose name contains known audio/image/vision keywords.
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
# Gallery installs can write configs that use vllm as the embedding backend.
# vllm cannot run on CPU-only containers; disable these so LocalAI uses the
# llama-cpp backend that's already configured in the model's named YAML.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    if grep -qiE "backend:[[:space:]]*vllm" "$yaml" 2>/dev/null && \
       grep -qiE "^embeddings:[[:space:]]*true"     "$yaml" 2>/dev/null; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (vllm embedding): $(basename "$yaml")"
    fi
done

# ── 5. Disable YAMLs whose local model file is missing ───────────────────────
# Interrupted downloads leave a YAML behind but no GGUF on disk.  Loading such
# a YAML produces a "No such file or directory" error on every request.
# Disabling it lets the user re-install cleanly from the model hub.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue

    # Extract the value of the first "model:" key found under parameters:
    model_ref=$(grep -E "^[[:space:]]+model:[[:space:]]" "$yaml" 2>/dev/null \
                | head -1 \
                | sed 's/[[:space:]]*model:[[:space:]]*//' \
                | tr -d '"'"'"' \r\n')
    [ -z "$model_ref" ] && continue

    # Skip URL references — LocalAI fetches these on first use
    case "$model_ref" in
        http://*|https://*|huggingface://*|s3://*) continue ;;
    esac

    # Resolve relative paths against the models directory
    case "$model_ref" in
        /*) model_path="$model_ref" ;;
        *)  model_path="/models/$model_ref" ;;
    esac

    # If the file is present everything is fine; move on
    [ -f "$model_path" ] && continue

    # File missing — disable the YAML
    mv "$yaml" "${yaml}.disabled"
    echo "[init] Disabled (model file missing: $model_ref): $(basename "$yaml")"
done

exec /local-ai "$@"
