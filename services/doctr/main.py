import io
from fastapi import FastAPI, UploadFile, File, HTTPException
from PIL import Image
import numpy as np
from doctr.models import ocr_predictor
from doctr.io import DocumentFile

app = FastAPI(title="DocTR Service")

_predictor = None

def get_predictor():
    global _predictor
    if _predictor is None:
        _predictor = ocr_predictor(pretrained=True)
    return _predictor

@app.get("/health")
def health():
    return {"status": "ok", "service": "doctr"}

@app.post("/ocr")
async def ocr(file: UploadFile = File(...)):
    try:
        data = await file.read()
        content_type = file.content_type or ""
        if "pdf" in content_type:
            doc = DocumentFile.from_pdf(data)
        else:
            doc = DocumentFile.from_images([data])
        result = get_predictor()(doc)
        blocks, lines = [], []
        for page in result.pages:
            for block in page.blocks:
                for line in block.lines:
                    text = " ".join(w.value for w in line.words)
                    conf = float(np.mean([w.confidence for w in line.words])) if line.words else 0.0
                    lines.append({"text": text, "confidence": round(conf, 4)})
        full_text = "\n".join(l["text"] for l in lines)
        return {"text": full_text, "blocks": lines}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
