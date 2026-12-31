"""
vector_store.py
---------------
PostgreSQL + pgvector — full replacement for ChromaDB.

Tables
------
  document_chunks   uploaded documents (PDF, DOCX, images, etc.)
  web_chunks        crawled web pages

Schema (both tables identical)
------
  id          SERIAL PRIMARY KEY
  chunk_id    TEXT UNIQUE          deterministic e.g. doc_5_chunk_3
  content     TEXT                 clean plain-text chunk
  embedding   vector(768)          nomic-embed-text
  metadata    JSONB                owner_id, document_id, filename ...
  division_id    INTEGER              organisation division (NULL = unassigned)
  category_id    INTEGER              document category (NULL = unassigned)
  subcategory_id INTEGER              document sub-category (NULL = unassigned)
  created_at  TIMESTAMPTZ

Indexes
-------
  HNSW  (embedding vector_cosine_ops)   fast ANN search
  GIN   (metadata)                      fast JSONB filter
  BTREE (division_id)                   fast division filter
  BTREE (category_id)                   fast category filter
  BTREE (subcategory_id)                fast sub-category filter

Requirements
------------
  pip install psycopg2-binary
  Docker image: pgvector/pgvector:pg16
  Settings: POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB,
            POSTGRES_USER, POSTGRES_PASSWORD
"""

import json
import structlog
from contextlib import contextmanager
from typing import Any, Dict, List, Optional

import psycopg2
import psycopg2.extras
from psycopg2.extras import RealDictCursor

from app.core.config import settings
from app.services.embedding import embed_texts

logger = structlog.get_logger()

DOC_TABLE = "document_chunks"
WEB_TABLE = "web_chunks"
EMBED_DIM = 768   # default; overridden at runtime by runtime_cfg.embed_dim

# pgvector hard limit for both HNSW and IVFFlat ANN indexes.
_PGVECTOR_MAX_DIM = 2000


def _embed_dim() -> int:
    """Return the current configured embedding dimension."""
    try:
        from app.core.runtime_config import runtime_cfg
        return runtime_cfg.embed_dim
    except Exception:
        return EMBED_DIM


def _create_vector_index(cur, table: str, dim: int, if_not_exists: bool = True) -> None:
    """
    Create an ANN index for the embedding column.
    pgvector supports HNSW (and IVFFlat) only up to 2000 dimensions.
    For dims > 2000 we skip index creation — queries fall back to sequential
    scan, which is correct but slower. Admins should use a dedicated
    embedding model (dim ≤ 2000) to restore fast ANN search.
    """
    if dim > _PGVECTOR_MAX_DIM:
        logger.warning(
            "Skipping ANN index — embedding dimension exceeds pgvector limit. "
            "Switch to a dedicated embedding model with ≤ 2000 dimensions to enable fast search.",
            table=table, dim=dim, limit=_PGVECTOR_MAX_DIM,
        )
        return
    exists_clause = "IF NOT EXISTS " if if_not_exists else ""
    cur.execute(f"""
        CREATE INDEX {exists_clause}idx_{table}_hnsw
        ON {table} USING hnsw (embedding vector_cosine_ops);
    """)


# ── Connection ────────────────────────────────────────────────────────────────

def _get_conn():
    return psycopg2.connect(
        host=settings.POSTGRES_HOST,
        port=int(settings.POSTGRES_PORT),
        dbname=settings.POSTGRES_DB,
        user=settings.POSTGRES_USER,
        password=settings.POSTGRES_PASSWORD,
    )


@contextmanager
def _db():
    conn = _get_conn()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ── Schema bootstrap ──────────────────────────────────────────────────────────

