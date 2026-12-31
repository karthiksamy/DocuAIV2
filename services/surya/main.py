"""
Surya OCR microservice — works across all surya-ocr API generations:

  foundation (0.16.x, pinned): RecognitionPredictor(FoundationPredictor())
  predictor  (0.13+): DetectionPredictor / RecognitionPredictor classes
  new        (0.5–0.12): surya.model.detection.segformer + batch_* functions
  old        (0.4.x): surya.model.detection.model + run_ocr
"""
import io
import traceback
from fastapi import FastAPI, UploadFile, File, HTTPException
from PIL import Image

app = FastAPI(title="Surya OCR Service")

_models: dict = {}
_api_version: str = ""


def _init_models():
    global _api_version

    # ── Strategy 0: foundation-model API (surya-ocr 0.16.x — pinned version) ─
    try:
        from surya.detection import DetectionPredictor
        from surya.foundation import FoundationPredictor
        from surya.recognition import RecognitionPredictor
        det = DetectionPredictor()
        rec = RecognitionPredictor(FoundationPredictor())
        _models.update({"det": det, "rec": rec})
        _api_version = "foundation"
        print("[surya] loaded API=foundation", flush=True)
        return
    except Exception as e:
        print(f"[surya] foundation API unavailable: {e!r}", flush=True)

    # ── Strategy 1: predictor-based API (surya-ocr ≥ 0.13) ──────────────────
    try:
        from surya.detection import DetectionPredictor
        from surya.recognition import RecognitionPredictor
        _models["det"] = DetectionPredictor()
        _models["rec"] = RecognitionPredictor()
        _api_version = "predictor"
        print(f"[surya] loaded API=predictor", flush=True)
        return
    except (ImportError, AttributeError, Exception) as e:
        print(f"[surya] predictor API unavailable: {e}", flush=True)

    # ── Strategy 2: new API (surya-ocr 0.5–0.12) ────────────────────────────
    try:
        from surya.model.detection.segformer import (
            load_model as load_det_model, load_processor as load_det_processor,
        )
        from surya.model.recognition.encoderdecoder import load_model as load_rec_model
        from surya.model.recognition.processor import load_processor as load_rec_processor
        _models.update({
            "det_model": load_det_model(), "det_processor": load_det_processor(),
            "rec_model": load_rec_model(), "rec_processor": load_rec_processor(),
        })
        _api_version = "new"
        print(f"[surya] loaded API=new", flush=True)
        return
    except (ImportError, AttributeError, Exception) as e:
        print(f"[surya] new API unavailable: {e}", flush=True)

    # ── Strategy 3: old API (surya-ocr 0.4.x) ───────────────────────────────
    try:
        from surya.model.detection.model import (
            load_model as load_det_model, load_processor as load_det_processor,
        )
        from surya.model.recognition.model import load_model as load_rec_model
        from surya.model.recognition.processor import load_processor as load_rec_processor
        _models.update({
            "det_model": load_det_model(), "det_processor": load_det_processor(),
            "rec_model": load_rec_model(), "rec_processor": load_rec_processor(),
        })
        _api_version = "old"
        print(f"[surya] loaded API=old", flush=True)
        return
    except (ImportError, AttributeError, Exception) as e:
        print(f"[surya] old API unavailable: {e}", flush=True)

    raise RuntimeError("No compatible surya API found in the installed package.")


def get_models():
    if not _models:
        _init_models()
    return _models


def _ocr_image(image: Image.Image):
    m = get_models()

    if _api_version == "foundation":
        return m["rec"]([image], det_predictor=m["det"], math_mode=False)[0]

    if _api_version == "predictor":
        det_results = m["det"]([image])
        rec_results = m["rec"]([image], [["en"]], det_results)
        return rec_results[0]

    if _api_version == "new":
        from surya.detection import batch_text_detection
        from surya.recognition import batch_recognition
        det_results = batch_text_detection([image], m["det_model"], m["det_processor"])
        rec_results = batch_recognition(
            [image], [["en"]], m["rec_model"], m["rec_processor"], det_results,
        )
        return rec_results[0]

    # old API
    from surya.ocr import run_ocr
    results = run_ocr(
        [image], [["en"]],
        m["det_model"], m["det_processor"],
        m["rec_model"], m["rec_processor"],
    )
    return results[0]


@app.get("/health")
def health():
    return {"status": "ok", "service": "surya", "api": _api_version or "unloaded"}


@app.post("/ocr")
async def ocr(file: UploadFile = File(...)):
    try:
        data  = await file.read()
        image = Image.open(io.BytesIO(data)).convert("RGB")
        page  = _ocr_image(image)
        blocks = [
            {"text": line.text, "confidence": round(line.confidence, 4)}
            for line in page.text_lines
        ]
        return {"text": "\n".join(b["text"] for b in blocks), "blocks": blocks}
    except Exception as e:
        print(f"[surya] OCR error ({type(e).__name__}): {e}\n{traceback.format_exc()}", flush=True)
        raise HTTPException(status_code=500, detail=repr(e))
