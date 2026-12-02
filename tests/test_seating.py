from collections import defaultdict
import pytest
from cinema.seating import auditorium_layout
from cinema.catalog import choose_seats, layout_center, next_adjacent_seat_ids


@pytest.mark.parametrize("kind,nrows,total,counts", [
    ("STANDARD", 10, 168, {14, 16, 18}), ("IMAX", 12, 300, {22, 24, 26}),
    ("DOLBY_CINEMA", 8, 92, {10, 12}),
])
def test_realistic_profiles_have_tapered_rows_and_separate_aisles(kind, nrows, total, counts):
    plan = auditorium_layout(kind)
    seats = plan["seats"]
    assert plan["row_count"] == nrows and len(seats) == total
    assert len({(s["map_x"], s["map_y"]) for s in seats}) == total
    by_row = defaultdict(list)
    for s in seats:
        by_row[s["row_no"]].append(s)
    assert set(by_row) == set(range(1, nrows + 1))
    assert {len(group) for group in by_row.values()} == counts
    for group in by_row.values():
        assert [s["seat_no"] for s in group] == list(range(1, len(group) + 1))
        for a, b in zip(group, group[1:]):
            assert (b["map_x"] - a["map_x"] == 1) == (a["aisle_segment"] == b["aisle_segment"])
    if kind != "DOLBY_CINEMA":
        assert by_row[5][0]["map_y"] - by_row[4][0]["map_y"] == 2


@pytest.mark.parametrize("kind", ["STANDARD", "IMAX", "DOLBY_CINEMA"])
def test_adjacent_seat_suggestions_cannot_jump_across_an_aisle(kind):
    plan = auditorium_layout(kind)
    # Only the two seats on opposite edges of an aisle are available.
    row = [dict(s, id=i) for i, s in enumerate(plan["seats"], 1) if s["row_no"] == 5]
    edge = next(i for i in range(1, len(row)) if row[i]["aisle_segment"] != row[i-1]["aisle_segment"])
    result = choose_seats(row[edge-1:edge+1], 2, plan["row_count"])
    assert result["adjacent"] is False


def test_recommend_again_keeps_neighbors_and_cycles_through_available_blocks():
    seats = [
        dict(seat, id=i, state="AVAILABLE", held_by_me=False)
        for i, seat in enumerate(auditorium_layout("STANDARD")["seats"], 1)
        if seat["row_no"] == 1 and seat["seat_no"] <= 7
    ]
    seats[0]["state"] = "HELD"  # 2 and 3 are on opposite sides of an aisle.
    seats[3].update(state="HELD", held_by_me=True)
    seats[5]["state"] = "SOLD"
    assert next_adjacent_seat_ids(seats, 2, {5}) == [4, 5]
    assert next_adjacent_seat_ids(seats, 2, {4, 5}) == [3, 4]
    assert next_adjacent_seat_ids(seats, 3, {3, 4, 5}) == [3, 4, 5]
    assert next_adjacent_seat_ids(seats, 4, {3, 4, 5}) == []


def test_recommend_again_cycles_in_preferred_zone_and_preserves_surviving_choices():
    seats = [
        dict(id=row * 10 + n, row_no=row, seat_no=n, aisle_segment=1, segment_position=n,
             zone=zone, state="AVAILABLE", held_by_me=False)
        for row, zone in [(1, "FRONT"), (2, "MIDDLE"), (3, "REAR")] for n in (1, 2, 3)
    ]
    def recommend(*selected):
        return next_adjacent_seat_ids(seats, 2, set(selected), "REAR")

    assert recommend() == recommend(11, 12) == [31, 32]
    assert recommend(31, 32) == [32, 33]
    assert recommend(32, 33) == [31, 32]
    assert recommend(22) == [21, 22]
    seats[-1]["state"] = "HELD"
    assert recommend(31, 32) == [31, 32]
    seats[-2]["state"] = "SOLD"
    assert recommend(31, 32) == [21, 22]


def test_first_recommendation_centres_the_group_on_the_full_seat_map():
    layout = auditorium_layout("STANDARD")
    seats = [dict(seat, id=i, state="AVAILABLE", held_by_me=False)
             for i, seat in enumerate(layout["seats"], 1)]
    by_id = {seat["id"]: seat for seat in seats}
    pair = next_adjacent_seat_ids(seats, 2, set())
    assert [(by_id[i]["map_x"], by_id[i]["map_y"]) for i in pair] == [(10, 5), (11, 5)]

    edge = {s["id"] for s in seats if s["row_no"] == 1 and s["seat_no"] <= 2}
    assert next_adjacent_seat_ids(seats, 2, edge, restart=True) == pair

    # Selling an entire half of the hall must not move the centre of the screen.
    for seat in seats:
        if seat["map_x"] < 10:
            seat["state"] = "SOLD"
    assert next_adjacent_seat_ids(seats[::-1], 2, set()) == pair
    available = [s for s in reversed(seats) if s["state"] == "AVAILABLE"]
    search = choose_seats(available, 2, layout["row_count"], center=layout_center(seats))
    assert search["seat_ids"] == pair
    other = next_adjacent_seat_ids(seats, 2, set(pair))
    assert other != pair and len(other) == 2
