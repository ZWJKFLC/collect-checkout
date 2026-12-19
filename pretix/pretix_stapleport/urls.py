from django.urls import path

from . import views

urlpatterns = [
    path("_stapleport/notify/", views.notify, name="notify"),
    path("_stapleport/return/", views.receipt, name="return"),
]
