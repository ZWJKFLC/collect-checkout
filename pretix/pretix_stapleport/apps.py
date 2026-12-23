from pretix.base.plugins import PLUGIN_LEVEL_EVENT, PluginConfig


class CollectApp(PluginConfig):
    name = "pretix_stapleport"
    verbose_name = "Stapleport Collect"

    class PretixPluginMeta:
        name = "Stapleport Collect"
        author = "Stapleport"
        version = "0.1.1"
        category = "PAYMENT"
        level = PLUGIN_LEVEL_EVENT
        experimental = True
        description = "Unofficial provider for USD and EUR events accepting USDT on BSC."
        compatibility = "pretix>=2026.10.2,<2027"

    def ready(self):
        import importlib

        importlib.import_module(".signals", __package__)
