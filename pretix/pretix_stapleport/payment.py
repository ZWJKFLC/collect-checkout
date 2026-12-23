import os
import secrets
from decimal import Decimal

from django.core.exceptions import ValidationError
from django.db import transaction
from django.utils.html import format_html
from django.utils.timezone import now
from pretix.base.models import Order, OrderPayment
from pretix.base.payment import BasePaymentProvider, PaymentException
from pretix.helpers.urls import mainreverse_absolute

from .epay import Gateway, GatewayError, fresh, matches, money, quote, require


def gateway():
    return Gateway(
        os.getenv("PRETIX_STAPLEPORT_ORIGIN", ""),
        os.getenv("PRETIX_STAPLEPORT_PID", ""),
        os.getenv("PRETIX_STAPLEPORT_KEY", ""),
        os.getenv("PRETIX_STAPLEPORT_NETWORK", "sp-testnet"),
        mainreverse_absolute("plugins:pretix_stapleport:notify"),
        mainreverse_absolute("plugins:pretix_stapleport:return"),
    )


def check_event(event, client):
    require(event.currency in {"USD", "EUR"} and event.testmode == (client.network == "sp-testnet"))
    require("pretix_stapleport" in event.get_plugins())


def check_order(payment, client):
    order = payment.order
    check_event(order.event, client)
    require(payment.provider == CollectProvider.identifier)
    require(order.testmode == order.event.testmode)
    require(order.status == Order.STATUS_PENDING and order.expires > now())
    require(order.pending_sum == payment.amount)
    require(not order.payment_term_last or order.payment_term_last > now())


def snapshot(client, payment, reference, rate):
    return {
        "reference": reference,
        "origin": client.origin,
        "pid": client.pid,
        "network": client.network,
        "amount": money(payment.amount),
        **quote(payment.amount, payment.order.event.currency, rate),
        "currency": payment.order.event.currency,
        "event": payment.order.event_id,
        "order": payment.order_id,
    }


def lock_payment(pk):
    return (
        OrderPayment.objects.select_related("order", "order__event")
        .select_for_update(of=("self", "order"))
        .get(
            pk=pk,
            provider=CollectProvider.identifier,
        )
    )


def issue(payment, client):
    recovered = None
    changed = False
    with transaction.atomic():
        record = lock_payment(payment.pk)
        check_order(record, client)
        require(record.state in {OrderPayment.PAYMENT_STATE_CREATED, OrderPayment.PAYMENT_STATE_PENDING})
        info = record.info_data
        new = not info
        if new:
            require(record.state == OrderPayment.PAYMENT_STATE_CREATED)
            rate = client.eur_rate() if record.order.event.currency == "EUR" else None
            info = snapshot(client, record, f"ptx-{record.pk}-{secrets.token_hex(16)}", rate)
            require(fresh(info))
            record.info_data = info
            record.save(update_fields=["info"])
        require(isinstance(info.get("reference"), str))
        expected = snapshot(client, record, info["reference"], info)
        if record.state == OrderPayment.PAYMENT_STATE_PENDING:
            require(all(info.get(k) == v for k, v in expected.items()))
            return client.checkout_url(info.get("payurl"))
        require(info == expected)
        if not new:
            found = client.query(info["reference"], None, Decimal(info["usd"]))
            if found is not None:
                recovered = found["trade_no"]
            elif not fresh(info):
                expected = snapshot(client, record, info["reference"], client.eur_rate())
                require(fresh(expected))
                record.info_data = expected
                record.save(update_fields=["info"])
                changed = True

    if changed:
        raise PaymentException(
            f'The previous quote expired. The new amount is {expected["usd"]} {client.asset.upper()} '
            f'for {expected["amount"]} EUR. Check the new amount before starting payment again.'
        )
    require(recovered or fresh(expected))
    trade, url = client.create(expected["reference"], Decimal(expected["usd"]))
    require(not recovered or trade == recovered)
    complete = dict(expected, trade=trade, payurl=url)
    with transaction.atomic():
        record = lock_payment(payment.pk)
        check_order(record, client)
        require(snapshot(client, record, expected["reference"], expected) == expected)
        if record.state == OrderPayment.PAYMENT_STATE_PENDING:
            require(record.info_data == complete)
        else:
            require(record.state == OrderPayment.PAYMENT_STATE_CREATED and record.info_data == expected)
            record.state = OrderPayment.PAYMENT_STATE_PENDING
            record.info_data = complete
            record.save(update_fields=["info", "state"])
        payment.state = record.state
        payment.info = record.info
    return url


