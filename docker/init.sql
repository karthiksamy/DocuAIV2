-- DocuAI initial database setup
-- Extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Create indexes for full-text search (applied after tables created by SQLAlchemy)
-- These will be created after app startup via alembic or auto-create
