import json
import os
import secrets
import subprocess
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

import pytest
from django.utils.timezone import now
from django_scopes import scopes_disabled
from pretix.base.models import Event, Order, OrderPayment, Organizer
from pretix.base.payment import PaymentException

from pretix_stapleport.epay import Gateway, GatewayError, sign
from pretix_stapleport.payment import gateway


@pytest.fixture
def setup(db, settings, monkeypatch):
    settings.SITE_URL = "https://example.com"
    monkeypatch.setenv("PRETIX_STAPLEPORT_NETWORK", "bsc")
    monkeypatch.setenv("PRETIX_STAPLEPORT_ORIGIN", "https://pay.example.com")
    monkeypatch.setenv("PRETIX_STAPLEPORT_PID", "153")
    monkeypatch.setenv("PRETIX_STAPLEPORT_KEY", secrets.token_hex(32))
    with scopes_disabled():
        organizer = Organizer.objects.create(name="Arts", slug="arts")
        event = Event.objects.create(
            organizer=organizer,
            name="Show",
            slug="show",
            currency="USD",
            date_from=now() + timedelta(days=20),
            live=True,
            plugins="pretix_stapleport",
        )
        order = Order.objects.create(
            event=event,
            status=Order.STATUS_PENDING,
            datetime=now(),
            expires=now() + timedelta(days=1),
            total=Decimal("12.50"),
            sales_channel=organizer.sales_channels.get(identifier="web"),
        )
        payment = order.payments.create(
            amount=order.total,
            provider="stapleport",
            state=OrderPayment.PAYMENT_STATE_CREATED,
        )
        provider = event.get_payment_providers()["stapleport"]
        provider.settings.set("_enabled", True)
        yield provider, payment


def notify(client, params, path="/_stapleport/notify/", secure=True):
    return client.get(path, params, secure=secure, HTTP_HOST="example.com")


def probe(client, fields, header="1", suffix=""):
    return client.post(
        "/_stapleport/notify/", urlencode(fields) + suffix, secure=True, HTTP_HOST="example.com",
        content_type="application/x-www-form-urlencoded", HTTP_X_COLLECT_CHECKOUT=header,
    )


def checkout_fields(info):
    service = gateway()
    fields = {
        "pid": service.pid, "trade_no": info["trade"], "out_trade_no": info["reference"],
        "type": service.asset, "money": info["usd"], "trade_status": "CHECKOUT", "sign_type": "MD5",
    }
    return dict(fields, sign=sign(fields, service.key))


def test_checkout_probe_is_read_only(pending, client, monkeypatch):
    payment, success = pending
    fields = checkout_fields(payment.info_data)
    monkeypatch.setattr(Gateway, "_post", lambda *args: pytest.fail("Unexpected query"))
    assert probe(client, fields).content == b"payable"
    assert probe(client, fields, header="0").status_code == 400
    assert probe(client, fields, suffix="&pid=153").status_code == 400
    assert probe(client, dict(fields, sign="1" * 32)).status_code == 400
    assert probe(client, success).status_code == 400
    assert notify(client, fields).status_code == 400
    for change in [{"money": "12.51"}, {"trade_no": "e" * 32}]:
        changed = dict(fields, **change)
        changed["sign"] = sign(changed, gateway().key)
        assert probe(client, changed).content == b"blocked"
    payment.refresh_from_db()
    assert payment.state == "pending"
    for change in [{"total": Decimal("13")}, {"total": payment.amount, "status": Order.STATUS_CANCELED},
                   {"status": Order.STATUS_PENDING, "expires": now() - timedelta(seconds=1)}]:
        Order.objects.filter(pk=payment.order_id).update(**change)
        assert probe(client, fields).content == b"blocked"


