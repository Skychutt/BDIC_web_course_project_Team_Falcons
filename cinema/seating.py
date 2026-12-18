"""Representative demo auditoriums, not surveyed plans of the named venues.

Coordinates are seat-sized grid cells. Empty columns are real aisle breaks;
empty rows are cross aisles. Logical row numbers always count from the screen.
"""
from .core import ins, one, require

SEAT_FIELDS = ("row_no", "seat_no", "aisle_segment", "segment_position", "map_x", "map_y")


# 按厅型指定各排座位数量和过道宽度，不同厅的座位图无需使用同样的矩形布局。
def auditorium_layout(screen_type):
    # blocks 表示各区段的最大列数，rows 中每个子列表描述某一排实际放几把椅子。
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
    # 从第一排开始为各区段生成座位。显示座号连续，地图横坐标则要为过道留出间隔。
    # enumerate 的第二个参数指定从 1 起算，后面计算 map_y 时再减一转为网格下标。
    for row_no, counts in enumerate(profile["rows"], 1):
        x = 0
        seat_no = 0
        # zip 将区段最大宽度和该排实际座位数配对，区段编号用来判断两个座位之间是否隔着过道。
        for segment, (capacity, count) in enumerate(zip(profile["blocks"], counts), 1):
            # Trim outer front corners while keeping longitudinal aisles aligned.
            # 第一段把缺少的椅子留在左端，使靠近过道的一端仍与后排对齐。
            inset = capacity - count if segment == 1 else 0
            for position in range(1, count + 1):
                # seat_no 在一整排连续递增，position 每个区段重新计数，票号相邻也可能隔着过道。
                seat_no += 1
                # 超过横向过道时给 map_y 多加一行空白，不改变观众看到的逻辑排号。
                seats.append(dict(row_no=row_no, seat_no=seat_no, aisle_segment=segment,
                                  segment_position=position, map_x=x + inset + position - 1,
                                  map_y=row_no - 1 + int(bool(profile["cross_after"] and row_no > profile["cross_after"]))))
            # 按最大宽度加过道宽度移动到下一段，前排少几个座位也不会把过道挤歪。
            x += capacity + profile["aisle"]
    return dict(row_count=len(profile["rows"]), screen_direction="TOP", seats=seats)


# 将布局版本和座位逐一写入数据库，场次引用具体版本以确定实际座位图。
def insert_auditorium(c, screen_id, screen_type, at):
    """Caller holds the physical screen lock (or just inserted that screen)."""
    plan = auditorium_layout(screen_type)
    # 调用方持有影厅锁，所以同一影厅同时建图时不会都读到相同的下一版本号。
    version = one(c, "SELECT COALESCE(MAX(version_no),0)+1 n FROM layouts WHERE screen_id=:s", s=screen_id)["n"]
    lid = ins(c, "layouts", screen_id=screen_id, version_no=version,
              screen_direction=plan["screen_direction"], row_count=plan["row_count"], created_at=at)
    # 每个座位都指向刚建的布局版本。已有场次可继续按自己的版本查出原座位图。
    ids = [ins(c, "seats", layout_id=lid, **seat) for seat in plan["seats"]]
    return lid, ids


# 比较现有布局与目标模板，避免重复建立相同的座位版本。
def same_layout(layout, seats, plan):
    # 比较几何字段并排序，忽略数据库生成的主键与行的读取顺序。
    return (layout["row_count"] == plan["row_count"] and
            layout["screen_direction"] == plan["screen_direction"] and
            sorted(tuple(s[k] for k in SEAT_FIELDS) for s in seats) ==
            sorted(tuple(s[k] for k in SEAT_FIELDS) for s in plan["seats"]))


# 单独识别旧版布局，便于升级时区分旧数据和自定义布局。
def legacy_layout(layout, seats):
    """Only the original 12 × 6 fixture is eligible for automatic replacement."""
    # 只认排数、座数、坐标和方向都符合旧样例的布局，避免覆盖人工编辑的座位图。
    return same_layout(layout, seats, dict(row_count=12, screen_direction="TOP", seats=[
        dict(row_no=r, seat_no=n, aisle_segment=1, segment_position=n, map_x=n-1, map_y=r-1)
        for r in range(1, 13) for n in range(1, 7)
    ]))
