"""Real-MySQL checks for browser read models and the signed counter preview."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
import secrets
from threading import Event

import pytest
from sqlalchemy import event

from cinema import booking, catalog, management
from cinema.core import Problem, db, execute, get, ins, one, now, upd


def actor(env, name="customer"):
    return env["users"][name + "@cinema.test"]


def client(env, name=None):
    result = env["app"].test_client()
    if name:
        with result.session_transaction() as session:
            session["user_id"] = str(actor(env, name)["id"])
            session["csrf"] = "frontend-test-csrf"
    return result


def test_film_links_to_the_next_screening_with_an_available_seat(env):
    ids = env["ids"]
    first, second, tomorrow = ids["screenings"][:3]
    film = ids["film_id"]
    public = client(env)
    def next_show():
        detail = public.get(f"/api/films/{film}").json["data"]["next_screening"]
        assert detail == public.get(f"/api/community/films/{film}").json["data"]["film"]["next_screening"]
        return detail

    # Keep one seat per screening in the active branch to exercise sellout and hold expiration.
    layout = ids["layouts"][0]
    seat = ids["seats"][str(layout)][0]
    with db().begin() as c:
        for cinema in ids["cinemas"][1:]:
            upd(c, "cinemas", cinema, is_active=False)
        execute(c, "DELETE FROM seats WHERE layout_id=:layout AND id<>:seat", layout=layout, seat=seat)
    assert next_show()["id"] == str(first)
    hold = booking.create_hold(actor(env), {"screening_id": first, "seat_ids": [seat]}, key())
    assert next_show()["id"] == str(second)
    env["clock"][0] = hold["expires_at"]
    assert next_show()["id"] == str(first)
    purchase(env)
    with db().begin() as c:
        upd(c, "screenings", second, status="CANCELLED")
    result = next_show()
    assert result["id"] == str(tomorrow)
    assert result["starts_at"].startswith("2026-10-24")
    with db().begin() as c:
        upd(c, "films", film, archived=True)
    assert next_show() is None
    with db().begin() as c:
        upd(c, "films", film, archived=False)
        env["clock"][0] = get(c, "screenings", tomorrow)["starts_at"]
    assert next_show() is None


def test_screening_search_date_upper_bound(env):
    public = client(env)
    response = public.get("/api/screenings?date=9999-12-31")
    assert response.status_code == 400
    assert response.json["error"]["code"] == "VALIDATION"
    assert "9999-12-30" in response.json["error"]["message"]

    last_day = public.get("/api/screenings?date=9999-12-30")
    assert last_day.status_code == 200
    assert last_day.json["data"]["items"] == []


def test_film_search_treats_like_wildcards_as_literal_text(env):
    public = client(env)
    assert public.get("/api/films", query_string={"q": "Journey"}).json["data"]["total"] == 1
    assert public.get("/api/films", query_string={"q": "%"}).json["data"]["total"] == 0
    assert public.get("/api/films", query_string={"q": "_"}).json["data"]["total"] == 0
    assert public.get("/api/films", query_string={"q": "!"}).json["data"]["total"] == 0


def key():
    return "frontend-test-" + secrets.token_hex(10)


def prepare_quote(env, index=0, name="customer"):
    customer = actor(env, name)
    seat = env["ids"]["seats"][str(env["ids"]["layouts"][index // 3])][0]
    hold = booking.create_hold(customer, {"screening_id": env["ids"]["screenings"][index], "seat_ids": [seat]}, key())
    quote = booking.quote(customer, hold["hold_id"], {"tickets": [{"seat_id": seat, "fare_type": "STANDARD"}]})
    return hold, quote


def purchase(env, index=0, name="customer"):
    _, quote = prepare_quote(env, index, name)
    return booking.checkout(actor(env, name), {"quote_token": quote["quote_token"]}, key())


def test_customer_hold_detail_matches_history_through_expiry(env):
    hold, _ = prepare_quote(env)
    path = f"/api/me/holds/{hold['hold_id']}"
    customer = client(env, "customer")
    for at, status in ((env["clock"][0], "ACTIVE"), (hold["expires_at"], "EXPIRED")):
        env["clock"][0] = at
        detail = customer.get(path).json["data"]
        assert detail == customer.get("/api/me/holds").json["data"]["items"][0]
        assert detail["effective_status"] == status
        assert detail["seat_ids"] == [str(seat) for seat in hold["seat_ids"]]
        assert "quote_hash" not in detail and "active_customer_id" not in detail
    assert client(env, "customer2").get(path).status_code == 404
    assert client(env).get(path).status_code == 401


def test_checkout_reports_missing_customer_wallet_without_writing_payment(env):
    customer = actor(env)
    _, quote = prepare_quote(env)
    with db().begin() as c:
        wallet = one(c, "SELECT id FROM wallets WHERE customer_id=:u", u=customer["id"])
        c.exec_driver_sql(
            "DELETE FROM wallet_entries WHERE wallet_id=%s",
            (wallet["id"],),
        )
        c.exec_driver_sql(
            "DELETE FROM wallets WHERE id=%s",
            (wallet["id"],),
        )

    with pytest.raises(Problem) as error:
        booking.checkout(customer, {"quote_token": quote["quote_token"]}, key())

    assert error.value.code == "WALLET_MISSING"
    assert error.value.status == 409
    with db().connect() as c:
        assert one(c, "SELECT COUNT(*) AS n FROM payments")["n"] == 0
        assert one(c, "SELECT COUNT(*) AS n FROM bookings")["n"] == 0


def test_reschedule_search_excludes_original_before_count_and_pagination(env):
    public = client(env)
    early, late = map(str, env["ids"]["screenings"][:2])
    filters = dict(date="2026-10-23", film_id=env["ids"]["film_id"], cinema_id=env["ids"]["cinemas"][0])

    def search(**extra):
        response = public.get("/api/screenings", query_string={**filters, **extra})
        assert response.status_code == 200
        data = response.json["data"]
        return data["total"], [s["id"] for s in data["items"]]

    assert search(page_size=1) == (2, [early])
    assert search(page_size=1, page=2) == (2, [late])
    assert search(exclude_screening_id=early, page_size=1) == (1, [late])
    assert search(exclude_screening_id=early, page_size=1, page=2) == (1, [])
    assert search(exclude_screening_id=early, start_to="14:00") == (0, [])
    assert search(exclude_screening_id=early, start_from="15:00") == (1, [late])


def test_mixed_fare_search_budget(env):
    sid = env["ids"]["screenings"][0]
    management.update_fares(actor(env, "manager1"), sid, {
        "revision_no": 1, "fares": {"STANDARD": 10000, "STUDENT": 5000}
    })
    filters = dict(date="2026-10-23", screening_id=sid, party_size=3,
                   fare_type="mixed", student_count=2)
    public = client(env)
    for scope, budget, expected in [
        ("total", 20000, 1), ("total", 19999, 0),
        ("per_ticket", 10000, 1), ("per_ticket", 9999, 0),
    ]:
        response = public.get("/api/screenings", query_string=dict(filters, budget_scope=scope, budget_minor=budget))
        assert response.status_code == 200
        result = response.json["data"]
        assert result["total"] == expected
        if expected:
            assert result["items"][0]["group_price_minor"] == 20000
    for count in (0, 3, 4):
        assert public.get("/api/screenings", query_string=dict(filters, student_count=count)).status_code == 400


def test_search_batches_inventory_but_keeps_seats_and_fares_per_screening(env):
    early, late = env["ids"]["screenings"][:2]
    seats = env["ids"]["seats"][str(env["ids"]["layouts"][0])]
    purchase(env)  # Sells the first seat for the early show.
    management.update_fares(actor(env, "manager1"), late, {
        "revision_no": 1, "fares": {"STANDARD": 12000, "STUDENT": 4000}
    })
    with db().connect() as c:
        hall = catalog.seatmap(c, late)["seats"]
        central_pair = catalog.next_adjacent_seat_ids(hall, 2, set())
    hold = booking.create_hold(actor(env), {"screening_id": late, "seat_ids": central_pair[:1]}, key())
    filters = {"date": "2026-10-23", "party_size": 2}
    with db().connect() as c:
        queries = []
        event.listen(c, "before_cursor_execute", lambda conn, cursor, sql, *args: queries.append(sql))
        catalog.search(c, {**filters, "screening_id": early})
        single_count = len(queries)
        queries.clear()
        shows = {s["id"]: s for s in catalog.search(c, filters)["items"]}
        assert len(shows) > 1 and len(queries) == single_count
        assert shows[early]["suggestion"]["seat_ids"] == central_pair
        expected = catalog.next_adjacent_seat_ids(catalog.seatmap(c, late)["seats"], 2, set())
        assert central_pair[0] not in expected
        assert shows[late]["suggestion"]["seat_ids"] == expected
        assert shows[late]["available_count"] == shows[early]["available_count"] == len(seats) - 1
        budget = {**filters, "fare_type": "student", "budget_minor": 8000, "budget_scope": "total"}
        assert [s["id"] for s in catalog.search(c, budget)["items"]] == [late]

        env["clock"][0] = hold["expires_at"]
        shows = {s["id"]: s for s in catalog.search(c, filters)["items"]}
        assert shows[early]["available_count"] == len(seats) - 1
        assert shows[late]["available_count"] == len(seats)


def test_archiving_film_closes_existing_screenings_and_quotes(env):
    hold, quote = prepare_quote(env)
    sid, hid = hold["screening_id"], hold["hold_id"]
    rival = actor(env, "customer2")
    selection = {"screening_id": sid, "seat_ids": hold["seat_ids"]}
    staff_id = actor(env, "staff1")["id"]
    approval = booking.counter_hold_consent(rival, {**selection, "staff_id": staff_id})
    public = client(env)
    with db().begin() as c:
        upd(c, "films", env["ids"]["film_id"], archived=True)

    status_path = f"/api/holds/{hid}/payment-result?include_sale_status=1"
    assert client(env, "customer").get(status_path).json["data"] == {"status": "ACTIVE", "saleable": False}
    assert client(env, "customer2").get(status_path).status_code == 403
    for show in (sid, env["ids"]["screenings"][3]):
        assert public.get(f"/api/screenings/{show}/sale-status").json["data"]["saleable"] is False
        assert public.get(f"/api/screenings/{show}/seats").json["data"]["saleable"] is False
        assert public.get(f"/api/catalog/screenings/{show}").json["data"]["saleable"] is False
    assert public.get("/api/screenings").json["data"]["total"] == 0
    assert public.get("/api/ui/bootstrap").json["data"]["available_dates"] == []
    for action, args in [
        (booking.create_hold, (rival, selection, key())),
        (booking.create_hold, (actor(env, "staff1"), approval, approval["request_key"])),
        (booking.quote, (actor(env), hid, {"tickets": quote["tickets"]})),
        (booking.checkout, (actor(env), {"quote_token": quote["quote_token"]}, key())),
    ]:
        with pytest.raises(Problem) as error:
            action(*args)
        assert error.value.code == "SALE_CLOSED"

    with db().begin() as c:
        assert one(c, "SELECT COUNT(*) AS n FROM payments")["n"] == 0
        upd(c, "films", env["ids"]["film_id"], archived=False)
    assert public.get(f"/api/screenings/{sid}/sale-status").json["data"]["saleable"] is True


def test_checkout_committing_at_expiry_keeps_seat_and_recovers_receipt(env, monkeypatch):
    hold, quote = prepare_quote(env)
    hid, sid = hold["hold_id"], hold["screening_id"]
    seat = hold["seat_ids"][0]
    path = f"/api/holds/{hid}/payment-result"
    buyer, rival = actor(env), actor(env, "customer2")
    assert client(env, "customer2").get(path).status_code == 403
    assert client(env, "customer").get(path).json["data"] == {"status": "ACTIVE"}

    settling, allow_commit = Event(), Event()
    settle = booking.settlement

    def pause_before_commit(*args):
        settle(*args)
        settling.set()
        assert allow_commit.wait(10)

    monkeypatch.setattr(booking, "settlement", pause_before_commit)
    env["clock"][0] = hold["expires_at"] - timedelta(seconds=2)
    body, request_key = {"quote_token": quote["quote_token"]}, key()

    def run(fn, *args):
        with env["app"].app_context():
            return fn(*args)

    with ThreadPoolExecutor(max_workers=5) as pool:
        paying = pool.submit(run, booking.checkout, buyer, body, request_key)
        try:
            assert settling.wait(5)
            env["clock"][0] = hold["expires_at"]
            cleanup = pool.submit(run, booking.expire_holds)
            retry = pool.submit(run, booking.create_hold, rival, {"screening_id": sid, "seat_ids": [seat]}, key())
            result = pool.submit(client(env, "customer").get, path)
            seatmap = pool.submit(client(env, "customer2").get, f"/api/screenings/{sid}/seats")
            # While the checkout holds its locks these reads cannot report expiry or availability.
            with pytest.raises(TimeoutError):
                result.result(timeout=0.2)
            with pytest.raises(TimeoutError):
                seatmap.result(timeout=0.2)
        finally:
            allow_commit.set()
        receipt = paying.result()
        cleanup.result()
        with pytest.raises(Problem, match="seats were taken"):
            retry.result()
        states = {st["id"]: st["state"] for st in seatmap.result().json["data"]["seats"]}
        assert states[str(seat)] == "SOLD"
        saved = result.result().json["data"]

    assert saved["status"] == "CONFIRMED"
    assert saved["receipt"]["booking_id"] == str(receipt["booking_id"])
    assert booking.checkout(buyer, body, request_key) == saved["receipt"]
    with db().connect() as c:
        assert one(c, "SELECT COUNT(*) AS n FROM payments")["n"] == 1
        assert one(c, "SELECT balance_minor FROM wallets WHERE customer_id=:u", u=buyer["id"])["balance_minor"] == 100000 - receipt["amount_due_minor"]


def test_wallet_lock_wait_crossing_deadline_releases_to_next_customer(env, monkeypatch):
    hold, quote = prepare_quote(env)
    buyer, rival = actor(env), actor(env, "customer2")
    path = f"/api/holds/{hold['hold_id']}/payment-result"
    env["clock"][0] = hold["expires_at"] - timedelta(seconds=2)
    waiting = Event()
    read_one = booking.one

    def observe_wallet_lock(c, sql, **params):
        if "FROM wallets" in sql and "FOR UPDATE" in sql:
            waiting.set()
        return read_one(c, sql, **params)

    monkeypatch.setattr(booking, "one", observe_wallet_lock)
    body, request_key = {"quote_token": quote["quote_token"]}, key()

    def pay():
        with env["app"].app_context():
            return booking.checkout(buyer, body, request_key)

    with ThreadPoolExecutor(max_workers=1) as pool:
        with db().begin() as c:
            one(c, "SELECT id FROM wallets WHERE customer_id=:u FOR UPDATE", u=buyer["id"])
            payment = pool.submit(pay)
            assert waiting.wait(5)
            env["clock"][0] = hold["expires_at"]
        with pytest.raises(Problem) as exc:
            payment.result()
        assert exc.value.code == "HOLD_EXPIRED"

    assert client(env, "customer").get(path).json["data"] == {"status": "EXPIRED"}
    new_hold = booking.create_hold(rival, {"screening_id": hold["screening_id"], "seat_ids": hold["seat_ids"]}, key())
    with pytest.raises(Problem) as exc:
        booking.checkout(buyer, body, request_key)
    assert exc.value.code == "HOLD_EXPIRED"
    booking.expire_holds()
    with db().connect() as c:
        assert get(c, "seat_holds", new_hold["hold_id"])["status"] == "ACTIVE"
        assert one(c, "SELECT hold_id FROM seat_allocations WHERE seat_id=:s", s=hold["seat_ids"][0])["hold_id"] == new_hold["hold_id"]
        assert one(c, "SELECT COUNT(*) AS n FROM payments")["n"] == 0
        assert one(c, "SELECT balance_minor FROM wallets WHERE customer_id=:u", u=buyer["id"])["balance_minor"] == 100000


def cancellation(env, index):
    staff = actor(env, "manager" + str(index // 3 + 1))
    sid = env["ids"]["screenings"][index]
    preview = management.cancel_preview(staff, sid, {"reason": "Test disruption"})
    return management.cancel_confirm(staff, sid, {"preview_token": preview["preview_token"]}, key())


def test_bootstrap_public_scope_and_no_secrets(env):
    with db().begin() as c:
        ins(c, "cinemas", district_id=get(c, "cinemas", env["ids"]["cinemas"][0])["district_id"], name="Hidden cinema", brand="Test", address="Not public", is_active=False)
        ins(c, "films", title="Archived film", synopsis="hidden", duration_minutes=100, archived=True)
    result = client(env).get("/api/ui/bootstrap")
    assert result.status_code == 200
    data = result.json["data"]
    assert data["user"] is None
    assert len(data["cinemas"]) == 3 and len(data["films"]) == 1
    assert data["available_dates"] == ["2026-10-23", "2026-10-24"]
    assert data["films"][0]["genres"][0]["name"] == "Adventure"
    assert data["films"][0]["rating"] == {"average": None, "count": 0, "scale": 10}
    assert isinstance(data["films"][0]["id"], str)
    assert "manager_user_id" not in result.text and "password_hash" not in result.text
    assert "email_normalized" not in result.text
    admin = client(env, "admin").get("/api/ui/bootstrap").json["data"]
    assert len(admin["cinemas"]) == 4
    assert len(admin["films"]) == 1  # Archived films have a dedicated admin endpoint.


def test_bootstrap_manager_and_date_window(env):
    manager = client(env, "manager1").get("/api/ui/bootstrap").json["data"]["user"]
    assert manager["is_manager"] is True and manager["owncinema_label"] == "Falcons Chaoyang"
    staff = client(env, "staff1").get("/api/ui/bootstrap").json["data"]["user"]
    assert staff["is_manager"] is False
    assert "password_hash" not in manager
    with db().begin() as c:
        s = get(c, "screenings", env["ids"]["screenings"][8])
        start = now() + timedelta(days=15)
        upd(c, "screenings", s["id"], starts_at=start, ends_at=start + timedelta(minutes=100), occupied_until=start + timedelta(minutes=115))
    dates = client(env).get("/api/ui/bootstrap").json["data"]["available_dates"]
    assert "2026-11-07" not in dates


def test_booking_detail_enrichment_and_private_scope(env):
    receipt = purchase(env)
    path = "/api/ui/bookings/" + str(receipt["booking_id"])
    assert client(env).get(path).status_code == 401
    assert client(env, "customer2").get(path).status_code == 403
    assert client(env, "staff2").get(path).status_code == 403
    assert client(env, "admin").get(path).status_code == 403
    for who in ("customer", "staff1"):
        response = client(env, who).get(path)
        assert response.status_code == 200
        detail = response.json["data"]
        assert detail["film_title"] == "Journey Beyond the City"
        assert detail["cinema_name"] == "Falcons Chaoyang"
        assert detail["screen_type"] == "STANDARD"
        assert detail["starts_at"].endswith("+08:00")
        assert detail["tickets"][0]["seat_label"] == "1 排 1 座"
        assert isinstance(detail["tickets"][0]["id"], str)


def test_booking_pages_filters_totals_and_own_branch(env):
    first = purchase(env, 0)
    purchase(env, 1)
    purchase(env, 3, "customer2")
    cancellation(env, 0)
    customer = client(env, "customer")
    current = customer.get("/api/ui/bookings?status=CONFIRMED&page_size=1").json["data"]
    history = customer.get("/api/ui/bookings?status=HISTORY&page_size=1").json["data"]
    assert current["total"] == 1 and history["total"] == 1
    assert history["items"][0]["id"] == str(first["booking_id"])
    assert customer.get("/api/ui/bookings?page_size=1&page=2").json["data"]["total"] == 2
    assert customer.get("/api/ui/bookings?status=INVALID").status_code == 400
    staff = client(env, "staff1")
    own = staff.get("/api/staff/bookings?page_size=1").json["data"]
    assert own["total"] == 2 and len(own["items"]) == 1
    assert own["items"][0]["ticket_count"] == 1
    exact = staff.get("/api/staff/bookings", query_string={"q": str(first["booking_id"])}).json["data"]
    assert exact["total"] == 1
    title = staff.get("/api/staff/bookings?q=Journey").json["data"]
    assert title["total"] == 2
    localized = staff.get("/api/staff/bookings", query_string={"q": "城市之外"}).json["data"]
    assert localized["items"] == title["items"]
    assert staff.get("/api/staff/bookings?q=%25%25").json["data"]["total"] == 0
    assert staff.get("/api/staff/bookings?page_size=101").status_code == 400
    assert staff.get("/api/staff/bookings?page=0").status_code == 400
    assert customer.get("/api/staff/bookings").status_code == 403
    assert client(env, "admin").get("/api/staff/bookings").status_code == 403
    assert staff.get("/api/ui/bookings").status_code == 403


def test_refund_list_scoped_enriched_and_paginated(env):
    purchase(env, 0)
    purchase(env, 3, "customer2")
    cancellation(env, 0)
    cancellation(env, 3)
    staff = client(env, "staff1")
    data = staff.get("/api/staff/refunds?page_size=1").json["data"]
    assert data["total"] == 1 and len(data["items"]) == 1
    refund = data["items"][0]
    assert refund["cinema_id"] == str(env["ids"]["cinemas"][0])
    assert refund["amount_minor"] == 10000 and refund["status"] == "PENDING"
    assert refund["film_title"] == "Journey Beyond the City"
    assert "last_error" not in refund and "owner_id" not in refund
    assert staff.get("/api/staff/refunds?page_size=0").status_code == 400
    assert client(env, "customer").get("/api/staff/refunds").status_code == 403
    assert client(env, "admin").get("/api/staff/refunds").status_code == 403


def test_admin_films_includes_archived_and_metadata(env):
    with db().begin() as c:
        ins(c, "films", title="Archived", synopsis="Unlisted", duration_minutes=90, archived=True)
        ins(c, "ratings", customer_id=actor(env)["id"], film_id=env["ids"]["film_id"], stars=4, created_at=now(), updated_at=now())
    admin = client(env, "admin")
    page = admin.get("/api/admin/films?page_size=1").json["data"]
    assert page["total"] == 2 and page["items"][0]["archived"] == 1
    next_page = admin.get("/api/admin/films?page_size=1&page=2").json["data"]
    assert next_page["items"][0]["rating"] == {"average": "4.0", "count": 1, "scale": 10}
    assert next_page["items"][0]["genres"][0]["name"] == "Adventure"
    assert admin.get("/api/admin/films?page_size=101").status_code == 400
    assert client(env, "staff1").get("/api/admin/films").status_code == 403
    assert client(env).get("/api/admin/films").status_code == 401


def approved_counter_quote(env):
    hold, quote = prepare_quote(env)
    consent = booking.counter_consent(actor(env), hold["hold_id"], {"staff_id": actor(env, "staff1")["id"], "quote_token": quote["quote_token"]})
    return hold, {"quote_token": quote["quote_token"], "consent_token": consent["consent_token"]}


def preview(client, body):
    return client.post("/api/counter/preview", json=body, headers={"X-CSRF-Token": "frontend-test-csrf"})


def test_counter_preview_verifies_consent_and_does_not_charge(env):
    hold, body = approved_counter_quote(env)
    response = preview(client(env, "staff1"), body)
    assert response.status_code == 200
    data = response.json["data"]
    assert data["amount_due_minor"] == 10000
    assert data["film_title"] == "Journey Beyond the City"
    assert data["tickets"][0]["seat_label"] == "1 排 1 座"
    assert "owner_id" not in data and "consent_token" not in data
    with db().connect() as c:
        assert one(c, "SELECT COUNT(*) AS n FROM payments")["n"] == 0
        assert get(c, "seat_holds", hold["hold_id"])["status"] == "ACTIVE"
    assert preview(client(env, "manager1"), body).status_code == 403
    assert preview(client(env, "staff2"), body).status_code == 403
    assert preview(client(env, "customer"), body).status_code == 403
    assert preview(client(env, "staff1"), {"quote_token": body["quote_token"], "consent_token": "tampered"}).status_code == 409


def test_counter_preview_rejects_changed_price_and_expiry(env):
    _, body = approved_counter_quote(env)
    management.update_fares(actor(env, "manager1"), env["ids"]["screenings"][0], {"revision_no": 1, "fares": {"STANDARD": 11000, "STUDENT": 5500}})
    changed = preview(client(env, "staff1"), body)
    assert changed.status_code == 409 and changed.json["error"]["code"] == "QUOTE_CHANGED"
    env["clock"][0] += timedelta(minutes=6)
    expired = preview(client(env, "staff1"), body)
    assert expired.status_code == 409 and expired.json["error"]["code"] == "HOLD_EXPIRED"
    with db().connect() as c:
        assert one(c, "SELECT COUNT(*) AS n FROM payments")["n"] == 0


def test_personal_pages_follow_creation_time_not_random_ids(env):
    # Deliberately put the oldest wallet entry first in numeric-ID order.
    with db().begin() as c:
        initial = one(c, "SELECT id FROM wallet_entries WHERE owner_id=:u", u=actor(env)["id"])
        upd(c, "wallet_entries", initial["id"], id=1)
    env["clock"][0] += timedelta(minutes=1)
    purchase(env, 0)
    customer = client(env, "customer")
    newest = customer.get("/api/me/wallet-entries?page_size=1").json["data"]
    oldest = customer.get("/api/me/wallet-entries?page_size=1&page=2").json["data"]
    assert newest["total"] == 2
    assert newest["items"][0]["entry_type"] == "PAYMENT"
    assert oldest["items"][0]["entry_type"] == "INITIAL_CREDIT"
    cancellation(env, 0)
    with db().begin() as c:
        coupon = one(c, "SELECT id FROM coupons WHERE owner_id=:u", u=actor(env)["id"])
        upd(c, "coupons", coupon["id"], id=1)
    env["clock"][0] += timedelta(minutes=1)
    purchase(env, 1)
    cancellation(env, 1)
    coupons = customer.get("/api/me/coupons?page_size=1").json["data"]
    assert coupons["total"] == 2
    assert coupons["items"][0]["id"] != "1"
    assert coupons["items"][0]["issued_at"].startswith("2026-10-23T10:02:00")


def test_seatmap_names_the_actual_imax_screen(env):
    public = client(env)
    standard = public.get(f"/api/screenings/{env['ids']['screenings'][0]}/seats").json["data"]["screening"]
    imax = public.get(f"/api/screenings/{env['ids']['screenings'][3]}/seats").json["data"]["screening"]
    dolby = public.get(f"/api/screenings/{env['ids']['screenings'][6]}/seats").json["data"]["screening"]
    assert standard["screen_type"] == "STANDARD"
    assert imax["screen_type"] == "IMAX"
    assert dolby["screen_type"] == "DOLBY_CINEMA"
    assert imax["screen_name"] == "Screen 1"


def test_staff_programme_uses_bound_cinema_without_argument_collision(env):
    own = client(env, "staff1").get("/api/staff/screenings")
    assert own.status_code == 200
    data = own.json["data"]
    assert len(data["items"]) == 3
    assert {item["cinema_id"] for item in data["items"]} == {str(env["ids"]["cinemas"][0])}
    assert client(env, "staff1").get("/api/staff/screenings?page=2").json["data"]["items"] == []
    assert client(env, "customer").get("/api/staff/screenings").status_code == 403
    assert client(env, "admin").get("/api/staff/screenings").status_code == 403
