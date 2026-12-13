from django.db import models
from django.utils import timezone
from login_manager.models import User
from system_layout.models import System

class FaultReport(models.Model):
    STATUS_CHOICES = [
        ('unaddressed', 'Unaddressed'),
        ('in-progress', 'In Progress'),
        ('scheduled', 'Scheduled'),
        ('resolved', 'Resolved'),
        ('ignored', 'Ignored'),
    ]
    FAULT_CHOICES = [
        ('Hardware', 'Hardware'),
        ('Software', 'Software'),
        ('Network', 'Network'),
    ]
    RISK_FACTOR_CHOICES = [
        (1, 'Least severe'),
        (2, 'Low severity'),
        (3, 'Moderate severity'),
        (4, 'High severity'),
        (5, 'Critical severity'),
    ]

    fault_id = models.AutoField(primary_key=True)
    system_name = models.ForeignKey(System, on_delete=models.CASCADE)
    reported_by = models.ForeignKey(User, on_delete=models.CASCADE, related_name='fault_reports')
    fault_type = models.CharField(max_length=20, choices=FAULT_CHOICES)
    risk_factor = models.PositiveSmallIntegerField(choices=RISK_FACTOR_CHOICES, default=1)
    description = models.TextField()
    status = models.CharField(max_length=30, choices=STATUS_CHOICES, default='unaddressed')
    reported_at = models.DateTimeField(auto_now_add=True)

    # Resolution fields — populated when status becomes 'resolved'
    resolution_summary = models.TextField(blank=True, default='')
    resolved_by = models.ForeignKey(
        User, on_delete=models.SET_NULL,
        null=True, blank=True, related_name='+',
    )
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-reported_at']
        indexes = [
            models.Index(fields=['status']),
            models.Index(fields=['reported_at']),
            models.Index(fields=['system_name']),
        ]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(risk_factor__gte=1) & models.Q(risk_factor__lte=5),
                name='fault_risk_factor_range',
            ),
        ]

    def __str__(self):
        return f"Fault {self.fault_id} - {self.system_name}"


class ResolutionFeedback(models.Model):
    """The reporting Lab Incharge's rating of how a fault was fixed.

    One per fault. ``staff`` is the assistant who resolved it when the rating
    was given, so the rating stays with them even if the fault is reopened.
    A complaint is a rating flagged as unsatisfactory, with a reason.
    """
    fault = models.OneToOneField(FaultReport, on_delete=models.CASCADE, related_name='feedback')
    staff = models.ForeignKey(User, on_delete=models.CASCADE, related_name='resolution_feedback')
    rated_by = models.ForeignKey(User, on_delete=models.CASCADE, related_name='+')
    rating = models.PositiveSmallIntegerField()
    comment = models.TextField(blank=True, default='')
    is_complaint = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        indexes = [models.Index(fields=['staff', 'created_at'])]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(rating__gte=1) & models.Q(rating__lte=5),
                name='feedback_rating_range',
            ),
        ]

    def __str__(self):
        return f"Feedback on fault {self.fault_id}: {self.rating}/5"