def ensure_schema() -> None:
    """
    Idempotent — creates extension, tables, and indexes if missing.
    Call once at application startup.
    """
    with _db() as conn:
        with conn.cursor() as cur:
            cur.execute("CREATE EXTENSION IF NOT EXISTS vector;")

            for table in (DOC_TABLE, WEB_TABLE):
                cur.execute(f"""
                    CREATE TABLE IF NOT EXISTS {table} (
                        id             SERIAL PRIMARY KEY,
                        chunk_id       TEXT UNIQUE  NOT NULL,
                        content        TEXT         NOT NULL,
                        embedding      vector({EMBED_DIM}),
                        metadata       JSONB        NOT NULL DEFAULT '{{}}',
                        division_id    INTEGER,
                        category_id    INTEGER,
                        subcategory_id INTEGER,
                        created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
                    );
                """)
                # Migrate existing tables that predate these columns
                cur.execute(f"""
                    ALTER TABLE {table}
                        ADD COLUMN IF NOT EXISTS division_id INTEGER,
                        ADD COLUMN IF NOT EXISTS category_id INTEGER,
                        ADD COLUMN IF NOT EXISTS subcategory_id INTEGER;
                """)
                # ANN index — HNSW (≤2000 dims) or IVFFlat (>2000 dims)
                _create_vector_index(cur, table, EMBED_DIM, if_not_exists=True)
                # GIN index for fast metadata key=value filters
                cur.execute(f"""
                    CREATE INDEX IF NOT EXISTS idx_{table}_meta
                    ON {table} USING gin (metadata);
                """)
                # BTREE indexes for division/category direct-column filters
                cur.execute(f"""
                    CREATE INDEX IF NOT EXISTS idx_{table}_division
                    ON {table} (division_id);
                """)
                cur.execute(f"""
                    CREATE INDEX IF NOT EXISTS idx_{table}_category
                    ON {table} (category_id);
                """)
                cur.execute(f"""
                    CREATE INDEX IF NOT EXISTS idx_{table}_subcategory
                    ON {table} (subcategory_id);
                """)

            # system_settings — singleton row used by the worker to track reindex progress
            cur.execute("""
                CREATE TABLE IF NOT EXISTS system_settings (
                    id               INTEGER PRIMARY KEY DEFAULT 1,
                    reindex_status   VARCHAR(20)  NOT NULL DEFAULT 'idle',
                    reindex_progress INTEGER      NOT NULL DEFAULT 0,
                    updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
                    CONSTRAINT system_settings_singleton CHECK (id = 1)
                );
            """)
            cur.execute("""
                INSERT INTO system_settings (id) VALUES (1)
                ON CONFLICT (id) DO NOTHING;
            """)

            # app_settings — singleton row for application configuration
            cur.execute("""
                CREATE TABLE IF NOT EXISTS app_settings (
                    id                        INTEGER PRIMARY KEY DEFAULT 1,
                    app_name                  VARCHAR(100) NOT NULL DEFAULT 'DocuAI',
                    tagline                   VARCHAR(255),
                    logo_url                  VARCHAR(500),
                    favicon_url               VARCHAR(500),
                    primary_color             VARCHAR(20) NOT NULL DEFAULT '#7C6AF5',
                    support_email             VARCHAR(255),
                    password_expiry_days      INTEGER NOT NULL DEFAULT 90,
                    default_model             VARCHAR(200),
                    embedding_model           VARCHAR(200),
                    chunk_size                INTEGER NOT NULL DEFAULT 1000,
                    chunk_overlap             INTEGER NOT NULL DEFAULT 200,
                    embed_dim                 INTEGER NOT NULL DEFAULT 768,
                    chunking_strategy         VARCHAR(20) NOT NULL DEFAULT 'recursive',
                    ocr_engine                VARCHAR(50) NOT NULL DEFAULT 'easyocr',
                    llm_context_size          INTEGER NOT NULL DEFAULT 8192,
                    system_prompt             TEXT,
                    llm_correction_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
                    chat_backend              VARCHAR(20) NOT NULL DEFAULT 'ollama',
                    embedding_backend         VARCHAR(20) NOT NULL DEFAULT 'ollama',
                    correction_backend        VARCHAR(20) NOT NULL DEFAULT 'ollama',
                    vllm_host                 VARCHAR(500),
                    vllm_chat_model           VARCHAR(200),
                    vllm_embedding_model      VARCHAR(200),
                    anythingllm_host          VARCHAR(500),
                    anythingllm_api_key       VARCHAR(500),
                    anythingllm_chat_model    VARCHAR(200),
                    anythingllm_embedding_model VARCHAR(200),
                    localai_host              VARCHAR(500),
                    localai_api_key           VARCHAR(500),
                    localai_chat_model        VARCHAR(200),
                    localai_embedding_model   VARCHAR(200),
                    lmstudio_host             VARCHAR(500),
                    lmstudio_api_key          VARCHAR(500),
                    lmstudio_chat_model       VARCHAR(200),
                    lmstudio_embedding_model  VARCHAR(200),
                    llamacpp_host             VARCHAR(500),
                    llamacpp_chat_model       VARCHAR(200),
                    llamacpp_embedding_model  VARCHAR(200),
                    updated_at                TIMESTAMPTZ,
                    CONSTRAINT app_settings_singleton CHECK (id = 1)
                );
            """)
            cur.execute("""
                INSERT INTO app_settings (id) VALUES (1)
                ON CONFLICT (id) DO NOTHING;
            """)

            # Migrate app_settings — add llm_correction_enabled if missing
            cur.execute("""
                ALTER TABLE app_settings
                    ADD COLUMN IF NOT EXISTS llm_correction_enabled BOOLEAN NOT NULL DEFAULT FALSE;
            """)

            # Migrate app_settings — add additional columns if missing
            cur.execute("""
                ALTER TABLE app_settings
                    ADD COLUMN IF NOT EXISTS chunking_strategy VARCHAR(20) DEFAULT 'recursive',
                    ADD COLUMN IF NOT EXISTS ocr_engine VARCHAR(50) DEFAULT 'easyocr',
                    ADD COLUMN IF NOT EXISTS llm_context_size INTEGER DEFAULT 8192,
                    ADD COLUMN IF NOT EXISTS system_prompt TEXT;
            """)

            # Migrate app_settings — add vLLM backend columns if missing
            cur.execute("""
                ALTER TABLE app_settings
                    ADD COLUMN IF NOT EXISTS chat_backend VARCHAR(20) NOT NULL DEFAULT 'ollama',
                    ADD COLUMN IF NOT EXISTS embedding_backend VARCHAR(20) NOT NULL DEFAULT 'ollama',
                    ADD COLUMN IF NOT EXISTS correction_backend VARCHAR(20) NOT NULL DEFAULT 'ollama',
                    ADD COLUMN IF NOT EXISTS vllm_host VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS vllm_chat_model VARCHAR(200),
                    ADD COLUMN IF NOT EXISTS vllm_embedding_model VARCHAR(200);
            """)

            # Migrate app_settings — add AnythingLLM backend columns if missing
            cur.execute("""
                ALTER TABLE app_settings
                    ADD COLUMN IF NOT EXISTS anythingllm_host VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS anythingllm_api_key VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS anythingllm_chat_model VARCHAR(200),
                    ADD COLUMN IF NOT EXISTS anythingllm_embedding_model VARCHAR(200);
            """)

            # Migrate app_settings — add LocalAI, LM Studio, and llama.cpp backend columns if missing
            cur.execute("""
                ALTER TABLE app_settings
                    ADD COLUMN IF NOT EXISTS localai_host VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS localai_api_key VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS localai_chat_model VARCHAR(200),
                    ADD COLUMN IF NOT EXISTS localai_embedding_model VARCHAR(200),
                    ADD COLUMN IF NOT EXISTS lmstudio_host VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS lmstudio_api_key VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS lmstudio_chat_model VARCHAR(200),
                    ADD COLUMN IF NOT EXISTS lmstudio_embedding_model VARCHAR(200),
                    ADD COLUMN IF NOT EXISTS llamacpp_host VARCHAR(500),
                    ADD COLUMN IF NOT EXISTS llamacpp_chat_model VARCHAR(200),
                    ADD COLUMN IF NOT EXISTS llamacpp_embedding_model VARCHAR(200);
            """)

    logger.info("pgvector schema ready", tables=[DOC_TABLE, WEB_TABLE])

    # FTS GIN index — separate transaction so a failure never blocks the rest of the schema.
    # to_tsvector('english', ...) requires the English FTS dictionary (standard in PostgreSQL).
    # Falls back gracefully: full_text_search() returns [] if this index is absent.
    for table in (DOC_TABLE, WEB_TABLE):
        try:
            with _db() as conn:
                with conn.cursor() as cur:
                    cur.execute(f"""
                        CREATE INDEX IF NOT EXISTS idx_{table}_fts
                        ON {table} USING gin(to_tsvector('english', content));
                    """)
            logger.info("FTS GIN index ready", table=table)
        except Exception as e:
            logger.warning("FTS GIN index creation failed — full-text search will be unavailable",
                           table=table, error=str(e))


