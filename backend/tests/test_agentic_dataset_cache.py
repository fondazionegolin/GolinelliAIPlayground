import pytest

from app.models.agentic import AgenticDatasetCache
from app.services import agentic_runtime as runtime


class Result:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


class CacheSession:
    def __init__(self):
        self.cache = None

    async def execute(self, query, *args):
        return Result(self.cache)

    def add(self, item):
        assert isinstance(item, AgenticDatasetCache)
        self.cache = item

    async def commit(self):
        pass


@pytest.mark.asyncio
async def test_dataset_reused_and_definition_changes_invalidate(monkeypatch):
    db = CacheSession()
    calls = []

    async def generate(node_type, inputs, config, state, **kwargs):
        calls.append(config.copy())
        return {"table": {"rows": [{"value": len(calls)}]}, "metadata": {}}, "provider", "model", 10, 5

    monkeypatch.setattr(runtime, "_execute_node", generate)
    state = {"workflow_id": "workflow"}
    config = {"prompt": "First", "rows": 10, "columns": "value"}

    async def run(config):
        return await runtime._execute("ai.generate_dataset", {}, config, state, db=db, instance_id="node")

    first = await run(config)
    cached = await run({**config, "model": "another"})
    assert cached[0] == first[0]
    assert cached[3:] == (0, 0)
    assert len(calls) == 1
    assert (await run({**config, "prompt": "Second"}))[0] != first[0]
    await run({**config, "prompt": "Second", "rows": 20})
    await run({**config, "prompt": "Second", "rows": 20, "columns": "other"})
    assert len(calls) == 4
