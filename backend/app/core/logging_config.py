"""
Shared structlog + stdlib logging setup.

Call configure_logging() once at process startup — both from main.py (FastAPI)
and worker.py (Celery).  Routing structlog through stdlib logging means Celery
sees log records at their real level instead of wrapping every stdout line as
WARNING/MainProcess.
"""

import logging
import structlog


def configure_logging(log_level: str = "INFO") -> None:
    level = getattr(logging, log_level.upper(), logging.INFO)

    # stdlib root logger — Celery (and uvicorn) attach their handlers here
    logging.basicConfig(
        format="%(message)s",
        level=level,
    )
    # Silence noisy third-party loggers
    for noisy in ("httpx", "httpcore", "multipart", "passlib"):
        logging.getLogger(noisy).setLevel(logging.WARNING)

    shared_processors = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.processors.TimeStamper(fmt="%Y-%m-%d %H:%M:%S"),
        structlog.processors.StackInfoRenderer(),
        structlog.processors.format_exc_info,
    ]

    structlog.configure(
        processors=shared_processors + [
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=True,
    )

    formatter = structlog.stdlib.ProcessorFormatter(
        processor=structlog.dev.ConsoleRenderer(),
        foreign_pre_chain=shared_processors,
    )

    handler = logging.StreamHandler()
    handler.setFormatter(formatter)

    root = logging.getLogger()
    # Replace any basicConfig handler with our structured one
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level)
