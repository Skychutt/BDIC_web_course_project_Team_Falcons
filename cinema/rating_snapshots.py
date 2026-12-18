"""Verified external rating snapshots, kept separate from Falcons customer votes."""
from datetime import date
from decimal import Decimal, InvalidOperation
from importlib.resources import files
import re

from .core import execute, one, rows


def initialize_rating_snapshots(engine):
    sql = files("cinema").joinpath("sql/005_rating_snapshots.sql").read_text(encoding="utf-8")
    with engine.begin() as c:
        for statement in sql.split(";"):
            if statement.strip():
                c.exec_driver_sql(statement)


# 导入前检查来源、核验日期、分数和各星级比例，不能由四舍五入后的比例推算精确人数。
def validate_snapshot(item):
    """Keep the provider's displayed precision; do not infer exact bucket counts."""
    try:
        # 同时核对来源名称和整条详情页地址，减少把搜索页或其他来源错配给影片的风险。
        if item["source_name"] != "Douban" or not re.fullmatch(
            r"https://movie\.douban\.com/subject/[0-9]+/", item["source_url"]
        ):
            raise ValueError("Expected a canonical Douban subject URL")
        checked = date.fromisoformat(item["checked_on"])
        if checked > date.today():
            raise ValueError("Verification date cannot be in the future")
        # 从字符串解析十进制数，后续可以按来源公布的小数精度校验。
        score = Decimal(str(item["score"]))
        percentages = [Decimal(str(item[f"star_{n}"])) for n in range(1, 6)]
        if not all(p.is_finite() and 0 <= p <= 100 and p == p.quantize(Decimal("0.1")) for p in percentages):
            raise ValueError("Expected published percentages with one decimal place")
        # 五个档位分别四舍五入后，总和允许偏离 100 个百分点最多 0.3 个百分点。
        if abs(sum(percentages) - 100) > Decimal("0.3"):
            raise ValueError("Star percentages must total approximately 100%")
        if not score.is_finite() or not 0 <= score <= 10 or score != score.quantize(Decimal("0.1")):
            raise ValueError("Invalid source score")
        # 显式检查整数类型，避免把 Python 中也能参与整数运算的布尔值当成人数。
        if type(item["vote_count"]) is not int or item["vote_count"] <= 0:
            raise ValueError("Expected a positive source vote count")
        for field in ("film_title", "source_title"):
            if not isinstance(item[field], str) or not 1 <= len(item[field]) <= 255:
                raise ValueError("A matching film title is required")
    except (KeyError, TypeError, InvalidOperation) as error:
        raise ValueError("Incomplete or invalid rating snapshot") from error


# 先核对整批记录并按片名唯一匹配，避免将快照关联到错误的影片。
def import_snapshots(c, items):
    """Resolve exact catalogue titles and validate the entire batch before writing."""
    prepared = []
    seen = set()
    for item in items:
        validate_snapshot(item)
        matches = rows(c, "SELECT id FROM films WHERE title=:t", t=item["film_title"])
        # 同名或查无此片都中止导入，避免按匹配顺序随意挑一部。
        if len(matches) != 1:
            raise ValueError(f"Expected one matching film: {item['film_title']}")
        fid = matches[0]["id"]
        # seen 保存本批已处理的影片编号，防止同一批后面的记录覆盖前面的记录。
        if fid in seen:
            raise ValueError("Duplicate film in rating snapshots")
        seen.add(fid)
        previous = one(c, "SELECT checked_on FROM film_rating_snapshots WHERE film_id=:f", f=fid)
        # 以采集日期判断新旧，较早的数据不能覆盖库里更新的快照。
        if previous and previous["checked_on"] > date.fromisoformat(item["checked_on"]):
            raise ValueError("Refusing to replace a newer rating snapshot")
        prepared.append(dict(item, film_id=fid))
    fields = ["source_name", "source_url", "source_title", "checked_on", "score", "vote_count",
              "star_5", "star_4", "star_3", "star_2", "star_1"]
    # 前面整批校验通过后再写入，字段名来自固定列表，字段值通过绑定参数传入。
    for item in prepared:
        execute(c, f"""INSERT INTO film_rating_snapshots(film_id,{','.join(fields)})
            VALUES(:film_id,{','.join(':' + f for f in fields)})
            ON DUPLICATE KEY UPDATE {','.join(f + '=:' + f for f in fields)}""", **item)
    return len(prepared)


# 将五个比例字段整理为从五星到一星的列表供分布图使用。
def get_snapshot(c, fid):
    snapshot = one(c, "SELECT * FROM film_rating_snapshots WHERE film_id=:f", f=fid)
    if snapshot:
        snapshot.pop("film_id")
        # 把五个独立列整理成带星级的百分比列表，保留来源精度，不能据此反推每档确切人数。
        snapshot["distribution"] = [dict(stars=n, percent=snapshot.pop(f"star_{n}")) for n in range(5, 0, -1)]
    return snapshot