def migrate_embedding_dimension(new_dim: int) -> None:
    """
    Drop the embedding column on both chunk tables and recreate it with new_dim.
    Also clears all rows so they can be re-embedded with the new model.
    Call this before triggering a full reindex when the embedding model changes.
    """
    logger.warning("Migrating embedding dimension", new_dim=new_dim)
    with _db() as conn:
        with conn.cursor() as cur:
            for table in (DOC_TABLE, WEB_TABLE):
                # Remove HNSW index first (it depends on the column type)
                cur.execute(f"DROP INDEX IF EXISTS idx_{table}_hnsw;")
                # Drop existing embedding column and all rows
                cur.execute(f"TRUNCATE TABLE {table};")
                cur.execute(f"ALTER TABLE {table} DROP COLUMN IF EXISTS embedding;")
                cur.execute(f"ALTER TABLE {table} ADD COLUMN embedding vector({new_dim});")
                # Recreate ANN index (HNSW or IVFFlat depending on dimension)
                _create_vector_index(cur, table, new_dim, if_not_exists=False)
    logger.info("Embedding dimension migration complete", new_dim=new_dim)


def clear_all_chunks() -> None:
    """Delete all chunk rows (used before full reindex without dimension change)."""
    with _db() as conn:
        with conn.cursor() as cur:
            for table in (DOC_TABLE, WEB_TABLE):
                cur.execute(f"TRUNCATE TABLE {table};")
    logger.info("All chunks cleared for reindex")


