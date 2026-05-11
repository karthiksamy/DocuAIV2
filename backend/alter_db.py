import sqlite3
import psycopg2

def alter():
    conn = psycopg2.connect(
        host="localhost",
        port=5432,
        dbname="docuai",
        user="docuai_user",
        password="docuai_password"
    )
    cur = conn.cursor()
    # add columns if they don't exist
    columns_to_add = [
        "anythingllm_host VARCHAR(500)",
        "anythingllm_api_key VARCHAR(500)",
        "anythingllm_chat_model VARCHAR(200)",
        "anythingllm_embedding_model VARCHAR(200)",
        "anythingllm_workspace VARCHAR(200)",
        "localai_host VARCHAR(500)",
        "localai_api_key VARCHAR(500)",
        "localai_chat_model VARCHAR(200)",
        "localai_embedding_model VARCHAR(200)",
        "lmstudio_host VARCHAR(500)",
        "lmstudio_api_key VARCHAR(500)",
        "lmstudio_chat_model VARCHAR(200)",
        "lmstudio_embedding_model VARCHAR(200)",
        "llamacpp_host VARCHAR(500)",
        "llamacpp_chat_model VARCHAR(200)",
        "llamacpp_embedding_model VARCHAR(200)"
    ]
    for col in columns_to_add:
        col_name = col.split()[0]
        try:
            cur.execute(f"ALTER TABLE app_settings ADD COLUMN {col};")
            print(f"Added {col_name}")
        except psycopg2.errors.DuplicateColumn:
            conn.rollback()
            print(f"Column {col_name} already exists")
        else:
            conn.commit()

alter()