def test_checkout_replaced_channel(pending, client, monkeypatch):
    payment, fields_paid = pending
    monkeypatch.setattr(Gateway, "_post", lambda *args: pytest.fail("Unexpected query"))
    fields = checkout_fields(payment.info_data)
    other = payment.order.payments.create(
        provider="banktransfer", amount=payment.amount, state=OrderPayment.PAYMENT_STATE_PENDING,
    )
    assert probe(client, fields).content == b"blocked"
    assert notify(client, fields_paid).status_code == 400
    other.refresh_from_db()
    assert other.provider == "banktransfer" and other.state == "pending"


def test_enablement(setup, monkeypatch):
    provider, payment = setup
    assert provider.is_enabled
    assert "BSC" in provider.public_name
    assert not provider.payment_refund_supported(payment)
    assert not provider.payment_partial_refund_supported(payment)
    assert gateway().notify == "https://example.com/_stapleport/notify/"
    provider.event.currency = "EUR"
    assert provider.is_enabled
    provider.event.currency = "GBP"
    assert not provider.is_enabled
    provider.event.currency = "USD"
    provider.event.testmode = True
    assert not provider.is_enabled
    monkeypatch.setenv("PRETIX_STAPLEPORT_NETWORK", "sp-testnet")
    assert provider.is_enabled
    monkeypatch.setenv("PRETIX_STAPLEPORT_ORIGIN", "http://pay.example.com")
    assert not provider.is_enabled


@pytest.fixture
def pending(setup, monkeypatch):
    provider, payment = setup
    trade = "f" * 32
    payurl = gateway().origin + "/pay/" + "e" * 32
    monkeypatch.setattr(Gateway, "_post", lambda *args: {"trade_no": trade, "payurl": payurl})
    assert provider.execute_payment(None, payment) == payurl
    ref = payment.info_data["reference"]
    fields = {
        "pid": gateway().pid,
        "type": "usdt",
        "name": "pretix tickets",
        "out_trade_no": ref,
        "trade_no": trade,
        "trade_status": "TRADE_SUCCESS",
        "money": "12.50",
        "sign_type": "MD5",
    }
    fields["sign"] = sign(fields, gateway().key)
    return payment, fields


def test_return_and_malformed(pending, client):
    payment, fields = pending
    assert notify(client, fields, "/_stapleport/return/").status_code == 200
    for change in [
        {"sign": "a" * 32},
        {"sign": "á"},
        {"sign_type": "RSA"},
        {"type": "usdsp"},
        {"money": ["12.50", "12.50"]},
        {"extra": "1"},
    ]:
        assert notify(client, dict(fields, **change)).status_code == 400
    payment.refresh_from_db()
    assert payment.state == "pending"


def test_wrong_signed_terms(pending, client, monkeypatch):
    payment, fields = pending
    monkeypatch.setattr(Gateway, "_post", lambda *args: pytest.fail("Unexpected query"))
    for change in [
        {"pid": "154"},
        {"trade_no": "d" * 32},
        {"type": "usdsp"},
        {"money": "12.51"},
        {"money": "12.500"},
        {"trade_status": "WAIT"},
        {"out_trade_no": fields["out_trade_no"][:-2] + "zz"},
    ]:
        updated = dict(fields, **change)
        updated["sign"] = sign(updated, gateway().key)
        assert notify(client, updated).status_code == 400
    payment.refresh_from_db()
    assert payment.state == "pending"


def test_query_mismatch(pending, client, monkeypatch):
    payment, fields = pending
    data = dict(
        fields,
        pid=153,
        currency="USDT",
        network="bsc",
        status=1,
        collect_status="paid",
    )
    for change in [
        {"pid": 0},
        {"trade_no": "a" * 32},
        {"out_trade_no": "other"},
        {"network": "sp-testnet"},
        {"currency": "USDSP"},
        {"type": "usdsp"},
        {"status": 0},
        {"status": True},
        {"collect_status": "test_paid"},
        {"money": "12.49"},
        {"money": 12.5},
    ]:
        monkeypatch.setattr(Gateway, "_post", lambda *args, change=change: dict(data, **change))
        assert notify(client, fields).status_code == 400
    payment.refresh_from_db()
    assert payment.state == "pending"