def check_postgres() -> None:
    """Health check — raises RuntimeError if PostgreSQL is unreachable."""
    try:
        with _db() as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT 1")
        logger.info("PostgreSQL reachable")
    except Exception as e:
        raise RuntimeError(f"PostgreSQL unreachable: {e}") from e


# ── Write ─────────────────────────────────────────────────────────────────────

def upsert_chunks(
    table: str,
    chunks: List[str],
    ids: List[str],
    metadatas: List[Dict],
) -> None:
    """
    Embed chunks then upsert into PostgreSQL.
    ON CONFLICT updates existing rows — safe to call repeatedly.

    Performance:
    - Embedding uses async concurrent batching (128 texts/batch, 4 parallel)
    - Falls back to serial embedding if async loop unavailable
    - DB inserts at 200 rows/call to reduce round-trips
    """
    import time as _time

    if not chunks:
        return

    logger.info("Embedding chunks", table=table, count=len(chunks))

    # ── Embed (prefer concurrent async path) ──────────────────────────
    t0 = _time.perf_counter()
    try:
        import asyncio
        from app.services.embedding import embed_texts_concurrent

        try:
            loop = asyncio.get_event_loop()
            if loop.is_closed():
                raise RuntimeError
        except RuntimeError:
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)

        all_embeddings = loop.run_until_complete(embed_texts_concurrent(chunks))
    except Exception as e:
        logger.warning(
            "Concurrent embedding failed, falling back to serial",
            error=repr(e),
        )
        # Serial fallback with larger batch size
        from app.services.embedding import EMBED_BATCH_SIZE
        all_embeddings: List[List[float]] = []
        for i in range(0, len(chunks), EMBED_BATCH_SIZE):
            all_embeddings.extend(embed_texts(chunks[i: i + EMBED_BATCH_SIZE]))

    embed_elapsed = _time.perf_counter() - t0
    logger.info(
        "Embedding complete",
        table=table,
        count=len(chunks),
        elapsed=f"{embed_elapsed:.2f}s",
        texts_per_sec=f"{len(chunks) / max(embed_elapsed, 0.001):.1f}",
    )

    if len(all_embeddings) != len(chunks):
        raise ValueError(
            f"Embedding count mismatch: got {len(all_embeddings)}, "
            f"expected {len(chunks)}"
        )

    def _int_or_none(meta: Dict, key: str) -> Optional[int]:
        v = meta.get(key)
        try:
            return int(v) if v is not None else None
        except (ValueError, TypeError):
            return None

    rows = [
        (
            ids[i],
            chunks[i],
            all_embeddings[i],
            json.dumps(metadatas[i]),
            _int_or_none(metadatas[i], "division_id"),
            _int_or_none(metadatas[i], "category_id"),
            _int_or_none(metadatas[i], "subcategory_id"),
        )
        for i in range(len(chunks))
    ]

    # ── DB upsert ─────────────────────────────────────────────────────
    _UPSERT_SQL = f"""
                INSERT INTO {table} (chunk_id, content, embedding, metadata, division_id, category_id, subcategory_id)
                VALUES %s
                ON CONFLICT (chunk_id) DO UPDATE SET
                    content        = EXCLUDED.content,
                    embedding      = EXCLUDED.embedding,
                    metadata       = EXCLUDED.metadata,
                    division_id    = EXCLUDED.division_id,
                    category_id    = EXCLUDED.category_id,
                    subcategory_id = EXCLUDED.subcategory_id,
                    created_at     = NOW()
                """
    t1 = _time.perf_counter()
    try:
        with _db() as conn:
            with conn.cursor() as cur:
                psycopg2.extras.execute_values(
                    cur, _UPSERT_SQL, rows,
                    template="(%s, %s, %s::vector, %s::jsonb, %s, %s, %s)",
                    page_size=200,
                )
    except psycopg2.errors.DataException as exc:
        # Embedding dimension mismatch — auto-migrate and retry once.
        actual_dim = len(all_embeddings[0]) if all_embeddings else None
        logger.warning(
            "Dimension mismatch — migrating embedding column",
            error=str(exc),
            actual_dim=actual_dim,
        )
        if actual_dim:
            migrate_embedding_dimension(actual_dim)
            with _db() as conn:
                with conn.cursor() as cur:
                    psycopg2.extras.execute_values(
                        cur, _UPSERT_SQL, rows,
                        template="(%s, %s, %s::vector, %s::jsonb, %s, %s, %s)",
                        page_size=200,
                    )
        else:
            raise
    db_elapsed = _time.perf_counter() - t1

    logger.info(
        "Upsert complete",
        table=table,
        rows=len(rows),
        embed_time=f"{embed_elapsed:.2f}s",
        db_time=f"{db_elapsed:.2f}s",
        total_time=f"{embed_elapsed + db_elapsed:.2f}s",
    )


