"""Realtime microphone transcription for Smart Canvas."""

import asyncio
import base64
import hashlib
import json
import logging
import time
from array import array
from collections import deque
from collections.abc import Awaitable, Callable

from fastapi import WebSocket, WebSocketDisconnect
from websockets.asyncio.client import connect
from websockets.exceptions import WebSocketException

from app.core.config import settings
from app.core.pricing import USD_TO_EUR

logger = logging.getLogger(__name__)

MODEL = "gpt-live-transcribe"
PRICE_PER_MINUTE = 0.017 * USD_TO_EUR
PCM_BYTES_PER_SECOND = 48_000
FRAME_BYTES = 4_800
SESSION_SECONDS = 55 * 60


class SpeechTurn:
    """Keep 300 ms of lead-in and commit after a pause or a long utterance."""

    def __init__(self):
        self.lead = deque(maxlen=3)
        self.frames = 0
        self.quiet = 0

    def feed(self, frame: bytes) -> tuple[list[bytes], bool]:
        samples = array("h", frame)
        voiced = sum(sample * sample for sample in samples) >= 300 ** 2 * len(samples)
        if not self.frames and not voiced:
            self.lead.append(frame)
            return [], False
        frames = [*self.lead, frame]
        self.lead.clear()
        self.frames += len(frames)
        self.quiet = 0 if voiced else self.quiet + 1
        commit = self.quiet >= 7 or self.frames >= 120
        if commit:
            self.frames = self.quiet = 0
        return frames, commit


async def relay(websocket: WebSocket, actor_id: str, language: str, charge: Callable[[float], Awaitable[bool]]) -> None:
    """Stream PCM to the provider, relay recognized text, and account for forwarded audio."""
    usage = 0
    openai_id = hashlib.sha256(actor_id.encode()).hexdigest()
    try:
        async with connect(
            "wss://api.openai.com/v1/realtime?intent=transcription",
            additional_headers={"Authorization": f"Bearer {settings.OPENAI_API_KEY}", "OpenAI-Safety-Identifier": openai_id},
            open_timeout=12,
            close_timeout=2,
        ) as upstream:
            async def send(kind: str, **payload):
                await upstream.send(json.dumps({"type": kind, **payload}))

            keywords = (["sticky note", "mind map", "canvas", "image", "animation", "template", "flowchart", "rearrange"]
                        if language == "en" else
                        ["post-it", "mappa mentale", "lavagna", "immagine", "animazione", "template", "diagramma di flusso", "riordina"])
            await send("session.update", session={"type": "transcription", "audio": {"input": {
                "format": {"type": "audio/pcm", "rate": 24000},
                "transcription": {"model": MODEL, "languages": [language], "keywords": keywords, "delay": "low"},
                "turn_detection": None,
                "noise_reduction": {"type": "near_field"},
            }}})
            async with asyncio.timeout(12):
                async for raw in upstream:
                    event = json.loads(raw)
                    if event["type"] in ("session.updated", "transcription_session.updated"):
                        break
                    if event["type"] == "error":
                        raise RuntimeError(event.get("error", {}).get("code") or "session update rejected")
                else:
                    raise RuntimeError("session closed during startup")
            await websocket.send_json({"type": "ready"})

            turn = SpeechTurn()
            pending = 0
            drained = asyncio.Event()
            drained.set()
            started = time.monotonic()
            received = 0

            async def commit():
                nonlocal pending
                pending += 1
                drained.clear()
                await send("input_audio_buffer.commit")

            async def capture():
                nonlocal usage, received
                async with asyncio.timeout(SESSION_SECONDS):
                    while True:
                        packet = await websocket.receive()
                        if packet["type"] == "websocket.disconnect":
                            raise WebSocketDisconnect()
                        if packet.get("text") == "stop":
                            if turn.frames:
                                await commit()
                            try:
                                await asyncio.wait_for(drained.wait(), 6)
                            except TimeoutError:
                                await websocket.send_json({"type": "warning", "message": "L’ultima frase non è arrivata per intero."})
                            return
                        frame = packet.get("bytes")
                        if not frame or len(frame) != FRAME_BYTES:
                            raise ValueError("Invalid PCM frame")
                        received += len(frame)
                        if received > (time.monotonic() - started + 3) * PCM_BYTES_PER_SECOND:
                            raise ValueError("Audio received faster than realtime")
                        frames, end = turn.feed(frame)
                        if frames:
                            audio = b"".join(frames)
                            await send("input_audio_buffer.append", audio=base64.b64encode(audio).decode("ascii"))
                            usage += len(audio)
                        if end:
                            await commit()
                        if usage >= PCM_BYTES_PER_SECOND * 60:
                            seconds = usage / PCM_BYTES_PER_SECOND
                            usage = 0
                            if not await charge(seconds):
                                await websocket.send_json({"type": "warning", "message": "Crediti AI esauriti."})
                                return

            async def listen():
                async for raw in upstream:
                    event = json.loads(raw)
                    kind = event["type"]
                    if kind == "input_audio_buffer.committed":
                        await websocket.send_json({"type": "committed", "id": event["item_id"], "previousId": event.get("previous_item_id")})
                    elif kind == "conversation.item.input_audio_transcription.delta":
                        await websocket.send_json({"type": "delta", "id": event["item_id"], "text": event["delta"]})
                    elif kind in ("conversation.item.input_audio_transcription.completed", "conversation.item.input_audio_transcription.failed"):
                        failed = kind.endswith(".failed")
                        await websocket.send_json({"type": "failed" if failed else "final", "id": event["item_id"], "text": event.get("transcript", "")})
                        pending_decrement()
                    elif kind == "error":
                        raise RuntimeError(event.get("error", {}).get("code") or "transcription rejected")
                raise RuntimeError("transcription connection closed")

            def pending_decrement():
                nonlocal pending
                pending = max(0, pending - 1)
                if pending == 0:
                    drained.set()

            tasks = [asyncio.create_task(capture()), asyncio.create_task(listen())]
            try:
                done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    task.result()
                await websocket.send_json({"type": "stopped"})
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
    except WebSocketDisconnect:
        pass
    except TimeoutError:
        await websocket.send_json({"type": "warning", "message": "La sessione di trascrizione è terminata."})
        await websocket.send_json({"type": "stopped"})
    except (WebSocketException, OSError, RuntimeError, ValueError) as exc:
        logger.warning("Smart canvas transcription interrupted: %s", exc)
        try:
            await websocket.send_json({"type": "error", "message": "La trascrizione in diretta si è interrotta. Riprova."})
        except (RuntimeError, WebSocketDisconnect):
            pass
    finally:
        if usage:
            await charge(usage / PCM_BYTES_PER_SECOND)
