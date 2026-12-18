"""Representative demo auditoriums, not surveyed plans of the named venues.

Coordinates are seat-sized grid cells. Empty columns are real aisle breaks;
empty rows are cross aisles. Logical row numbers always count from the screen.
"""
from .core import ins, one, require

SEAT_FIELDS = ("row_no", "seat_no", "aisle_segment", "segment_position", "map_x", "map_y")


# Set row sizes and aisle widths by auditorium type so each layout can have its own shape.
def auditorium_layout(screen_type):
    # Each entry in blocks sets a section width. Each list in rows gives the actual seat counts for one row.
    profiles = {
        "STANDARD": dict(blocks=[4, 10, 4], rows=[[2, 10, 2]] * 2 + [[3, 10, 3]] * 2 + [[4, 10, 4]] * 6,
                         aisle=2, cross_after=4),
        "IMAX": dict(blocks=[6, 14, 6], rows=[[4, 14, 4]] * 2 + [[5, 14, 5]] * 2 + [[6, 14, 6]] * 8,
                     aisle=2, cross_after=4),
        "DOLBY_CINEMA": dict(blocks=[6, 6], rows=[[5, 5]] * 2 + [[6, 6]] * 6,
                             aisle=3, cross_after=None),
    }
    require(screen_type in profiles, "SCREEN_TYPE", "Unsupported auditorium format")
    profile = profiles[screen_type]
    seats = []
    # Build each section from the front row back. Seat numbers run consecutively while map coordinates leave gaps for aisles.
    # The second argument to enumerate starts row numbers at 1. Subtract 1 for the zero-based map_y coordinate.
    for row_no, counts in enumerate(profile["rows"], 1):
        x = 0
        seat_no = 0
        # zip pairs each section's capacity with its seat count in this row. Different section IDs indicate an aisle between seats.
        for segment, (capacity, count) in enumerate(zip(profile["blocks"], counts), 1):
            # Trim outer front corners while keeping longitudinal aisles aligned.
            # Leave gaps on the left of the first section to align the seats along the aisle with those in the rows behind.
            inset = capacity - count if segment == 1 else 0
            for position in range(1, count + 1):
                # seat_no runs across the row, but position restarts in each section. Consecutive seat numbers can span an aisle.
                seat_no += 1
                # Add a blank row to map_y for the cross aisle without changing the row numbers shown to customers.
                seats.append(dict(row_no=row_no, seat_no=seat_no, aisle_segment=segment,
                                  segment_position=position, map_x=x + inset + position - 1,
                                  map_y=row_no - 1 + int(bool(profile["cross_after"] and row_no > profile["cross_after"]))))
            # Advance by the full section width plus the aisle width to keep aisles aligned even in shorter front rows.
            x += capacity + profile["aisle"]
    return dict(row_count=len(profile["rows"]), screen_direction="TOP", seats=seats)


# Save a layout version and its seats. Each screening references a specific version to determine its seating plan.
def insert_auditorium(c, screen_id, screen_type, at):
    """Caller holds the physical screen lock (or just inserted that screen)."""
    plan = auditorium_layout(screen_type)
    # The caller holds the auditorium lock so concurrent requests for the same auditorium cannot claim the same version number.
    version = one(c, "SELECT COALESCE(MAX(version_no),0)+1 n FROM layouts WHERE screen_id=:s", s=screen_id)["n"]
    lid = ins(c, "layouts", screen_id=screen_id, version_no=version,
              screen_direction=plan["screen_direction"], row_count=plan["row_count"], created_at=at)
    # Link each seat to the new layout version so existing screenings can still use their original plans.
    ids = [ins(c, "seats", layout_id=lid, **seat) for seat in plan["seats"]]
    return lid, ids


# Compare the current layout with the template to avoid creating an identical version.
def same_layout(layout, seats, plan):
    # Sort the seat geometry tuples before comparing them to ignore generated IDs and database row order.
    return (layout["row_count"] == plan["row_count"] and
            layout["screen_direction"] == plan["screen_direction"] and
            sorted(tuple(s[k] for k in SEAT_FIELDS) for s in seats) ==
            sorted(tuple(s[k] for k in SEAT_FIELDS) for s in plan["seats"]))


# Identify legacy layouts separately so upgrades can distinguish them from custom plans.
def legacy_layout(layout, seats):
    """Only the original 12 × 6 fixture is eligible for automatic replacement."""
    # Match the original row and seat counts, coordinates and screen direction to avoid overwriting custom layouts.
    return same_layout(layout, seats, dict(row_count=12, screen_direction="TOP", seats=[
        dict(row_no=r, seat_no=n, aisle_segment=1, segment_position=n, map_x=n-1, map_y=r-1)
        for r in range(1, 13) for n in range(1, 7)
    ]))
