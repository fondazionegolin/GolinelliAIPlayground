"""Shared body-animation library for Meshy avatars (Mixamo skeleton).

Built once on a reference mannequin (Meshy text-to-3D + rigging + animation library), stored in object storage and
retargeted in the browser onto every Meshy biped avatar (same bone names, rest-relative rotations). Avatars therefore
get dozens of gestures without paying animations per avatar.

Build: `python -m app.services.avatar_clip_library` (spends Meshy credits, ~75).
Upgrade a built v1 library in place (free): `python -m app.services.avatar_clip_library --migrate`.
"""
from __future__ import annotations

import asyncio
import json
import logging
import sys
from dataclasses import dataclass

from app.services import bot_avatar_assets
from app.services.glb_optimize import strip_to_animations
from app.services.storage_service import storage_service

logger = logging.getLogger(__name__)

PREFIX = "bot-avatars/library/biped/"
MANIFEST_KEY = PREFIX + "manifest.json"
VERSION = 2  # v2: parts hold only skeleton + clips (v1 also carried the 25k-vertex mannequin)

# Clip name → Meshy animation library action_id (biped). Names are the vocabulary used by the avatar director.
CLIPS: dict[str, int] = {
    "dance": 405,        # Joyful Dance with Hand Sway
    "sway": 415,         # Happy Sway Standing
    "hello": 290,        # Wave One Hand
    "cheer": 298,        # Cheer with Both Hands Up
    "victory": 403,      # Victory Fist Pump
    "agree": 25,         # Agree Gesture
    "think": 36,         # Confused Scratch
    "shrug": 317,        # Shrug
    "bow": 41,           # Formal Bow
    "phone": 312,        # Phone Conversation
    "explain": 313,      # Talk with Hands Open
    "present": 310,      # Talk with Left Hand Raised
    "passion": 308,      # Talk Passionately
    "tada": 639,         # Jazz Hands
    "thumbs": 387,       # Half Squat with Thumb Up
    "jump": 61,          # Happy Jump Male
    "search": 336,       # Long Breathe and Look Around
    "angry": 311,        # Stand Talking Angry
}
BATCH = 10  # Meshy accepts at most 10 actions per request.


@dataclass
class _Quiet:
    async def progress(self, value: float, phase: str, force: bool = False) -> None:
        logger.info("%s %.0f%%", phase, value * 100)


def manifest() -> dict | None:
    try:
        return json.loads(storage_service.download_file(MANIFEST_KEY))
    except Exception:  # noqa: BLE001 - not built yet
        return None


def part_key(index: int, version: int = VERSION) -> str:
    return f"{PREFIX}v{version}-{index}.glb"


def migrate_to_animation_only() -> dict | None:
    """Rewrite a built v1 library as v2 (mannequin mesh removed). Old parts are kept: browsers may still cache them."""
    built = manifest()
    if not built or built.get("version", 1) >= VERSION:
        return built
    parts = []
    for part in built["parts"]:
        data = strip_to_animations(storage_service.download_file(part_key(part["index"], built.get("version", 1))))
        storage_service.upload_file(part_key(part["index"]), data, bot_avatar_assets.GLB_TYPE)
        parts.append({**part, "size": len(data)})
    migrated = {**built, "version": VERSION, "parts": parts}
    storage_service.upload_file(MANIFEST_KEY, json.dumps(migrated).encode(), "application/json")
    return migrated


async def build() -> dict:
    ctx = _Quiet()
    names = list(CLIPS)
    async with bot_avatar_assets.meshy_client() as client:
        created = await client.post("text-to-3d", json={
            "prompt": "Plain neutral humanoid mannequin, average adult human proportions, smooth grey body, facing +Z, "
                      "T-pose, arms clearly separated from the body, legs apart, no clothes, no props, no floor.",
            "ai_model": bot_avatar_assets.MODEL, "should_texture": False, "target_polycount": 8000,
            "pose_mode": "t-pose", "target_formats": ["glb"],
        })
        created.raise_for_status()
        model_id = created.json()["id"]
        await bot_avatar_assets.wait_for_task(client, ctx, model_id, "Manichino", 0, .3)
        rigged = await client.post("rigging", json={"input_task_id": model_id, "animation_type": "biped", "skeleton_template": "mixamo"})
        rigged.raise_for_status()
        rig_id = rigged.json()["id"]
        await bot_avatar_assets.wait_for_task(client, ctx, rig_id, "Scheletro", .3, .2)
        parts = []
        for index, start in enumerate(range(0, len(names), BATCH)):
            batch = names[start:start + BATCH]
            animated = await client.post("animations", json={"rig_task_id": rig_id, "action_ids": [CLIPS[name] for name in batch]})
            animated.raise_for_status()
            result = await bot_avatar_assets.wait_for_task(client, ctx, animated.json()["id"], "Animazioni", .5, .4)
            data = strip_to_animations(bot_avatar_assets.name_animation_clips(
                await bot_avatar_assets.download_glb(result.get("animation_glb_url")), batch))
            await asyncio.to_thread(storage_service.upload_file, part_key(index), data, bot_avatar_assets.GLB_TYPE)
            parts.append({"index": index, "clips": batch, "size": len(data)})
    built = {"version": VERSION, "rig": "mixamo", "parts": parts}
    await asyncio.to_thread(storage_service.upload_file, MANIFEST_KEY, json.dumps(built).encode(), "application/json")
    return built


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, stream=sys.stdout)
    if sys.argv[1:] == ["--migrate"]:
        print(json.dumps(migrate_to_animation_only(), indent=2))
    else:
        print(json.dumps(asyncio.run(build()), indent=2))