class CollectProvider(BasePaymentProvider):
    identifier = "stapleport"
    verbose_name = "Stapleport Collect"
    test_mode_message = "Use test USDSP on Stapleport Testnet (78756). Test payments never release tickets."

    @property
    def public_name(self):
        if self.event.testmode:
            return "Stapleport Collect · Test USDSP on Stapleport Testnet (78756)"
        return "Stapleport Collect · USDT on BNB Smart Chain (BSC 56)"

    @property
    def is_enabled(self):
        if not super().is_enabled:
            return False
        try:
            check_event(self.event, gateway())
        except GatewayError:
            return False
        return True

    def settings_form_clean(self, cleaned_data):
        if cleaned_data.get(self.settings.get_prefix() + "_enabled"):
            try:
                check_event(self.event, gateway())
            except GatewayError:
                raise ValidationError(
                    "Check the USD or EUR event, test mode, HTTPS site URL and PRETIX_STAPLEPORT settings."
                ) from None
        return super().settings_form_clean(cleaned_data)

    def settings_content_render(self, request):
        return format_html(
            "<p>Use a dedicated Collect EPay gateway. USD at 1:1 or EUR converted to USD at checkout. Handle refunds manually.</p>"
            "<p>Notification URL <code>{}</code><br>Return URL <code>{}</code></p>",
            mainreverse_absolute("plugins:pretix_stapleport:notify"),
            mainreverse_absolute("plugins:pretix_stapleport:return"),
        )

    def payment_is_valid_session(self, request):
        return self.is_enabled

    def checkout_confirm_render(self, request, order=None, info_data=None):
        conversion = (
            "EUR converts to USD at checkout, rounded up to the next cent when necessary. "
            if self.event.currency == "EUR"
            else ""
        )
        if self.event.testmode:
            return conversion + self.test_mode_message
        return conversion + (
            "Pay 1 USDT per USD on BNB Smart Chain (56). Keep BNB for gas. "
            "If your wallet shows a warning, stop and verify with the organizer. Refunds are manual."
        )

    def payment_form_render(self, request, total, order=None):
        return self.checkout_confirm_render(request)

    def execute_payment(self, request, payment):
        try:
            require(self.is_enabled and payment.order.event_id == self.event.pk)
            return issue(payment, gateway())
        except (GatewayError, OrderPayment.DoesNotExist):
            raise PaymentException(
                "Cannot open this checkout. If you sent funds, contact the organizer before retrying."
            ) from None

    def payment_pending_render(self, request, payment):
        info = payment.info_data
        try:
            require(self.is_enabled and info.get("reference"))
            client = gateway()
            matches(info, snapshot(client, payment, info["reference"], info))
            check_order(payment, client)
            client.checkout_url(info.get("payurl"))
        except GatewayError:
            return "Contact the organizer to check the payment before sending funds."
        return format_html(
            '<p>{} {}</p><a href="{}" rel="noreferrer">View checkout</a>'
            "<p>If you already paid, wait for confirmation. Do not pay twice.</p>",
            info["usd"],
            self.public_name,
            info["payurl"],
        )

    def payment_control_render(self, request, payment):
        info = payment.info_data
        return format_html(
            "<p>Merchant order {}<br>Gateway trade {}<br>{} {} → {} USD<br>USD per EUR {} {}</p>",
            info.get("reference", ""),
            info.get("trade", ""),
            info.get("amount", ""),
            info.get("currency", ""),
            info.get("usd", ""),
            info.get("usd_per_eur", "n/a"),
            info.get("rate_date", ""),
        )
