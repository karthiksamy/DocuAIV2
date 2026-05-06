import asyncio
from fastapi import FastAPI, UploadFile, File, HTTPException

app = FastAPI(title="MinerU (magic-pdf) Service")


@app.get("/health")
def health():
    return {"status": "ok", "service": "mineru"}


def _extract_sync(data: bytes) -> dict:
    """
    Text-layer extraction via PyMuPDF.
    Scanned/image-only PDFs return empty markdown, which the worker treats
    as a signal to fall through to per-page OCR.
    """
    import fitz  # PyMuPDF — installed as a magic-pdf dependency

    doc = fitz.open(stream=data, filetype="pdf")
    pages_text = []
    for page in doc:
        # prefer markdown output (preserves headings/lists); fall back to plain text
        text = page.get_text("markdown", sort=True)
        if not text.strip():
            text = page.get_text("text", sort=True)
        pages_text.append(text)
    doc.close()

    return {
        "markdown": "\n\n---\n\n".join(pages_text),
        "content": pages_text,
    }


@app.post("/extract")
async def extract(file: UploadFile = File(...)):
    """Accept a PDF and return extracted markdown (text-layer only)."""
    try:
        data = await file.read()
        result = await asyncio.to_thread(_extract_sync, data)
        return result
    except Exception as e:
        import traceback
        print(f"[mineru] extract error ({type(e).__name__}): {e}\n{traceback.format_exc()}", flush=True)
        raise HTTPException(status_code=500, detail=repr(e))