def update_chunk_content(
    table: str,
    chunk_id: str,
    new_content: str,
) -> bool:
    """
    Update the content of a single chunk and re-embed it.
    Returns True if chunk was found and updated, False otherwise.
    """
    # Get current metadata for the chunk
    with _db() as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                f"SELECT content, metadata, division_id, category_id, subcategory_id FROM {table} WHERE chunk_id = %s",
                (chunk_id,)
            )
            row = cur.fetchone()
            if not row:
                return False
            
            metadata = row["metadata"]
            if not isinstance(metadata, dict):
                metadata = json.loads(metadata)
            
            # Re-embed the new content
            new_embedding = embed_texts([new_content])[0]
            
            # Update the chunk
            cur.execute(
                f"""
                UPDATE {table} 
                SET content = %s, embedding = %s::vector, created_at = NOW()
                WHERE chunk_id = %s
                """,
                (new_content, new_embedding, chunk_id)
            )
    
    logger.info("Chunk updated", table=table, chunk_id=chunk_id)
    return True

def delete_by_metadata(table: str, key: str, value: Any) -> int:
# ── Delete ────────────────────────────────────────────────────────────────────
    """Delete all rows where metadata->>key = value. Returns deleted count."""
    with _db() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"DELETE FROM {table} WHERE metadata->>%s = %s",
                (key, str(value)),
            )
            deleted = cur.rowcount
    logger.info("Deleted chunks", table=table, key=key, value=value, count=deleted)
    return deleted


def truncate_table(table: str) -> None:
    """Remove ALL rows — used for full reindex."""
    with _db() as conn:
        with conn.cursor() as cur:
            cur.execute(f"TRUNCATE TABLE {table} RESTART IDENTITY;")
    logger.info("Table truncated", table=table)


