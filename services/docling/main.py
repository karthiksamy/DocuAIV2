import asyncio, math, tempfile, pathlib
from fastapi import FastAPI, UploadFile, File, HTTPException
from docling.document_converter import DocumentConverter, PdfFormatOption
from docling.datamodel.base_models import InputFormat
from docling.datamodel.pipeline_options import PdfPipelineOptions

app = FastAPI(title="Docling Service")

_converter: DocumentConverter | None = None


def get_converter() -> DocumentConverter:
    global _converter
    if _converter is None:
        pipeline_opts = PdfPipelineOptions(do_ocr=True, do_table_structure=True)
        _converter = DocumentConverter(
            format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline_opts)}
        )
    return _converter


def page_scores(result) -> list:
    """OCR confidence (0-1) of each page in order; None where nothing was OCRed."""
    try:
        pages = result.confidence.pages
        scores = [float(pages[n].ocr_score) for n in sorted(pages)]
        return [None if math.isnan(s) else round(s, 3) for s in scores]
    except Exception:  # older Docling without confidence scores
        return []


def page_texts(doc, whole: str) -> list:
    """[[page number, markdown], ...]; [] if that would lose any of the text."""
    try:
        pages = [[n, doc.export_to_markdown(page_no=n)] for n in sorted(doc.pages)]
        size = lambda text: sum(c.isalnum() for c in text)
        return pages if sum(size(t) for _, t in pages) >= size(whole) else []
    except Exception as e:
        print(f"[docling] page numbers unavailable: {e!r}", flush=True)
        return []


@app.get("/health")
def health():
    return {"status": "ok", "service": "docling"}


@app.post("/extract")
async def extract(file: UploadFile = File(...)):
    """Accept a PDF/image and return markdown + structured JSON."""
    tmp_path = None
    try:
        data   = await file.read()
        suffix = pathlib.Path(file.filename or "upload.pdf").suffix or ".pdf"

        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(data)
            tmp_path = tmp.name

        # Run blocking Docling conversion in a thread so the event loop stays free
        result     = await asyncio.to_thread(get_converter().convert, tmp_path)
        doc        = result.document
        markdown   = doc.export_to_markdown()
        structured = doc.export_to_dict()

        return {"markdown": markdown, "content": structured, "page_scores": page_scores(result),
                "pages": page_texts(doc, markdown)}
    except Exception as e:
        raise HTTPException(status_code=500, detail=repr(e))
    finally:
        if tmp_path:
            pathlib.Path(tmp_path).unlink(missing_ok=True)
