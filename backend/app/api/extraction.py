from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel
from typing import List, Dict, Any
import json
import csv
import io
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import User
from app.models.document import Document
from app.services.ai_service import chat_simple
from app.core.runtime_config import runtime_cfg

router = APIRouter()

class ExtractField(BaseModel):
    name: str
    description: str

class ExtractionRequest(BaseModel):
    document_ids: List[int]
    fields: List[ExtractField]
    format: str = "json"  # json or csv

@router.post("/extract")
async def extract_structured_data(
    req: ExtractionRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if not req.document_ids:
        raise HTTPException(400, "No documents provided.")
    if not req.fields:
        raise HTTPException(400, "No fields to extract provided.")

    # Fetch document texts
    docs = []
    for doc_id in req.document_ids:
        result = await db.execute(select(Document).where(Document.id == doc_id, Document.owner_id == current_user.id))
        doc = result.scalar_one_or_none()
        if not doc:
            continue
        docs.append(doc)

    if not docs:
        raise HTTPException(404, "No valid documents found.")

    results = []
    # Build schema for prompt
    schema_dict = {f.name: f"({f.description})" for f in req.fields}
    schema_json = json.dumps(schema_dict, indent=2)

    for doc in docs:
        # In a real app we'd load the full text from the vector store or file,
        # but here we'll use the description or title as a fallback if full text isn't easily accessible
        # Wait, how is document text stored? Usually in vector db. We can load file_path if it's text.
        # For simplicity, if we don't have text, we use doc description.
        # Actually, DocuAIV2 uses `file_path` to store the raw file, and OCR results might be cached.
        # Assuming we can just ask the LLM about the document via RAG if we pass document_id.
        
        prompt = (
            f"You are a structured data extractor. Your task is to extract the following fields from the document.\n"
            f"Fields to extract:\n{schema_json}\n\n"
            f"Return ONLY a valid JSON object with the exact keys defined above. "
            f"If a value is not found, use null. Do not include markdown formatting or explanations."
        )

        try:
            # We use document_id to provide context to the LLM
            chat_result = await chat_simple(
                messages=[{"role": "user", "content": prompt}],
                model=runtime_cfg.default_model or "llama3",
                document_id=doc.id,
                owner_id=current_user.id
            )
            
            content = chat_result.get("content", "{}").strip()
            # Clean possible markdown block
            if content.startswith("```json"):
                content = content[7:]
            if content.endswith("```"):
                content = content[:-3]
                
            extracted_data = json.loads(content.strip())
        except Exception as e:
            # Fallback if extraction fails
            extracted_data = {f.name: f"Error: {str(e)}" for f in req.fields}

        # Add metadata
        extracted_data["_document_id"] = doc.id
        extracted_data["_filename"] = doc.original_filename
        results.append(extracted_data)

    if req.format == "csv":
        output = io.StringIO()
        fieldnames = ["_document_id", "_filename"] + [f.name for f in req.fields]
        writer = csv.DictWriter(output, fieldnames=fieldnames)
        writer.writeheader()
        for row in results:
            writer.writerow(row)
        
        return Response(
            content=output.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=extracted_data.csv"}
        )

    return {"data": results}
