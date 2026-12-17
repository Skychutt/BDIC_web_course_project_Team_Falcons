"""The local login shortcuts must still verify each account's stored password."""
from werkzeug.security import generate_password_hash

from cinema.core import db, upd


def test_local_demo_login_is_scoped(env):
    app = env["app"]
    app.config["LOCAL_DEMO_LOGIN"] = True
    client = app.test_client()

    def post(email, password, remote="127.0.0.1", path="login"):
        token = client.get("/api/auth/csrf").json["data"]["csrf_token"]
        return client.post(
            "/api/auth/" + path,
            json={"email": email, "password": password},
            headers={"X-CSRF-Token": token, "Idempotency-Key": "registration-check"},
            environ_overrides={"REMOTE_ADDR": remote},
        )

    accounts = (("1", "customer", "abc"), ("2", "customer2", "def"), ("admin", "admin", "ghi"))
    with db().begin() as connection:
        for _, name, pin in accounts:
            user = env["users"][name + "@cinema.test"]
            upd(connection, "users", user["id"], password_hash=generate_password_hash(pin))

    assert client.get("/api/ui/bootstrap").json["data"]["local_demo_login"]
    for alias, name, pin in accounts:
        email = name + "@cinema.test"
        assert post(alias, "bad").status_code == 401
        assert post(alias, pin).json["data"]["user"]["email_normalized"] == email
        assert post(email, pin).status_code == 200
        assert post(alias, pin, remote="192.0.2.1").status_code == 400
        assert post(email, pin, remote="192.0.2.1").status_code == 400

    assert post("manager1@cinema.test", "abc").status_code == 400
    registration = post("customer@cinema.test", "abc", path="register")
    assert registration.status_code == 400 and "10..128" in registration.text
    app.config["LOCAL_DEMO_LOGIN"] = False
    assert post("1", "abc").status_code == 400
    assert post("admin@cinema.test", "ghi").status_code == 400
