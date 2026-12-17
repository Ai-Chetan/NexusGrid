from django.contrib import admin
from .models import EquipmentRequest, ResourceRequest

admin.site.register(ResourceRequest)
admin.site.register(EquipmentRequest)
