import tempfile, pathlib
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import pypandoc

app = FastAPI(title="Pandoc Service")

SUPPORTED_FORMATS = ["markdown", "html", "docx", "pdf", "rst", "latex", "plain"]

class ConvertRequest(BaseModel):
    content: str
    from_format: str = "markdown"
    to_format: str = "html"

@app.get("/health")
def health():
    return {"status": "ok", "service": "pandoc"}

@app.get("/formats")
def formats():
    return {"supported": SUPPORTED_FORMATS}

@app.post("/convert")
def convert(req: ConvertRequest):
    if req.from_format not in SUPPORTED_FORMATS or req.to_format not in SUPPORTED_FORMATS:
        raise HTTPException(status_code=400, detail=f"Unsupported format. Use: {SUPPORTED_FORMATS}")
    try:
        result = pypandoc.convert_text(req.content, req.to_format, format=req.from_format)
        return {"output": result, "from": req.from_format, "to": req.to_format}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
