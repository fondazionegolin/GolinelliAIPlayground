from app.services import meshy_archive

TASK = "01a25f6d-8492-7006-a6d6-05196d6b779d"


def test_key_for_meshy_output_urls():
    url = f"https://assets.meshy.ai/abc/tasks/{TASK}/output/model.glb?Expires=1&Signature=x"
    assert meshy_archive.key_for(url) == f"meshy-archive/{TASK}/model.glb"
    assert meshy_archive.key_for(f"https://cdn.meshy.ai/x/tasks/{TASK.upper()}/output/preview.png") == f"meshy-archive/{TASK}/preview.png"


def test_key_for_rejects_other_hosts_and_paths():
    assert meshy_archive.key_for(f"https://evil.example/tasks/{TASK}/output/model.glb") is None
    assert meshy_archive.key_for(f"http://assets.meshy.ai/tasks/{TASK}/output/model.glb") is None
    assert meshy_archive.key_for("https://assets.meshy.ai/tasks/../output/model.glb") is None
    assert meshy_archive.key_for(None) is None