# ── Search ────────────────────────────────────────────────────────────────────

def semantic_search(
    table: str,
    query: str,
    n_results: int = 0,
    filter_key: Optional[str] = None,
    filter_value: Optional[Any] = None,
    filters: Optional[Dict[str, Any]] = None,
    query_vector: Optional[List[float]] = None,
) -> List[Dict]:
    """
    Cosine similarity search using pgvector <=> operator.

    n_results = 0   →  no LIMIT (return all matching rows)
    n_results > 0   →  return top-N rows

    filters         →  dict of JSONB key=value conditions (AND logic)
                       e.g. {"division_id": "3", "category_id": "7"}
                       Takes precedence over legacy filter_key/filter_value.

    query_vector    →  pre-computed embedding; skips the Ollama embed call.

    Returns list[dict] with keys: chunk_id, content, metadata, score.
    """
    # Columns with dedicated DB columns — filter directly, not via JSONB
    _COLUMN_FILTERS = {"division_id", "category_id", "subcategory_id"}

    vec = query_vector if query_vector is not None else embed_texts([query])[0]
    vec_str = "[" + ",".join(str(v) for v in vec) + "]"

    where_sql = ""
    params: List[Any] = [vec_str]   # first placeholder: score calc

    if filters:
        conditions = []
        for k, v in filters.items():
            if k in _COLUMN_FILTERS:
                conditions.append(f"{k} = %s")
                params.append(int(v))
            else:
                conditions.append("metadata->>%s = %s")
                params += [str(k), str(v)]
        where_sql = "WHERE " + " AND ".join(conditions)
    elif filter_key is not None and filter_value is not None:
        if filter_key in _COLUMN_FILTERS:
            where_sql = f"WHERE {filter_key} = %s"
            params.append(int(filter_value))
        else:
            where_sql = "WHERE metadata->>%s = %s"
            params += [filter_key, str(filter_value)]

    limit_sql = f"LIMIT {n_results}" if n_results > 0 else ""

    # vec_str used twice: once for score, once for ORDER BY
    sql = f"""
        SELECT
            chunk_id,
            content,
            metadata,
            division_id,
            category_id,
            subcategory_id,
            1 - (embedding <=> %s::vector) AS score
        FROM {table}
        {where_sql}
        ORDER BY embedding <=> %s::vector
        {limit_sql}
    """
    params.append(vec_str)   # second placeholder: ORDER BY

    with _db() as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = cur.fetchall()

    results = []
    for row in rows:
        meta = row["metadata"]
        if not isinstance(meta, dict):
            meta = json.loads(meta)
        results.append({
            "chunk_id":       row["chunk_id"],
            "content":        row["content"],
            "metadata":       meta,
            "division_id":    row["division_id"],
            "category_id":    row["category_id"],
            "subcategory_id": row["subcategory_id"],
            "score":          float(row["score"]),
        })
    return results


def keyword_search(
    table: str,
    pattern: str,
    filter_key: Optional[str] = None,
    filter_value: Optional[Any] = None,
    filters: Optional[Dict[str, Any]] = None,
    n_results: int = 20,
) -> List[Dict]:
    """
    ILIKE text search — used as supplementary retrieval for section/clause number queries.
    Finds chunks whose content contains the literal pattern (e.g. '204.').
    Returns list[dict] with score=0.0 (score is assigned later by hybrid reranking).
    """
    _COLUMN_FILTERS = {"division_id", "category_id", "subcategory_id"}

    where_parts = ["content ILIKE %s"]
    params: List[Any] = [f"%{pattern}%"]

    if filters:
        for k, v in filters.items():
            if k in _COLUMN_FILTERS:
                where_parts.append(f"{k} = %s")
                params.append(int(v))
            else:
                where_parts.append("metadata->>%s = %s")
                params += [str(k), str(v)]
    elif filter_key is not None and filter_value is not None:
        if filter_key in _COLUMN_FILTERS:
            where_parts.append(f"{filter_key} = %s")
            params.append(int(filter_value))
        else:
            where_parts.append("metadata->>%s = %s")
            params += [filter_key, str(filter_value)]

    where_sql = "WHERE " + " AND ".join(where_parts)

    sql = f"""
        SELECT chunk_id, content, metadata, division_id, category_id, subcategory_id
        FROM {table}
        {where_sql}
        LIMIT {n_results}
    """

    with _db() as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, params)
            rows = cur.fetchall()

    results = []
    for row in rows:
        meta = row["metadata"]
        if not isinstance(meta, dict):
            meta = json.loads(meta)
        results.append({
            "chunk_id":       row["chunk_id"],
            "content":        row["content"],
            "metadata":       meta,
            "division_id":    row["division_id"],
            "category_id":    row["category_id"],
            "subcategory_id": row["subcategory_id"],
            "score":          0.0,
        })
    return results


