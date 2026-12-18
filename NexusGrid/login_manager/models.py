from django.contrib.auth.models import AbstractUser
from django.db import models


class Role(models.TextChoices):
    """The three working roles plus "No Roles" (an account with no access yet)."""
    ADMINISTRATOR = 'Administrator', 'Administrator'
    LAB_INCHARGE = 'Lab Incharge', 'Lab Incharge'
    LAB_ASSISTANT = 'Lab Assistant', 'Lab Assistant'
    NO_ROLES = 'No Roles', 'No Roles'


class User(AbstractUser):
    # Remove unused fields
    first_name = None
    last_name = None

    # Keep email and ensure uniqueness
    email = models.EmailField(unique=True)

    role = models.CharField(
        max_length=20,
        default=Role.NO_ROLES,
        choices=Role.choices,
        db_index=True,
    )
    # Lab Assistants only; administrators can always run actions.
    # db_default keeps servers that run older code able to create accounts.
    can_run_actions = models.BooleanField(default=False, db_default=False)

    class Meta:
        ordering = ['username']

    def __str__(self):
        return self.username
