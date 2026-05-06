import asyncio, tempfile, pathlib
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


@app.get("/health")
def health():
    return {"status": "ok", "service": "docling"}


@app.post("/extract")
async def extract(file: UploadFile = File(...)):
    """Accept a PDF/image and return markdown + structured JSON."""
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

        return {"markdown": markdown, "content": structured}
    except Exception as e:
        raise HTTPException(status_code=500, detail=repr(e))
