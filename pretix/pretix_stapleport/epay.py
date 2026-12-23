import hashlib
import hmac
import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import ROUND_CEILING, Decimal
from http.client import HTTPException, HTTPSConnection
from urllib.parse import urlencode


class GatewayError(Exception):
    pass


def require(condition):
    if not condition:
        raise GatewayError("Invalid gateway configuration, request or response.")


def money(amount):
    require(isinstance(amount, Decimal) and amount.is_finite() and 0 < amount < 10**12)
    value = f"{amount:.2f}"
    require(amount == Decimal(value))
    return value


def quote(amount, currency, rate):
    money(amount)
    if currency == "USD":
        return {"usd": money(amount)}
    require(currency == "EUR" and isinstance(rate, dict))
    value = rate.get("usd_per_eur")
    day = rate.get("rate_date")
    require(isinstance(value, str) and re.fullmatch(r"(?:0|[1-9][0-9]{0,2})(?:[.][0-9]{1,8})?", value))
    require(isinstance(day, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", day))
    try:
        date.fromisoformat(day)
    except ValueError:
        raise GatewayError("Invalid rate date.") from None
    converted = (amount * Decimal(value)).quantize(Decimal("0.01"), rounding=ROUND_CEILING)
    return {"usd": money(converted), "usd_per_eur": value, "rate_date": day}


def fresh(info):
    if info["currency"] == "USD":
        return True
    return 0 <= (datetime.now(timezone.utc).date() - date.fromisoformat(info["rate_date"])).days <= 4


def sign(fields, key):
    require(all(isinstance(v, str) and not re.search(r"[\x00-\x1f\x7f\ufffd&]", v) for v in fields.values()))
    message = "&".join(f"{k}={v}" for k, v in sorted(fields.items()) if v and k not in {"sign", "sign_type"})
    return hashlib.md5((message + key).encode()).hexdigest()


def matches(data, expected):
    require(isinstance(data, dict))
    for name, value in expected.items():
        require(type(data.get(name)) is type(value) and data[name] == value)


@dataclass(frozen=True)
class Gateway:
    origin: str
    pid: str
    key: str = field(repr=False)
    network: str
    notify: str
    back: str

    def __post_init__(self):
        domain = r"https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}"
        require(re.fullmatch(domain, self.origin))
        require(self.notify != self.back)
        for url in [self.notify, self.back]:
            require(re.fullmatch(domain + r"/[a-zA-Z0-9_./-]*", url))
        require(re.fullmatch(r"[1-9][0-9]{0,11}", self.pid))
        require(re.fullmatch(r"[!-~]{32,128}", self.key))
        require(self.network in {"bsc", "sp-testnet"})

    @property
    def asset(self):
        return "usdt" if self.network == "bsc" else "usdsp"

    def terms(self, reference, amount):
        require(re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", reference))
        return {
            "pid": self.pid,
            "out_trade_no": reference,
            "type": self.asset,
            "name": "pretix tickets",
            "money": money(amount),
            "notify_url": self.notify,
            "return_url": self.back,
        }

    def _connection(self):
        return HTTPSConnection(self.origin[8:], timeout=5)

    def _request(self, path, payload=None):
        conn = self._connection()
        try:
            if payload is None:
                conn.request("GET", path)
            else:
                conn.request("POST", path, payload, {"Content-Type": "application/x-www-form-urlencoded"})
            response = conn.getresponse()
            missing = response.status == 400 and path == "/api.php"
            require(response.status == 200 or missing)
            raw = response.read(16385)
            require(len(raw) <= 16384)
            result = json.loads(raw)
            if missing:
                matches(result, {"code": -1, "collect_status": "not_found"})
            else:
                require(isinstance(result, dict) and result.get("collect_status") != "not_found")
        except (OSError, HTTPException, ValueError, RecursionError):
            raise GatewayError("Gateway unavailable.") from None
        finally:
            conn.close()
        return result

    def eur_rate(self):
        result = self._request("/fx/eur")
        matches(result, {"currency": "EUR"})
        return {"usd_per_eur": result.get("usd"), "rate_date": result.get("date")}

    def _post(self, path, fields):
        payload = urlencode(dict(fields, sign_type="MD5", sign=sign(fields, self.key)))
        result = self._request(path, payload)
        if path == "/api.php" and "trade_no" not in fields and result.get("collect_status") == "not_found":
            matches(result, {"code": -1, "pid": int(self.pid), "out_trade_no": fields["out_trade_no"]})
            return None
        matches(result, {"code": 1})
        return result

    def create(self, reference, amount):
        data = self._post("/mapi.php", dict(self.terms(reference, amount), clientip="127.0.0.1"))
        trade = data.get("trade_no")
        url = data.get("payurl")
        require(isinstance(trade, str) and re.fullmatch(r"[a-f0-9]{32}", trade))
        return trade, self.checkout_url(url)

    def checkout_url(self, url):
        require(isinstance(url, str) and re.fullmatch(re.escape(self.origin) + r"/pay/[a-f0-9]{32}", url))
        return url

    def query(self, reference, trade, amount):
        fields = {"act": "order", "pid": self.pid, "out_trade_no": reference}
        if trade is not None:
            fields["trade_no"] = trade
        data = self._post("/api.php", fields)
        if trade is None:
            if data is None:
                return None
            trade = data.get("trade_no")
            require(isinstance(trade, str) and re.fullmatch(r"[a-f0-9]{32}", trade))
            matches(data, {"status": 0, "collect_status": "pending", "param": ""})
        matches(
            data,
            {
                "out_trade_no": reference,
                "trade_no": trade,
                "pid": int(self.pid),
                "type": self.asset,
                "currency": self.asset.upper(),
                "network": self.network,
                "money": money(amount),
                "name": "pretix tickets",
            },
        )
        return data

    def verify(self, fields, *, checkout=False):
        require(checkout or self.network == "bsc")
        expected = {
            "pid": self.pid,
            "type": self.asset,
            "sign_type": "MD5",
            "trade_status": "CHECKOUT" if checkout else "TRADE_SUCCESS",
        }
        if not checkout:
            expected["name"] = "pretix tickets"
        require(set(fields) == set(expected) | {"out_trade_no", "trade_no", "money", "sign"})
        matches(fields, expected)
        require(re.fullmatch(r"[a-f0-9]{32}", fields["sign"]))
        require(hmac.compare_digest(fields["sign"], sign(fields, self.key)))

    def check_paid(self, reference, trade, amount):
        require(self.network == "bsc")
        matches(self.query(reference, trade, amount), {"status": 1, "collect_status": "paid"})
