import re
from decimal import Decimal

from django.db import transaction
from django.http import HttpResponse
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_GET
from django_scopes import scopes_disabled
from pretix.base.models import OrderPayment

from .epay import GatewayError, matches, require
from .payment import check_order, gateway, lock_payment, snapshot


def response(message, status=200):
    return HttpResponse(
        message, status=status, content_type="text/plain", headers={"Referrer-Policy": "no-referrer"}
    )


@never_cache
@require_GET
def receipt(request):
    return response("Check your pretix order page for payment status. If you sent funds, do not pay again.")


@never_cache
@require_GET
@scopes_disabled()
def notify(request):
    try:
        require(request.is_secure())
        client = gateway()
        require(all(len(values) == 1 for _, values in request.GET.lists()))
        fields = request.GET.dict()
        client.verify(fields)
        ref = fields["out_trade_no"]
        found = re.fullmatch(r"ptx-([1-9][0-9]{0,17})-[a-f0-9]{32}", ref)
        require(found)
        pk = int(found[1])
        trade = fields["trade_no"]
        require(re.fullmatch(r"[a-f0-9]{32}", trade))
        with transaction.atomic():
            payment = lock_payment(pk)
            require(not payment.order.testmode and not payment.order.event.testmode)
            info = payment.info_data
            matches(info, dict(snapshot(client, payment, ref, info), trade=trade))
            matches(fields, {"money": info["usd"]})
            if payment.state in {OrderPayment.PAYMENT_STATE_CONFIRMED, OrderPayment.PAYMENT_STATE_REFUNDED}:
                return response("success")
            require(payment.state == OrderPayment.PAYMENT_STATE_PENDING)
            check_order(payment, client)
            client.check_paid(ref, trade, Decimal(info["usd"]))
            check_order(payment, client)
            payment.confirm()
        return response("success")
    except (GatewayError, OrderPayment.DoesNotExist):
        return response("fail", 400)
