import io, os
import numpy as np
from fastapi import FastAPI, UploadFile, File, HTTPException
from PIL import Image
import easyocr

app = FastAPI(title="EasyOCR Service")

_reader: easyocr.Reader | None = None

def get_reader() -> easyocr.Reader:
    global _reader
    if _reader is None:
        langs = os.getenv("EASYOCR_LANGS", "en").split(",")
        gpu = os.getenv("EASYOCR_GPU", "true").lower() == "true"
        _reader = easyocr.Reader(langs, gpu=gpu)
    return _reader

@app.get("/health")
def health():
    return {"status": "ok", "service": "easyocr"}

@app.post("/ocr")
async def ocr(file: UploadFile = File(...)):
    try:
        data = await file.read()
        img = np.array(Image.open(io.BytesIO(data)).convert("RGB"))
        results = get_reader().readtext(img)
        blocks = [{"text": r[1], "confidence": round(float(r[2]), 4), "bbox": r[0]} for r in results]
        full_text = "\n".join(b["text"] for b in blocks)
        return {"text": full_text, "blocks": blocks}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
