from django.db import models
from login_manager.models import User
from system_layout.models import System

class ResourceRequest(models.Model):
    """Something a lab machine needs.

    A Lab Incharge's request goes to the lab's assistant, who supplies it or
    forwards it. Once ``forwarded_at`` is set the decision is the
    administrators'. An assistant's own request is forwarded from the start.
    """
    STATUS_CHOICES = [
        ('Pending', 'Pending'),
        ('Fulfilled', 'Fulfilled'),
        ('Denied', 'Denied'),
    ]

    resource_id = models.AutoField(primary_key=True)
    system_name = models.ForeignKey(System, on_delete=models.CASCADE)
    requested_by = models.ForeignKey(User, on_delete=models.CASCADE, related_name='resource_requests')
    resource_name = models.TextField()
    description = models.TextField()
    quantity = models.PositiveIntegerField(default=1)
    # Unit cost in the local currency: the requester's approximation until it is fulfilled, then the final cost.
    cost = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(max_length=30, choices=STATUS_CHOICES, default='Pending')
    requested_at = models.DateTimeField(auto_now_add=True)

    # Set when the decision is with the administrators.
    forwarded_at = models.DateTimeField(null=True, blank=True)
    forwarded_by = models.ForeignKey(
        User, on_delete=models.SET_NULL,
        null=True, blank=True, related_name='+',
    )
    forward_note = models.TextField(blank=True, default='')

    # Provision fields — populated when status becomes 'Fulfilled'
    provision_summary = models.TextField(blank=True, default='')
    provided_by = models.ForeignKey(
        User, on_delete=models.SET_NULL,
        null=True, blank=True, related_name='+',
    )
    provided_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f"Resource {self.resource_id} - {self.system_name}"

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(quantity__gte=1),
                name='resource_quantity_min_1',
            ),
            models.CheckConstraint(
                condition=models.Q(cost__isnull=True) | models.Q(cost__gte=0),
                name='resource_cost_non_negative',
            ),
        ]


class EquipmentRequest(models.Model):
    """A desktop, laptop or component a staff member wants for official use.

    Not tied to a lab machine. Administrators collect these, submit them to
    the management as one list and record the outcome.
    """
    CATEGORY_CHOICES = [
        ('Laptop', 'Laptop'),
        ('Desktop', 'Desktop'),
        ('Component', 'Component'),
        ('Other', 'Other'),
    ]
    STATUS_CHOICES = [
        ('Pending', 'Pending'),
        ('Submitted', 'Sent to management'),
        ('Approved', 'Approved'),
        ('Rejected', 'Rejected'),
        ('Issued', 'Issued'),
    ]

    requested_by = models.ForeignKey(User, on_delete=models.CASCADE, related_name='equipment_requests')
    category = models.CharField(max_length=20, choices=CATEGORY_CHOICES)
    # What exactly; may be blank for a plain laptop or desktop.
    item_name = models.CharField(max_length=200, blank=True, default='')
    quantity = models.PositiveIntegerField(default=1)
    # Unit cost: the requester's approximation until it is issued, then the final cost.
    cost = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    reason = models.TextField()
    job_domain = models.CharField(max_length=200)
    job_details = models.TextField(blank=True, default='')
    configuration = models.TextField(blank=True, default='')
    brand = models.CharField(max_length=200, blank=True, default='')
    reference_url = models.URLField(max_length=500, blank=True, default='')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Pending')
    requested_at = models.DateTimeField(auto_now_add=True)

    # The last status change: who, when and what they told the requester.
    admin_note = models.TextField(blank=True, default='')
    updated_by = models.ForeignKey(
        User, on_delete=models.SET_NULL,
        null=True, blank=True, related_name='+',
    )
    status_changed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-requested_at']
        indexes = [models.Index(fields=['status', 'requested_at'])]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(quantity__gte=1),
                name='equipment_quantity_min_1',
            ),
            models.CheckConstraint(
                condition=models.Q(cost__gte=0),
                name='equipment_cost_non_negative',
            ),
        ]

    @property
    def title(self):
        return self.item_name or self.category

    def __str__(self):
        return f"Equipment {self.pk} - {self.title}"
