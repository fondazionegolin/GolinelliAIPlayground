from app.services.solid_modeler_agent import (
    SceneExecutor, completion_review, describe_scene, object_bbox, sanitize_scene, scene_warnings,
)


def test_pattern_replaces_seed_with_one_editable_group_and_places_on_support():
    executor = SceneExecutor([])
    assert not executor.run([
        dict(op="add", id="base", kind="box", size=[140, 90, 6], position=[10, 5, 3]),
        dict(op="add", id="key", kind="box", size=[6, 6, 2], material="rubber"),
        dict(op="pattern_grid", id="key", columns=12, rows=4, pitch=[7, 7], new_id="keyboard"),
        dict(op="place", id="keyboard", target="base", side="+z", offset=[0, 6, 0]),
    ])
    base, keyboard = executor.scene
    assert keyboard["id"] == "keyboard"
    assert keyboard["material"] == "rubber"
    assert len({c["id"] for c in keyboard["children"]}) == 48
    assert len({c["name"] for c in keyboard["children"]}) == 48
    assert object_bbox(keyboard) == ([-31.5, -2.5, 6], [51.5, 24.5, 8])
    assert not scene_warnings(executor.scene, final=True)
    assert completion_review([], executor.scene, 1, [])
    assert not completion_review([], executor.scene, 2, [])
    assert describe_scene(executor.scene)[1]["child_count"] == 48
    assert sanitize_scene(executor.scene) == [base, keyboard]


def test_place_uses_world_extents_of_rotated_parts_and_checks_inputs():
    executor = SceneExecutor([])
    assert not executor.run([
        dict(op="add", id="base", kind="box", size=[80, 20, 10], rotation=[0, 0, 90]),
        dict(op="add", id="cap", kind="box", size=[6, 2, 8], rotation=[0, 0, 90]),
        dict(op="place", id="cap", target="base", side="-x"),
    ])
    assert executor.scene[1]["position"] == [-11, 0, 0]
    assert len(executor.run([
        dict(op="place", id="cap", target="cap"),
        dict(op="pattern_grid", id="cap", columns=12, rows=12, pitch=[1, 1]),
        dict(op="pattern_grid", id="cap", columns=2, rows=2, pitch=[0, 1]),
    ])) == 3
    assert len(executor.scene) == 2


def test_review_only_retries_new_unsupported_assemblies_and_unapplied_cuts():
    initial = sanitize_scene([dict(id="old", kind="box", position=[60, 0, 20])])
    executor = SceneExecutor(initial)
    assert not executor.run([
        dict(op="add", id="a", kind="box", position=[0, 0, 30]),
        dict(op="add", id="b", kind="box", position=[0, 0, 50]),
        dict(op="add", id="cut", kind="cylinder", position=[0, 0, 30], hole=True),
    ])
    warnings = scene_warnings(executor.scene, final=True)
    review = completion_review(initial, executor.scene, 2, warnings)
    assert len(review) == 2
    assert any("a, b" in msg for msg in review)
    assert any("cut" in msg for msg in review)
    assert not any("old" in msg for msg in review)


def test_save_and_agent_edit_preserve_sketch_constraints_and_tube_paths():
    path = dict(diameter=3, paths=[dict(points=[[0, 0], [8, 0]], closed=False)])
    line = dict(id="ref", type="line", a=[0, 0], b=[8, 0], construction=True,
                relations=dict(direction=dict(kind="horizontal"), formulas=dict(size="4*2")))
    scene = sanitize_scene([
        dict(id="s", kind="sketch", params=dict(sketch=dict(entities=[line]))),
        dict(id="t", kind="tube", params=dict(tubePath=path), material="wood", hidden=True),
    ])
    assert scene[0]["params"]["sketch"]["entities"] == [line]
    assert scene[1]["params"]["tubePath"] == path
    assert scene[1]["material"] == "wood" and scene[1]["hidden"]
    executor = SceneExecutor(scene)
    assert executor.run([dict(op="sketch_edit", id="s", remove=["ref"])])
    assert executor.scene == scene
    assert not executor.run([dict(op="update", id="t", material="steel")])
    assert executor.scene[1]["material"] == "steel"
    assert sanitize_scene(executor.scene) == executor.scene
