import io, os
from fastapi import FastAPI, UploadFile, File, HTTPException
from PIL import Image
import pytesseract

app = FastAPI(title="Tesseract Service")

@app.get("/health")
def health():
    return {"status": "ok", "service": "tesseract"}

@app.post("/ocr")
async def ocr(file: UploadFile = File(...)):
    try:
        data = await file.read()
        lang = os.getenv("TESSERACT_LANG", "eng")
        img = Image.open(io.BytesIO(data)).convert("RGB")
        text = pytesseract.image_to_string(img, lang=lang)
        detail = pytesseract.image_to_data(img, lang=lang, output_type=pytesseract.Output.DICT)
        blocks = [
            {"text": detail["text"][i], "confidence": detail["conf"][i] / 100}
            for i in range(len(detail["text"]))
            if detail["text"][i].strip() and detail["conf"][i] > 0
        ]
        return {"text": text.strip(), "blocks": blocks}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
