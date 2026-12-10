from app.services import viseme_timeline


def test_visemes_follow_the_letters():
    alignment = {"characters": list("Ciao, ma"), "character_start_times_seconds": [i * .1 for i in range(8)],
                 "character_end_times_seconds": [(i + 1) * .1 for i in range(8)]}
    assert [s[2] for s in viseme_timeline.timeline(alignment)] == ["C", "I", "A", "O", "X", "M", "A"]


def test_visemes_merge_repeats_and_ignore_bad_input():
    alignment = {"characters": ["a", "a", None], "character_start_times_seconds": [0, .1, .2], "character_end_times_seconds": [.1, .2, .3]}
    assert viseme_timeline.timeline(alignment) == [[0.0, 0.2, "A"]]
    assert viseme_timeline.timeline(None) == []
