import pytest

from app.services import vibe_source as vs


def bundle(files, **extra):
    return {"format": vs.FORMAT, "format_version": 1, "title": "App", "files": files, **extra}


def test_build_bundle_skips_platform_owned_files_and_flags_platforms():
    b = vs.build_bundle(title="T", template_key="vite-react", project_id="p", version_number=3,
                        files=[{"path": "App.tsx", "content": "x"}, {"path": "index.tsx", "content": "boot"}, {"path": "platform.json", "content": "{}"},
                               {"path": "spec.md", "content": "# spec"}])
    assert [f["path"] for f in b["files"]] == ["App.tsx", "platform.json", "spec.md"]
    assert b["is_platform"] and b["source"]["version_number"] == 3


def test_validate_rejects_traversal_and_foreign_formats():
    with pytest.raises(ValueError):
        vs.validate_bundle(bundle([{"path": "../etc/passwd", "content": "x"}]))
    with pytest.raises(ValueError):
        vs.validate_bundle(bundle([{"path": "/abs.ts", "content": "x"}]))
    with pytest.raises(ValueError):
        vs.validate_bundle({"format": "other", "files": []})
    with pytest.raises(ValueError):
        vs.validate_bundle(bundle([{"path": "a.ts", "content": "x" * (vs.MAX_FILE_BYTES + 1)}]))
    ok = vs.validate_bundle(bundle([{"path": "./components//A.tsx", "content": "a"}, {"path": "golinelli-bridge.ts", "content": "evil"}]))
    assert [f["path"] for f in ok["files"]] == ["components/A.tsx"]


def test_links_are_parsed_and_hosts_allowlisted(monkeypatch):
    host, token = vs.parse_link("https://dev.golinelli.ai/api/v1/coding/source/AbC_12-x")
    assert (host, token) == ("dev.golinelli.ai", "AbC_12-x")
    for bad in ("ftp://dev.golinelli.ai/api/v1/coding/source/x", "https://dev.golinelli.ai/other/x", "https://dev.golinelli.ai/api/v1/coding/source/a b"):
        with pytest.raises(ValueError):
            vs.parse_link(bad)
    monkeypatch.setattr(vs.settings, "VIBE_SOURCE_ALLOWED_HOSTS", "dev.golinelli.ai")
    monkeypatch.setattr(vs.settings, "FRONTEND_URL", "https://playground.golinelli.ai")
    assert vs.allowed_hosts() == {"dev.golinelli.ai", "playground.golinelli.ai"}


@pytest.mark.asyncio
async def test_fetch_refuses_hosts_outside_the_allowlist(monkeypatch):
    monkeypatch.setattr(vs.settings, "VIBE_SOURCE_ALLOWED_HOSTS", "dev.golinelli.ai")
    with pytest.raises(ValueError, match="non accetta"):
        await vs.fetch_remote("https://evil.example.com/api/v1/coding/source/abc")
