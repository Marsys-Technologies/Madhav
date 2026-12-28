
"""Authenticated BTR comparisons. Swiss settings are isolated per request."""
import asyncio
import hmac
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore

from fastapi import APIRouter, Request
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from services.ph_rectification.sensitivity import FILES

router = APIRouter()
slots = BoundedSemaphore(2)
sidecar = Path(__file__).resolve().parents[1]
LIMIT = 2048
NO_STORE = {"Cache-Control": "no-store"}


def error(status, reason):
    return Response('{"status":"unavailable","reason":"' + reason + '"}',
                    status_code=status, media_type="application/json", headers=NO_STORE)


def run_comparison(body):
    ephemeris = os.environ.get("SE_EPHE_PATH") or os.environ.get("SWE_EPHE_PATH")
    if not ephemeris:
        return error(503, "calculation_unavailable")
    try:
        with TemporaryDirectory(prefix="madhav-btr-") as workspace:
            # Production supplies other Swiss files as well. Only the checked
            # calculation inputs may influence this particular comparison.
            for name in FILES:
                (Path(workspace) / name).symlink_to(Path(ephemeris).resolve() / name)
            proc = subprocess.run(
                [sys.executable, "-B", "-m", "services.ph_rectification.web"], cwd=sidecar,
                env={"SE_EPHE_PATH": workspace, "LC_ALL": "C.UTF-8"},
                input=body, capture_output=True, timeout=12, check=False,
            )
    except (OSError, subprocess.TimeoutExpired):
        return error(503, "calculation_unavailable")
    if proc.returncode or not proc.stdout or len(proc.stdout) > 400_000:
        return error(503, "calculation_unavailable")
    return Response(proc.stdout, media_type="application/json", headers=NO_STORE)


@router.post("/btr/v1/compare")
async def compare(request: Request):
    key = os.environ.get("PYTHON_SIDECAR_API_KEY")
    if not key or not hmac.compare_digest(key.encode(), request.headers.get("x-api-key", "").encode()):
        return error(401, "unauthorized")
    if request.headers.get("content-type", "").split(";")[0] != "application/json":
        return error(415, "invalid_input")
    if not slots.acquire(blocking=False):
        return error(429, "busy")
    try:
        body = bytearray()
        async with asyncio.timeout(5):
            async for chunk in request.stream():
                if len(body) + len(chunk) > LIMIT:
                    return error(413, "invalid_input")
                body.extend(chunk)
        return await run_in_threadpool(run_comparison, bytes(body))
    except TimeoutError:
        return error(408, "invalid_input")
    finally:
        slots.release()
