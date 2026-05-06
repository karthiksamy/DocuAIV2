from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from typing import List, Optional
from pydantic import BaseModel
from datetime import datetime

from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import User
from app.models.document import CloudSource, CloudFile

router = APIRouter()

class CloudSourceCreate(BaseModel):
    provider: str
    name: str
    connection_uri: str
    sync_frequency: Optional[str] = "manual"

class CloudSourceResponse(BaseModel):
    id: int
    provider: str
    name: str
    connection_uri: str
    sync_frequency: str
    status: str
    files_synced: int
    created_at: datetime
    last_sync_at: Optional[datetime]

    class Config:
        from_attributes = True

@router.get("/", response_model=List[CloudSourceResponse])
async def list_cloud_sources(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(select(CloudSource).where(CloudSource.owner_id == current_user.id))
    return result.scalars().all()

@router.post("/", response_model=CloudSourceResponse, status_code=201)
async def create_cloud_source(
    req: CloudSourceCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    source = CloudSource(
        owner_id=current_user.id,
        provider=req.provider,
        name=req.name,
        connection_uri=req.connection_uri,
        sync_frequency=req.sync_frequency,
        status="pending"
    )
    db.add(source)
    await db.commit()
    await db.refresh(source)
    return source

@router.delete("/{source_id}", status_code=204)
async def delete_cloud_source(
    source_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(select(CloudSource).where(CloudSource.id == source_id, CloudSource.owner_id == current_user.id))
    source = result.scalar_one_or_none()
    if not source:
        raise HTTPException(404, "Cloud source not found")
    
    await db.delete(source)
    await db.commit()

@router.post("/{source_id}/sync")
async def trigger_sync(
    source_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(select(CloudSource).where(CloudSource.id == source_id, CloudSource.owner_id == current_user.id))
    source = result.scalar_one_or_none()
    if not source:
        raise HTTPException(404, "Cloud source not found")
        
    source.status = "syncing"
    await db.commit()
    
    # Trigger celery task here
    from app.worker import sync_cloud_source
    sync_cloud_source.delay(source_id)
    
    return {"message": "Sync started"}
