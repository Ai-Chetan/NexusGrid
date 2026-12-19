"""Create layout subtrees in bulk, with the Lab/System rows each node needs.

Used by single-item create, quick build and paste. A tree of N nodes costs a
fixed number of queries per *level* (not per node), inside one transaction.
"""
from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from monitoring.models import SystemCurrent
from system_layout.models import ALLOWED_CHILDREN, SYSTEM_TYPES, Lab, LayoutItem, System

MAX_BULK_NODES = 2000
NAME_MAX = LayoutItem._meta.get_field('name').max_length


class TreeError(ValueError):
    """Raised when a submitted tree is invalid; message is safe to show."""


def host_key(name) -> str:
    return str(name or '').strip().lower()


def host_name_clash(new_names, scope, keep_out_ids=()) -> str | None:
    """Why these device names cannot be used, or None.

    A device name is the computer's host name, and telemetry, remote actions and agent tokens
    are matched on it ignoring letter case, so two devices may never share one in any case.
    ``new_names`` are the names being given; ``keep_out_ids`` are System ids whose current
    name is being replaced in the same change (a swap of two names is allowed).
    """
    seen = {}
    for name in new_names:
        key = host_key(name)
        if key in seen:
            return f'Two devices cannot both be named "{name}".'
        seen[key] = name
    if not seen:
        return None
    taken = (System.objects.exclude(id__in=list(keep_out_ids))
             .filter(host_name__iregex=r'^\s*(' + '|'.join(_re_escape(k) for k in seen) + r')\s*$')
             .select_related('lab').first())
    if taken is None:
        return None
    where = f' in {taken.lab.lab_name}' if scope.is_admin and taken.lab_id else ''
    return f'A device named "{taken.host_name}" already exists{where}. Device names must be unique (letter case does not count).'


def _re_escape(text):
    import re
    return re.escape(text)


def _int(value, default=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def validate_tree(parent, nodes, scope) -> int:
    """Check names, hierarchy rules and the user's scope. Returns node count."""
    count = 0

    def walk(parent_type, parent_obj, items, depth):
        nonlocal count
        if not isinstance(items, list):
            raise TreeError('items must be a list.')
        allowed = ALLOWED_CHILDREN.get(parent_type, ())
        for node in items:
            if not isinstance(node, dict):
                raise TreeError('Each item must be an object.')
            count += 1
            if count > MAX_BULK_NODES:
                raise TreeError(f'At most {MAX_BULK_NODES} items can be created at once.')
            name = str(node.get('name') or '').strip()
            item_type = node.get('item_type')
            if not name:
                raise TreeError('Every item needs a name.')
            if len(name) > NAME_MAX:
                raise TreeError(f'"{name[:20]}…" is longer than {NAME_MAX} characters.')
            if item_type not in allowed:
                where = f'a {parent_type}' if parent_type else 'the top level'
                raise TreeError(f"'{item_type}' is not allowed inside {where}.")
            # Scope applies to the direct parent of each new node. Only the top
            # level can reference an existing parent; deeper nodes hang off new
            # nodes, which only admins can create (assistants create devices,
            # and devices have no children).
            if depth == 0 and not scope.can_create_under(parent_obj, item_type):
                raise PermissionError
            if depth > 0 and not scope.is_admin:
                raise PermissionError
            walk(item_type, None, node.get('children') or [], depth + 1)

    walk(parent.item_type if parent else None, parent, nodes, 0)
    if count == 0:
        raise TreeError('Nothing to create.')
    device_names = []

    def collect(items):
        for node in items:
            if node.get('item_type') in SYSTEM_TYPES:
                device_names.append(str(node.get('name') or '').strip())
            collect(node.get('children') or [])
    collect(nodes)
    clash = host_name_clash(device_names, scope)
    if clash:
        raise TreeError(clash)
    return count


@transaction.atomic
def create_tree(parent, nodes, user) -> list[LayoutItem]:
    """Create the (already validated) tree under ``parent``. Returns top-level items."""
    now = timezone.now()
    created_top: list[LayoutItem] = []

    # Location text for rooms and the owning lab for devices, resolved once
    # for the existing parent; new rooms/devices derive theirs from new parents.
    parent_location = ''
    parent_lab = None
    if parent is not None:
        chain = parent.get_ancestors() + [parent]
        parent_location = ' > '.join(a.name for a in chain)
        if parent.item_type == 'room':
            parent_lab = Lab.objects.filter(layout_item=parent).first()

    # Each level: list of (parent_item, parent_location, parent_lab, node_dicts)
    level = [(parent, parent_location, parent_lab, nodes)]
    first_level = True
    while level:
        to_create: list[tuple[LayoutItem, dict, str, Lab | None]] = []
        for p_item, p_loc, p_lab, items in level:
            for node in items:
                obj = LayoutItem(
                    name=str(node['name']).strip(),
                    item_type=node['item_type'],
                    parent=p_item,
                    position_x=_int(node.get('position_x')),
                    position_y=_int(node.get('position_y')),
                    width=max(1, _int(node.get('width'), 1)),
                    height=max(1, _int(node.get('height'), 1)),
                )
                to_create.append((obj, node, p_loc, p_lab))
        if not to_create:
            break
        LayoutItem.objects.bulk_create([t[0] for t in to_create])
        if first_level:
            created_top = [t[0] for t in to_create]
            first_level = False

        # Rooms get a Lab; devices get a System (active if already reporting).
        rooms = [(obj, loc) for obj, _n, loc, _l in to_create if obj.item_type == 'room']
        new_labs = Lab.objects.bulk_create([
            Lab(layout_item=obj, lab_name=obj.name, location=loc or 'Unknown') for obj, loc in rooms
        ])
        lab_by_item = {lab.layout_item_id: lab for lab in new_labs}

        devices = [(obj, lab) for obj, _n, _loc, lab in to_create if obj.item_type in SYSTEM_TYPES]
        if devices:
            keys = {obj.name.strip().lower() for obj, _ in devices}
            reporting = set(
                SystemCurrent.objects.filter(hostname_key__in=keys).values_list('hostname_key', flat=True)
            )
            System.objects.bulk_create([
                System(
                    layout_item=obj, lab=lab, host_name=obj.name, updated_at=now, updated_by=user,
                    status='active' if obj.name.strip().lower() in reporting else 'inactive',
                )
                for obj, lab in devices
            ])

        next_level = []
        for obj, node, loc, _lab in to_create:
            children = node.get('children') or []
            if children:
                child_loc = f'{loc} > {obj.name}' if loc else obj.name
                next_level.append((obj, child_loc, lab_by_item.get(obj.id), children))
        level = next_level

    return created_top
