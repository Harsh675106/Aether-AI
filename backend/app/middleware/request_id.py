import re
import time
from http import HTTPStatus
from uuid import uuid4

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import Response

from app.core.logging import get_logger
from app.monitoring.service import get_monitoring_service

logger = get_logger(__name__)


def _status_phrase(status_code: int) -> str:
    try:
        return HTTPStatus(status_code).phrase
    except ValueError:
        return "Error"


def _short_path(path: str) -> str:
    """Drop the API prefix and shorten long ids so alert titles stay readable."""
    path = re.sub(r"^/api/v\d+", "", path) or "/"
    return re.sub(r"/([0-9a-fA-F-]{24,})(?=/|$)", lambda m: f"/{m.group(1)[:8]}…", path)


class RequestIdMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:  # type: ignore[no-untyped-def]
        request_id = request.headers.get("x-request-id", str(uuid4()))
        started_at = time.perf_counter()
        response = await call_next(request)
        duration_ms = round((time.perf_counter() - started_at) * 1000, 2)
        response.headers["x-request-id"] = request_id
        logger.info(
            "request_completed",
            request_id=request_id,
            method=request.method,
            path=request.url.path,
            status_code=response.status_code,
            duration_ms=duration_ms,
        )

        container = getattr(getattr(request.app, 'state', None), 'container', None)
        monitoring = container.monitoring_service() if container is not None else get_monitoring_service()
        # Routine successful requests are activity, not alerts: only failures
        # are raised as warnings (4xx) or errors (5xx).
        status_code = response.status_code
        if status_code >= 500:
            severity, status = 'error', 'error'
        elif status_code >= 400:
            severity, status = 'warning', 'warning'
        else:
            severity, status = 'info', 'complete'
        if status_code >= 400:
            title = f'Request failed: {request.method} {_short_path(request.url.path)}'
            description = f'HTTP {status_code} {_status_phrase(status_code)} for {request.method} {request.url.path}.'
        else:
            title = f'{request.method} {request.url.path}'
            description = f'API request completed with HTTP {status_code}.'
        await monitoring.publish_event(event_type='api.request_completed', subsystem='api', severity=severity, category='terminal', title=title, description=description, status=status, details={'request_id': request_id, 'method': request.method, 'path': request.url.path, 'status_code': status_code, 'duration_ms': duration_ms})
        return response

