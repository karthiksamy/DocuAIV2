import json


def err_event(msg: str) -> str:
    return f"data: {json.dumps({'type': 'error', 'content': msg}, ensure_ascii=True)}\n\n"
