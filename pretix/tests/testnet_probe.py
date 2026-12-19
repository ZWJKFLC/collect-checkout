import json
import os
import secrets
import sys
from decimal import Decimal
from http.client import HTTPConnection
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from pretix_stapleport.epay import Gateway, require


class LoopbackGateway(Gateway):
    def _connection(self):
        return HTTPConnection("127.0.0.1", int(os.environ["EPAY_PORT"]), timeout=45)


def main():
    env = os.environ
    require(env["EPAY_NETWORK"] == "sp-testnet")
    gateway = LoopbackGateway(
        env["EPAY_ORIGIN"],
        env["EPAY_PID"],
        env["EPAY_KEY"],
        env["EPAY_NETWORK"],
        env["EPAY_NOTIFY_URL"],
        env["EPAY_RETURN_URL"],
    )
    amount = Decimal(sys.argv[1])
    reference = sys.argv[2] if len(sys.argv) > 2 else "pretix-test-" + secrets.token_hex(12)
    trade, _ = gateway.create(reference, amount)
    result = gateway.query(reference, trade, amount)
    require(result["status"] == 0)
    print(
        json.dumps(
            {
                key: result[key]
                for key in (
                    "out_trade_no",
                    "trade_no",
                    "network",
                    "money",
                    "currency",
                    "status",
                    "collect_status",
                )
            }
        )
    )


if __name__ == "__main__":
    main()