def test_retry(setup, monkeypatch):
    provider, payment = setup
    attempts = []

    def broken(self, path, fields):
        attempts.append(fields["out_trade_no"])
        raise GatewayError()

    monkeypatch.setattr(Gateway, "_post", broken)
    for _ in range(2):
        with pytest.raises(PaymentException):
            provider.execute_payment(None, payment)
    assert len(attempts) == 2 and attempts[0] == attempts[1]


@pytest.mark.parametrize("network", ["bsc", "sp-testnet"])
@pytest.mark.parametrize("currency", ["USD", "EUR"])
def test_real_gateway(setup, monkeypatch, client, network, currency):
    if "EPAY_DIR" not in os.environ:
        pytest.skip("Set EPAY_DIR to the extracted Stapleport_EPay directory")
    provider, payment = setup
    monkeypatch.setenv("PRETIX_STAPLEPORT_NETWORK", network)
    if network == "sp-testnet":
        for model in [provider.event, payment.order]:
            model.testmode = True
            model.save(update_fields=["testmode"])
    provider.event.currency = currency
    provider.event.save(update_fields=["currency"])
    port = 17371
    with subprocess.Popen(
        ["node", str(Path(__file__).with_name("gateway.mjs"))],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as process:
        try:
            assert process.stdout.readline().strip() == "ready"
            monkeypatch.setattr(
                Gateway, "_connection", lambda self: HTTPConnection("127.0.0.1", port, timeout=5)
            )
            order = payment.order
            url_path = f"/arts/show/order/{order.code}/{order.secret}/pay/{payment.pk}/complete"
            redirect = client.get(url_path, secure=True, HTTP_HOST="example.com")
            assert redirect.status_code == 302
            url = redirect.url
            assert url.startswith("https://pay.example.com/pay/")
            payment.refresh_from_db()
            assert url in provider.payment_pending_render(None, payment)
            assert provider.execute_payment(None, payment) == url
            check = checkout_fields(payment.info_data)
            assert probe(client, check).content == b"payable"
            process.stdin.write("tick\n")
            process.stdin.flush()
            callback = json.loads(process.stdout.readline())
            info = payment.info_data
            expected = "14.66" if currency == "EUR" else "12.50"
            assert info["amount"] == "12.50" and info["currency"] == currency
            assert info["usd"] == expected
            result = gateway().query(info["reference"], info["trade"], Decimal(expected))
            if network == "bsc":
                assert result["status"] == 1
                fields = dict(parse_qsl(urlsplit(callback).query))
                assert fields["money"] == expected
                if currency == "EUR":
                    wrong = dict(fields, money="12.50")
                    wrong["sign"] = sign(wrong, gateway().key)
                    assert notify(client, wrong).status_code == 400
                    Event.objects.filter(pk=provider.event.pk).update(currency="USD")
                    assert notify(client, fields).status_code == 400
                    Event.objects.filter(pk=provider.event.pk).update(currency="EUR")
                assert notify(client, fields, "/_stapleport/return/").status_code == 200
                payment.refresh_from_db()
                assert payment.state == "pending"
                for _ in range(2):
                    response = notify(client, fields)
                    assert (response.status_code, response.content) == (200, b"success")
                payment.refresh_from_db()
                payment.order.refresh_from_db()
                assert payment.state == "confirmed"
                assert payment.order.status == Order.STATUS_PAID
                assert probe(client, check).content == b"blocked"
            else:
                assert callback is None
                assert result["collect_status"] == "test_paid" and result["status"] == 0
                with pytest.raises(GatewayError):
                    gateway().check_paid(info["reference"], info["trade"], Decimal(expected))
                payment.refresh_from_db()
                assert payment.state == "pending"
        finally:
            process.terminate()


def test_changed_or_expired(pending, client, monkeypatch):
    payment, fields = pending
    monkeypatch.setattr(Gateway, "_post", lambda *args: pytest.fail("Unexpected query"))
    for change in [
        {"total": Decimal("12.51")},
        {"total": Decimal("12.50"), "testmode": True},
        {"testmode": False, "expires": now() - timedelta(seconds=5)},
    ]:
        Order.objects.filter(pk=payment.order_id).update(**change)
        assert notify(client, fields).status_code == 400
    payment.refresh_from_db()
    assert payment.state == "pending"


def test_unsafe_url(setup, monkeypatch):
    provider, payment = setup
    monkeypatch.setattr(
        Gateway,
        "_post",
        lambda *args: {
            "trade_no": "1" * 32,
            "payurl": "https://pay.example.com.evil.example/pay/" + "f" * 32,
        },
    )
    with pytest.raises(PaymentException):
        provider.execute_payment(None, payment)


def test_reject_http_and_test_mode(pending, client, monkeypatch):
    payment, fields = pending
    monkeypatch.setattr(Gateway, "_post", lambda *args: pytest.fail("Unexpected query"))
    assert notify(client, fields, secure=False).content != b"success"
    monkeypatch.setenv("PRETIX_STAPLEPORT_NETWORK", "sp-testnet")
    assert notify(client, fields).status_code == 400
    payment.refresh_from_db()
    assert payment.state == "pending"


def utc_date(offset=0):
    return (datetime.now(timezone.utc).date() + timedelta(days=offset)).isoformat()


def test_locked_quote(setup, monkeypatch):
    provider, payment = setup
    provider.event.currency = "EUR"
    provider.event.save(update_fields=["currency"])
    attempts = []
    rates = iter(["1.1723"])

    def exchange(self, path, payload=None):
        assert path == "/fx/eur" and payload is None
        return {"currency": "EUR", "usd": next(rates), "date": utc_date()}

    def broken(self, path, fields):
        attempts.append(fields)
        raise GatewayError()

    monkeypatch.setattr(Gateway, "_request", exchange)
    monkeypatch.setattr(Gateway, "_post", broken)
    for _ in range(2):
        with pytest.raises(PaymentException):
            provider.execute_payment(None, payment)
    payment.refresh_from_db()
    info = payment.info_data
    assert attempts[0]["money"] == "14.66"
    assert attempts[1] == {"act": "order", "pid": "153", "out_trade_no": info["reference"]}
    assert (info["currency"], info["amount"], info["usd"]) == ("EUR", "12.50", "14.66")
    assert (info["usd_per_eur"], info["rate_date"]) == ("1.1723", utc_date())
    OrderPayment.objects.filter(pk=payment.pk).update(info=json.dumps(dict(info, usd="14.65")))
    with pytest.raises(PaymentException):
        provider.execute_payment(None, payment)
    assert len(attempts) == 2


def test_invalid_fx(setup, monkeypatch):
    provider, payment = setup
    provider.event.currency = "EUR"
    provider.event.save(update_fields=["currency"])

    class Unavailable:
        def request(self, method, path):
            raise TimeoutError()

        def close(self):
            pass

    monkeypatch.setattr(Gateway, "_connection", lambda self: Unavailable())
    monkeypatch.setattr(Gateway, "_post", lambda *args: pytest.fail("Unexpected creation"))
    with pytest.raises(PaymentException):
        provider.execute_payment(None, payment)

    for change in [
        {"usd": 1.1723},
        {"usd": "0"},
        {"usd": "NaN"},
        {"usd": "1e0"},
        {"usd": "-1"},
        {"currency": "USD"},
        {"date": "2026-02-31"},
        {"date": utc_date(-5)},
        {"date": utc_date(1)},
        {"date": None},
    ]:
        rate = dict({"usd": "1.1723", "currency": "EUR", "date": utc_date()}, **change)
        monkeypatch.setattr(Gateway, "_request", lambda *args, rate=rate: rate)
        with pytest.raises(PaymentException):
            provider.execute_payment(None, payment)
    payment.refresh_from_db()
    assert not payment.info_data



def old_quote(provider, payment):
    from pretix_stapleport.payment import snapshot
    provider.event.currency = "EUR"
    provider.event.save(update_fields=["currency"])
    payment.order.event = provider.event
    info = snapshot(gateway(), payment, f"ptx-{payment.pk}-" + "a" * 32,
                    {"usd_per_eur": "1.1723", "rate_date": utc_date(-8)})
    payment.info_data = info
    payment.save(update_fields=["info"])
    return info


def test_unknown_issuance_recovery(setup, monkeypatch):
    provider, payment = setup
    info = old_quote(provider, payment)
    trade = "a" * 32
    link = "https://pay.example.com/pay/" + "b" * 32
    response = dict(out_trade_no=info["reference"], trade_no=trade, name="pretix tickets", type="usdt",
                    money="14.66", network="bsc", currency="USDT", pid=153, status=0,
                    collect_status="pending", param="")
    seen = []

    def request(self, path, fields):
        seen.append(path)
        assert fields["out_trade_no"] == info["reference"]
        if path == "/api.php":
            assert "trade_no" not in fields
            return response
        assert path == "/mapi.php" and fields["money"] == "14.66"
        return {"trade_no": trade, "payurl": link}

    monkeypatch.setattr(Gateway, "_post", request)
    monkeypatch.setattr(Gateway, "eur_rate", lambda self: pytest.fail("Issued quote must never change"))
    for status in ["confirming", "paid", "test_paid", "expired", "review", "creating"]:
        response["collect_status"] = status
        with pytest.raises(PaymentException):
            provider.execute_payment(None, payment)
    assert set(seen) == {"/api.php"}
    response["collect_status"] = "pending"
    assert provider.execute_payment(None, payment) == link
    assert seen[-2:] == ["/api.php", "/mapi.php"]
    payment.refresh_from_db()
    assert payment.info_data == dict(info, trade=trade, payurl=link)
    assert provider.execute_payment(None, payment) == link


def test_requote_only_after_authenticated_absence(setup, monkeypatch):
    provider, payment = setup
    info = old_quote(provider, payment)
    calls = []
    origin = gateway().origin
    missing = dict(code=-1, msg="Order not found", collect_status="not_found", out_trade_no=info["reference"], pid=153)
    result = missing
    status = 400

    class Connection:
        def request(self, method, path, payload=None, headers=None):
            self.path = path
            calls.append(path)
            if path == "/api.php":
                values = dict(parse_qsl(payload))
                assert values["sign"] == sign(values, gateway().key)
                assert values["out_trade_no"] == info["reference"]
                assert "trade_no" not in values
            elif path == "/mapi.php":
                assert dict(parse_qsl(payload))["money"] == "15.00"

        def getresponse(self):
            self.status = status if self.path == "/api.php" else 200
            return self

        def read(self, limit):
            data = {"/api.php": result, "/fx/eur": {"currency": "EUR", "date": utc_date(), "usd": "1.2"},
                    "/mapi.php": {"code": 1, "trade_no": "c" * 32, "payurl": origin + "/pay/" + "d" * 32}}
            return json.dumps(data[self.path]).encode()

        def close(self):
            pass

    monkeypatch.setattr(Gateway, "_connection", lambda self: Connection())
    for status, result in [(400, dict(missing, pid=154)), (400, dict(missing, out_trade_no="x")),
                           (400, dict(missing, collect_status="creating")), (400, {"code": -1}),
                           (503, missing), (200, missing)]:
        with pytest.raises(PaymentException):
            provider.execute_payment(None, payment)
    assert set(calls) == {"/api.php"}
    payment.refresh_from_db()
    assert payment.info_data == info
    status, result = 400, missing
    with pytest.raises(PaymentException, match="15.00 USDT"):
        provider.execute_payment(None, payment)
    payment.refresh_from_db()
    assert calls[-2:] == ["/api.php", "/fx/eur"]
    assert payment.info_data["reference"] == info["reference"]
    assert payment.info_data["usd"] == "15.00"
    assert provider.execute_payment(None, payment) == origin + "/pay/" + "d" * 32
    assert calls[-2:] == ["/api.php", "/mapi.php"]
