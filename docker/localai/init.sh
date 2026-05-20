#!/bin/sh
# LocalAI startup wrapper.
# Ensures NO models are auto-downloaded at startup — every model must be
# explicitly installed by the user via the Models page.
#
# Pass order:
#   1. Disable known audio / image / video model YAMLs by filename.
#   2. Disable any YAML that references audio / image content by keyword.
#   3. Remove already-downloaded audio / image / video asset files.
#   4. Disable backends unavailable in the standard (non-AIO) image.
#      4a. vllm-backend embedding configs (vllm doesn't run on CPU).
#      4b. sentence-transformers / transformers / bert Python backends
#          (require the AIO image; standard image only ships llama-cpp).
#   5. Disable ANY YAML that references a remote URL (huggingface://, https://, etc.).
#      These are AIO preload configs — they would trigger auto-downloads.
#      Users install models on demand via the Models page instead.
#   6. Disable YAMLs whose local model file is missing (interrupted downloads).
#   7. Patch llama-cpp embedding YAMLs to set batch: 2048 (default 512 causes
#      "input too large" 500 errors for chunks slightly over 512 tokens).
#      Runs on every start — fixes gallery-installed models on all deployments.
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
        "whisper|silero|piper|stable.diff|dreamshaper|mmproj|stable-diffusion|minicpm-v"; then
        rm -f "$f"
        echo "[init] Removed (audio/image GGUF): $(basename $f)"
    fi
done

# ── 4a. Disable vllm-backend embedding YAMLs ─────────────────────────────────
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    if grep -qiE "backend:[[:space:]]*vllm" "$yaml" 2>/dev/null && \
       grep -qiE "^embeddings:[[:space:]]*true"     "$yaml" 2>/dev/null; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (vllm embedding): $(basename "$yaml")"
    fi
done

# ── 4b. Disable Python-only backends (not in standard image) ─────────────────
# The standard localai/localai:latest only ships llama-cpp.
# sentence-transformers, transformers, bert, clip, t5 require the AIO image.
# These will always return 500 here — disable them so users get a clear error
# instead of a silent 500: install a GGUF model (llama-cpp backend) instead.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    if grep -qiE \
        "backend:[[:space:]]*(sentence.transformers|transformers|bert|clip|t5)" \
        "$yaml" 2>/dev/null; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (Python backend, needs AIO image): $(basename "$yaml")"
    fi
done

# ── 5. Disable any YAML that contains ANY remote URL anywhere ────────────────
# AIO ships YAMLs that point to huggingface:// / https:// / s3:// URLs in
# any field (model:, voice:, download_files:, sources:, uri:, url:, etc.).
# Scanning the whole file catches voice, rerank, and LLM preloads alike.
# Users install models explicitly via the Models page — nothing auto-downloads.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    if grep -qiE "huggingface://|https?://|s3://|hf\.co/" "$yaml" 2>/dev/null; then
        mv "$yaml" "${yaml}.disabled"
        echo "[init] Disabled (remote URL): $(basename "$yaml")"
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

# ── 7. Ensure llama-cpp embedding models have adequate physical batch size ──────
# LocalAI gallery installs llama-cpp models with default batch=512.
# Any text chunk > 512 tokens causes "input too large to process" 500 errors.
# Setting batch: 2048 lets llama-cpp process chunks up to 2048 tokens without
# failure.  This runs on every start so gallery-installed models are fixed
# automatically on all deployments — no per-system manual intervention needed.
for yaml in /models/*.yaml; do
    [ -f "$yaml" ] || continue
    grep -qiE "backend:[[:space:]]*llama.?cpp" "$yaml" 2>/dev/null || continue
    grep -qiE "^embeddings:[[:space:]]*true"   "$yaml" 2>/dev/null || continue
    if grep -q "^batch:" "$yaml" 2>/dev/null; then
        sed -i 's/^batch:.*/batch: 2048/' "$yaml"
        echo "[init] Updated batch → 2048: $(basename "$yaml")"
    else
        echo "batch: 2048" >> "$yaml"
        echo "[init] Added batch: 2048: $(basename "$yaml")"
    fi
done

exec /local-ai "$@"