def full_text_search(
    table: str,
    query: str,
    filter_key: Optional[str] = None,
    filter_value: Optional[Any] = None,
    filters: Optional[Dict[str, Any]] = None,
    n_results: int = 60,
) -> List[Dict]:
    """
    PostgreSQL full-text search using tsvector + plainto_tsquery.

    Uses the GIN index on to_tsvector('english', content) for fast retrieval.
    plainto_tsquery applies English stemming so:
      - 'delegate' matches 'delegates', 'delegated', 'delegation'
      - 'XVII' is treated as a literal token (matches Roman numerals)
      - '204' matches '204' literally (section numbers)

    Results are ranked by ts_rank_cd and returned in descending order.
    Returns an empty list (not an error) if no FTS matches exist.
    """
    _COLUMN_FILTERS = {"division_id", "category_id", "subcategory_id"}

    where_parts = ["to_tsvector('english', content) @@ plainto_tsquery('english', %s)"]
    where_params: List[Any] = [query]

    if filters:
        for k, v in filters.items():
            if k in _COLUMN_FILTERS:
                where_parts.append(f"{k} = %s")
                where_params.append(int(v))
            else:
                where_parts.append("metadata->>%s = %s")
                where_params += [str(k), str(v)]
    elif filter_key is not None and filter_value is not None:
        if filter_key in _COLUMN_FILTERS:
            where_parts.append(f"{filter_key} = %s")
            where_params.append(int(filter_value))
        else:
            where_parts.append("metadata->>%s = %s")
            where_params += [filter_key, str(filter_value)]

    where_sql = "WHERE " + " AND ".join(where_parts)

    # ts_rank_cd in SELECT also needs the query — pass it as the first parameter.
    all_params = [query] + where_params

    sql = f"""
        SELECT chunk_id, content, metadata, division_id, category_id, subcategory_id,
               ts_rank_cd(
                   to_tsvector('english', content),
                   plainto_tsquery('english', %s)
               ) AS fts_score
        FROM {table}
        {where_sql}
        ORDER BY fts_score DESC
        LIMIT {n_results}
    """

    try:
        with _db() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, all_params)
                rows = cur.fetchall()
    except Exception:
        # plainto_tsquery can fail on purely numeric or empty queries — return empty list
        return []

    results = []
    for row in rows:
        meta = row["metadata"]
        if not isinstance(meta, dict):
            meta = json.loads(meta)
        results.append({
            "chunk_id":       row["chunk_id"],
            "content":        row["content"],
            "metadata":       meta,
            "division_id":    row["division_id"],
            "category_id":    row["category_id"],
            "subcategory_id": row["subcategory_id"],
            "score":          float(row["fts_score"]),
        })
    return results


def count_chunks(
    table: str,
    filter_key: Optional[str] = None,
    filter_value: Optional[Any] = None,
) -> int:
    _COLUMN_FILTERS = {"division_id", "category_id", "subcategory_id"}
    where_sql = ""
    params: List[Any] = []
    if filter_key and filter_value is not None:
        if filter_key in _COLUMN_FILTERS:
            where_sql = f"WHERE {filter_key} = %s"
            params = [int(filter_value)]
        else:
            where_sql = "WHERE metadata->>%s = %s"
            params = [filter_key, str(filter_value)]
    with _db() as conn:
        with conn.cursor() as cur:
            cur.execute(f"SELECT COUNT(*) FROM {table} {where_sql}", params)
            return cur.fetchone()[0]