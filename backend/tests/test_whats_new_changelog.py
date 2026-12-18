from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

from app.api.v1.endpoints.admin_backend import ChangelogItemPayload, _release_for


def _release(items):
    now = datetime.now(timezone.utc)
    return SimpleNamespace(
        id=uuid4(), version_label="v", title="t", summary=None, items_json=items, git_ref=None,
        is_published=True, published_at=now, created_at=now, updated_at=now,
    )


def test_items_are_filtered_by_audience():
    release = _release([
        {"category": "new", "title": "a", "description": "a", "audience": "teacher", "tour_step": "support-call"},
        {"category": "new", "title": "b", "description": "b", "audience": "student"},
        {"category": "fixed", "title": "c", "description": "c"},
    ])
    assert [item["title"] for item in _release_for(release, "teacher")["items"]] == ["a", "c"]
    assert [item["title"] for item in _release_for(release, "student")["items"]] == ["b", "c"]


def test_release_without_items_for_the_role_is_hidden():
    release = _release([{"category": "new", "title": "a", "description": "a", "audience": "teacher"}])
    assert _release_for(release, "student") is None


def test_item_payload_keeps_tour_step_and_defaults_audience():
    item = ChangelogItemPayload(category="new", title="x", description="y", tour_step="tasks")
    assert item.model_dump() == {"category": "new", "title": "x", "description": "y", "audience": "all", "tour_step": "tasks"}
