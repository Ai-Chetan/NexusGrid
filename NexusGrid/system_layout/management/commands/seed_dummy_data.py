"""
Truncate the whole database and fill it with a year of realistic demo data.

Usage (destructive — empties every table except Django's own bookkeeping):
    SEED_DEMO_PASSWORD=... python manage.py seed_dummy_data --confirm

What it creates, for the 365 days up to today:
  * accounts: ChetanAdmin, ChetanIncharge, ChetanAssistant plus other
    administrators, lab incharges, lab assistants and two accounts still
    waiting for a role; every password is SEED_DEMO_PASSWORD
  * two buildings, floors, ten labs and ~200 devices
  * lab assignments, including one hand-over and one lab left without an
    assistant (so the admin home has something to flag)
  * fault reports and resource requests through the year, handled by the
    assistant who held the lab at the time, with Lab Incharge ratings and
    complaints on the fixes
  * scheduled maintenance plans with checks done or missed
  * monitoring snapshots for every machine with an agent: two a day for the
    year (enough for uptime analytics) and every 5 minutes for the last
    three days (live view, history and the intraday timeline)
  * recent notifications

Each assistant has a work profile (speed, care, diligence), so the Staff
performance leaderboard has a believable spread. The data is deterministic
(fixed random seed) apart from being anchored to today's date.
"""

import os
import random
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.contrib.auth.hashers import make_password
from django.core.cache import cache
from django.core.management.base import BaseCommand
from django.db import connection, transaction
from django.utils import timezone

from api_v1.models import Notification
from faults.models import FaultReport, ResolutionFeedback
from login_manager.models import User
from monitoring.models import MachineActivity, RemoteCommand, SystemCurrent, SystemInfo
from resources.models import EquipmentRequest, ResourceRequest
from system_layout.models import (
    Lab, LabAssignment, LayoutItem, MaintenancePlan, MaintenanceVisit, MonitoringConfig, PrivilegesConfig, System,
)

DEMO_PASSWORD = os.environ.get('SEED_DEMO_PASSWORD', '')
IST = ZoneInfo('Asia/Kolkata')
DOMAIN = 'nexusgrid.edu'
# Django's own tables: kept so the schema and permissions stay intact.
KEEP_TABLES = {'django_migrations', 'django_content_type', 'auth_permission'}

# ── People ────────────────────────────────────────────────────────────────────


@dataclass
class Profile:
    """How an assistant works: drives resolution time, repeat faults, ratings and maintenance."""
    speed: float        # multiplier on resolution time (lower = faster)
    sloppiness: float   # chance a fix fails and the fault comes back
    diligence: float    # chance a scheduled check is done in its period
    rating: float       # mean Lab Incharge rating of their fixes


ADMINS = ['ChetanAdmin', 'priya.nair', 'vikram.rao']
INCHARGES = ['ChetanIncharge', 'anita.deshmukh', 'meera.iyer', 'rahul.verma', 'suresh.patil', 'neha.kapoor']
ASSISTANTS = {
    'ChetanAssistant': Profile(0.55, 0.03, 0.96, 4.6),
    'sneha.kulkarni': Profile(0.75, 0.05, 0.92, 4.3),
    'pooja.shinde': Profile(0.85, 0.05, 0.90, 4.2),
    'arjun.mehta': Profile(1.00, 0.08, 0.85, 4.0),
    'imran.shaikh': Profile(1.05, 0.09, 0.82, 3.9),
    'kavita.joshi': Profile(1.15, 0.11, 0.78, 3.7),
    'aditya.pawar': Profile(1.30, 0.13, 0.62, 3.4),
    'rohan.gupte': Profile(1.45, 0.15, 0.70, 3.3),
}
WAITING = ['tanvi.more', 'karan.bhosale']

# ── Estate ────────────────────────────────────────────────────────────────────
# (building, floor, lab name, code, computers, extra devices, incharge, assistant timeline)
# An assistant timeline is [(username, start, end)], dates as offsets from the year start
# (None = open-ended). Gaps mean nobody held the lab.
YEAR = 365
LABS = [
    ('Main Academic Block', 'Ground Floor', 'IT LAB 1', 'ITL1', 24, ['printer', 'network_switch', 'ups'],
     'ChetanIncharge', [('ChetanAssistant', None, None)]),
    ('Main Academic Block', 'Ground Floor', 'IT LAB 2', 'ITL2', 20, ['printer', 'network_switch', 'ups'],
     'anita.deshmukh', [('sneha.kulkarni', None, None)]),
    ('Main Academic Block', 'First Floor', 'IT LAB 3', 'ITL3', 20, ['printer', 'network_switch'],
     'ChetanIncharge', [('arjun.mehta', None, None)]),
    ('Main Academic Block', 'First Floor', 'IT LAB 4', 'ITL4', 18, ['printer', 'ups'],
     'ChetanIncharge', [('ChetanAssistant', None, None)]),
    ('Main Academic Block', 'Second Floor', 'AI & ML LAB', 'AIML', 16, ['server', 'network_switch', 'ups'],
     'meera.iyer', [('kavita.joshi', None, None)]),
    ('Main Academic Block', 'Second Floor', 'SERVER ROOM', 'SRV', 0, ['server', 'server', 'server', 'server', 'rack', 'rack', 'router', 'network_switch', 'network_switch', 'ups'],
     'rahul.verma', [('imran.shaikh', None, None)]),
    ('Engineering Annex', 'Ground Floor', 'COMPS LAB 1', 'CL1', 22, ['printer', 'network_switch', 'ups'],
     'suresh.patil', [('sneha.kulkarni', None, None)]),
    ('Engineering Annex', 'Ground Floor', 'COMPS LAB 2', 'CL2', 22, ['printer', 'network_switch'],
     'suresh.patil', [('aditya.pawar', None, 199), ('pooja.shinde', 200, None)]),
    ('Engineering Annex', 'First Floor', 'NETWORKING LAB', 'NET', 16, ['router', 'network_switch', 'network_switch', 'rack', 'ups'],
     'rahul.verma', [('rohan.gupte', None, None)]),
    ('Engineering Annex', 'First Floor', 'IoT LAB', 'IOT', 12, ['printer', 'ups'],
     'neha.kapoor', [('imran.shaikh', None, YEAR - 14)]),   # left two weeks ago: lab has no assistant now
]
LAB_INFO = {
    'ITL1': ('12m x 9m', {'projector': True, 'ac': True, 'smart_board': True}),
    'ITL2': ('11m x 8m', {'projector': True, 'ac': True}),
    'ITL3': ('11m x 8m', {'projector': True, 'ac': True}),
    'ITL4': ('10m x 8m', {'projector': True, 'ac': False}),
    'AIML': ('10m x 9m', {'projector': True, 'ac': True, 'gpu_workstations': True}),
    'SRV': ('6m x 5m', {'ac': True, 'fire_suppression': True, 'biometric_access': True}),
    'CL1': ('12m x 8m', {'projector': True, 'ac': True}),
    'CL2': ('12m x 8m', {'projector': True, 'ac': True}),
    'NET': ('10m x 8m', {'projector': True, 'ac': True, 'patch_panel': True}),
    'IOT': ('9m x 7m', {'projector': True, 'soldering_station': True}),
}

FAULT_TEXT = {
    'Hardware': [
        'System does not power on; power LED stays off.',
        'Random restarts under load; PSU suspected.',
        'Hard disk making clicking noises; SMART status shows warnings.',
        'Monitor flickers and goes blank intermittently.',
        'Keyboard has several unresponsive keys.',
        'Mouse scroll wheel and left click not working.',
        'CPU fan very loud; temperatures above 90°C.',
        'Front-panel USB ports do not detect any device.',
        'RAM error: blue screen MEMORY_MANAGEMENT on boot.',
        'CMOS battery drained; BIOS clock resets every boot.',
        'VGA cable loose; display shows colour cast.',
        'SMPS making a buzzing noise under load.',
    ],
    'Software': [
        'Windows stuck in automatic repair loop after update.',
        'Python 3.13 not working as expected; pip install fails.',
        'VS Code crashes on launch.',
        'MySQL service does not start after reboot.',
        'Antivirus definitions out of date; real-time protection off.',
        'Eclipse workspace corrupted; projects do not open.',
        'Login takes over five minutes; profile service slow.',
        'Turbo C++ not running on the 64-bit OS.',
        'Licence expired for MATLAB; students cannot start it.',
        'Browser redirects to unknown sites; possible adware.',
        'Disk full: C: drive has less than 1 GB free.',
        'Printer driver missing; jobs stay in the queue.',
    ],
    'Network': [
        'No internet: limited connectivity on this machine.',
        'Ethernet link drops every few minutes.',
        'IP conflict detected with another device.',
        'Cannot reach the lab file server share.',
        'DNS resolution failing; websites do not load.',
        'Very slow network; speed test under 1 Mbps.',
        'Switch port dead; no link light.',
        'Proxy settings reset after every reboot.',
        'Wi-Fi adapter not detected after driver update.',
        'Patch cable damaged; CRC errors on the interface.',
    ],
}
RESOLUTION_TEXT = {
    'Hardware': [
        'Replaced the SMPS and stress-tested for an hour.',
        'Replaced the faulty RAM module; memtest clean.',
        'Cloned data and replaced the failing hard disk with an SSD.',
        'Reseated cables and replaced the VGA cable.',
        'Replaced keyboard from spares.',
        'Cleaned dust, replaced thermal paste and CPU fan.',
        'Replaced CMOS battery and reset BIOS settings.',
        'Reconnected front-panel USB header on the motherboard.',
    ],
    'Software': [
        'Rolled back the update and paused updates for the lab.',
        'Reinstalled Python 3.13 and fixed PATH.',
        'Reinstalled the application and cleared its cache.',
        'Repaired the MySQL data directory and restarted the service.',
        'Updated antivirus definitions and ran a full scan.',
        'Freed disk space and moved user data to D:.',
        'Renewed licence from the department pool.',
        'Reimaged the machine from the lab master image.',
    ],
    'Network': [
        'Replaced the patch cable and re-crimped the connector.',
        'Moved the machine to a working switch port.',
        'Released and renewed DHCP lease; fixed the static IP conflict.',
        'Fixed DNS settings via group policy.',
        'Updated NIC driver and disabled power saving on the adapter.',
        'Reset proxy settings in the lab policy.',
    ],
}
RATING_COMMENTS = {
    5: ['Fixed quickly, thank you.', 'Very prompt, students could continue the practical.', 'Excellent, works perfectly now.', ''],
    4: ['Works fine now.', 'Good fix, took a day.', 'Resolved, thanks.', ''],
    3: ['Took longer than expected.', 'Fixed, but we lost a practical session.', ''],
    2: ['Slow response; students had to share machines.', 'Partially fixed, still flaky.'],
    1: ['Not fixed properly.', 'Same issue again within a day.'],
}
COMPLAINTS = [
    'The same problem came back two days after it was marked resolved.',
    'Marked resolved but the machine still does not work.',
    'Waited too long during exams; this needs faster handling.',
    'Fix was temporary; please check the hardware properly.',
]
RESOURCES = [
    ('8GB DDR4 RAM module', 'RAM upgrade so the IDE and browser can run together.', Decimal('2499')),
    ('256GB NVMe SSD', 'Replace the failing hard disk.', Decimal('2899')),
    ('512GB SATA SSD', 'Replace the slow HDD to cut boot time.', Decimal('3499')),
    ('USB keyboard', 'Replace keyboard with dead keys.', Decimal('549')),
    ('USB optical mouse', 'Replace broken mouse.', Decimal('299')),
    ('Cat6 patch cable 3m', 'Replace damaged network cable.', Decimal('180')),
    ('HDMI cable 1.5m', 'Projector cable is loose and flickers.', Decimal('349')),
    ('SMPS 450W', 'Replace failed power supply.', Decimal('1899')),
    ('CMOS battery CR2032', 'BIOS clock resets on every boot.', Decimal('60')),
    ('Thermal paste', 'CPU maintenance stock.', Decimal('450')),
    ('UPS battery 12V 7Ah', 'UPS backup has dropped below five minutes.', Decimal('1350')),
    ('24-port gigabit switch', 'Replace switch with dead ports.', Decimal('11500')),
    ('Toner cartridge 88A', 'Lab printer toner empty.', Decimal('2650')),
    ('22-inch LED monitor', 'Replace monitor with dead pixels.', Decimal('7200')),
    ('Webcam 1080p', 'For online viva sessions.', Decimal('1499')),
    ('Wi-Fi USB adapter', 'Machine needs wireless for IoT practicals.', Decimal('699')),
]
EQUIPMENT = [
    # category, item, reason, job domain, job details, configuration, brand, url
    ('Laptop', '', 'My current laptop is seven years old and cannot run the lab software.', 'Teaching, Data Science lab',
     'Prepares notebooks and demonstrates them in class.', 'Core i7, 16 GB RAM, 512 GB SSD', 'Dell or Lenovo', 'https://www.lenovo.com/in/en/laptops/'),
    ('Desktop', '', 'No office machine assigned; using a student PC for records.', 'Lab administration',
     'Stock register, attendance and exam records.', 'Core i5, 16 GB RAM, 512 GB SSD, 22-inch monitor', 'HP', ''),
    ('Component', '16 GB DDR4 RAM', 'Virtual machines freeze with 8 GB.', 'Teaching, Networks lab',
     'Runs several virtual machines for router practicals.', '16 GB DDR4 3200 MHz', 'Crucial or Kingston', ''),
    ('Component', '1 TB NVMe SSD', 'Disk is full of project submissions.', 'Project coordination', '', '1 TB NVMe Gen3', 'WD or Samsung', ''),
    ('Laptop', '', 'Needed for accreditation work across departments.', 'Accreditation and documentation',
     'Collects evidence files and presents to the committee.', 'Core i5, 16 GB RAM, 14-inch', 'Any', ''),
    ('Other', 'Document scanner', 'Answer sheets are scanned on a phone today.', 'Examinations', '', 'A4 duplex, 30 ppm', 'Canon', ''),
]
EQUIPMENT_COST = {'Laptop': 62000, 'Desktop': 48000, 'Component': 4500, 'Other': 21000}
MAINT_NOTES = [
    'All machines checked; cleaned dust filters.',
    'Two loose cables reseated; everything working.',
    'Ran antivirus scan on all machines; no threats.',
    'Replaced one mouse from spares; rest fine.',
    'Cleared temp files and checked free disk space.',
    'Checked UPS backup time: 18 minutes.',
    '',
    '',
]
CHECKLISTS = {
    7: 'Wipe keyboards and screens\nCheck mice, keyboards and cables\nReport missing or broken peripherals',
    30: 'Clean dust from CPU cabinets\nCheck disk health and free space\nRun antivirus scan\nVerify network on every machine',
    90: 'Test UPS backup time\nInspect switch and router ports\nCheck rack cooling and cable management\nBack up network device configs',
}


@contextmanager
def manual_timestamps(*models):
    """Let us set auto_now / auto_now_add fields ourselves while seeding."""
    saved = []
    for m in models:
        for f in m._meta.local_fields:
            if getattr(f, 'auto_now', False) or getattr(f, 'auto_now_add', False):
                saved.append((f, f.auto_now, f.auto_now_add))
                f.auto_now = f.auto_now_add = False
    try:
        yield
    finally:
        for f, a, b in saved:
            f.auto_now, f.auto_now_add = a, b


def ist(d: date, hour: float) -> datetime:
    """An aware datetime at ``hour`` (decimal hours) IST on day ``d``."""
    return datetime.combine(d, time(0, 0), tzinfo=IST) + timedelta(hours=hour)


class Command(BaseCommand):
    help = 'Truncate the database and seed a year of realistic demo data (destructive).'

    def add_arguments(self, parser):
        parser.add_argument('--confirm', action='store_true', help='Required: this command empties every table.')

    def handle(self, *args, **options):
        if not options.get('confirm'):
            self.stderr.write(self.style.ERROR('Refusing to run without --confirm: this command empties every table.'))
            return
        if not DEMO_PASSWORD:
            self.stderr.write(self.style.ERROR('Set SEED_DEMO_PASSWORD in the environment (no default credential is shipped).'))
            return
        self.rng = random.Random(2026)
        self.now = timezone.now()
        self.today = timezone.localtime(self.now, IST).date()
        self.start = self.today - timedelta(days=YEAR)
        models = (FaultReport, ResolutionFeedback, ResourceRequest, EquipmentRequest, MaintenancePlan, MaintenanceVisit,
                  Notification, RemoteCommand, MachineActivity, SystemInfo, LabAssignment)
        with transaction.atomic(), manual_timestamps(*models):
            self.truncate()
            self.people()
            self.estate()
            self.assignments()
            self.faults()
            self.requests()
            self.equipment()
            self.maintenance()
            self.monitoring()
            self.notifications()
            self.configs()
        cache.clear()
        self.stdout.write(self.style.SUCCESS('Done. Sign in as ChetanAdmin, ChetanIncharge or ChetanAssistant.'))

    # ── helpers ──────────────────────────────────────────────────────────
    def log(self, msg):
        self.stdout.write(f'  {msg}')

    def day(self, offset):
        return self.start + timedelta(days=offset)

    def assistant_on(self, lab, d):
        for name, s, e in lab.timeline:
            if (s is None or self.day(s) <= d) and (e is None or d <= self.day(e)):
                return self.users[name]
        return None

    def random_time_on(self, d, start_h=9.0, end_h=17.5):
        return ist(d, self.rng.uniform(start_h, end_h))

    # ── 1. truncate ──────────────────────────────────────────────────────
    def truncate(self):
        tables = [t for t in connection.introspection.table_names() if t not in KEEP_TABLES]
        with connection.cursor() as cur:
            if connection.vendor == 'postgresql':
                cur.execute('TRUNCATE {} RESTART IDENTITY CASCADE'.format(', '.join(f'"{t}"' for t in tables)))
            else:
                cur.execute('PRAGMA foreign_keys = OFF')
                for t in tables:
                    cur.execute(f'DELETE FROM "{t}"')
                cur.execute('PRAGMA foreign_keys = ON')
        self.log(f'Emptied {len(tables)} tables (kept {", ".join(sorted(KEEP_TABLES))}).')

    # ── 2. people ────────────────────────────────────────────────────────
    def people(self):
        hashed = make_password(DEMO_PASSWORD)
        rows = []
        for names, role in ((ADMINS, 'Administrator'), (INCHARGES, 'Lab Incharge'),
                            (list(ASSISTANTS), 'Lab Assistant'), (WAITING, 'No Roles')):
            for n in names:
                joined = (self.now - timedelta(days=self.rng.randint(2, 9))) if role == 'No Roles' \
                    else ist(self.start - timedelta(days=self.rng.randint(20, 400)), 10)
                email = f'{n.replace("Chetan", "chetan.").lower()}@{DOMAIN}' if n.startswith('Chetan') else f'{n}@{DOMAIN}'
                rows.append(User(username=n, email=email, role=role, password=hashed, date_joined=joined,
                                 is_staff=role == 'Administrator', is_superuser=n == 'ChetanAdmin',
                                 last_login=None if role == 'No Roles' else self.now - timedelta(hours=self.rng.randint(1, 200))))
        User.objects.bulk_create(rows)
        self.users = {u.username: u for u in User.objects.all()}
        self.admins = [self.users[n] for n in ADMINS]
        self.log(f'{len(rows)} accounts: {len(ADMINS)} admins, {len(INCHARGES)} incharges, '
                 f'{len(ASSISTANTS)} assistants, {len(WAITING)} waiting for a role.')

    # ── 3. buildings, labs, devices ──────────────────────────────────────
    def estate(self):
        rng = self.rng
        admin = self.users['ChetanAdmin']
        buildings, floors = {}, {}
        self.labs, self.systems = [], []
        room_index = {}
        created = ist(self.start - timedelta(days=30), 10)
        for b, f, name, code, pcs, extras, inc, timeline in LABS:
            if b not in buildings:
                buildings[b] = LayoutItem.objects.create(name=b, item_type='building', position_x=len(buildings), width=12, height=10)
            if (b, f) not in floors:
                floors[(b, f)] = LayoutItem.objects.create(
                    name=f, item_type='floor', parent=buildings[b],
                    position_y=sum(1 for k in floors if k[0] == b), width=12, height=5)
            floor = floors[(b, f)]
            idx = room_index[floor.id] = room_index.get(floor.id, -1) + 1
            room = LayoutItem.objects.create(name=name, item_type='room', parent=floor, position_x=idx, width=6, height=4)
            dims, info = LAB_INFO[code]
            lab = Lab.objects.create(layout_item=room, lab_name=name, lab_code=code, location=f'{b}, {f}',
                                     capacity=pcs or None, dimension=dims, quick_info=info)
            lab.incharge, lab.timeline, lab.code = self.users[inc], timeline, code
            lab.subnet = len(self.labs) + 10
            self.labs.append(lab)

            devices = [('computer', i) for i in range(1, pcs + 1)]
            counts = {}
            for t in extras:
                counts[t] = counts.get(t, 0) + 1
                devices.append((t, counts[t]))
            cols = 6
            short = {'computer': 'PC', 'server': 'SRV', 'network_switch': 'SW', 'router': 'RTR',
                     'printer': 'PRN', 'ups': 'UPS', 'rack': 'RACK'}
            for pos, (t, n) in enumerate(devices):
                item = LayoutItem.objects.create(name=f'{code}-{short[t]}{n:02d}', item_type=t, parent=room,
                                                 position_x=pos % cols, position_y=pos // cols)
                sys_ = System(layout_item=item, lab=lab, host_name=item.name, status='inactive',
                              updated_at=created, updated_by=admin)
                sys_.kind = t
                self.systems.append(sys_)
        System.objects.bulk_create(self.systems)
        for s in self.systems:
            s.lab_obj = next(l for l in self.labs if l.id == s.lab_id)
        self.by_lab = {lab.id: [s for s in self.systems if s.lab_id == lab.id] for lab in self.labs}
        self.log(f'{len(buildings)} buildings, {len(floors)} floors, {len(self.labs)} labs, {len(self.systems)} devices.')

    # ── 4. assignments ───────────────────────────────────────────────────
    def assignments(self):
        rows = []
        admin = self.users['ChetanAdmin']
        for lab in self.labs:
            lab.assistants.set([self.assistant_on(lab, self.today)] if self.assistant_on(lab, self.today) else [])
            lab.instructors.set([lab.incharge])
            starts = self.start - timedelta(days=60)
            rows.append(LabAssignment(lab=lab, user=lab.incharge, role_type='incharge', assigned_by=admin,
                                      assigned_at=ist(starts, 11), start_date=starts))
            for name, s, e in lab.timeline:
                sd = starts if s is None else self.day(s)
                rows.append(LabAssignment(lab=lab, user=self.users[name], role_type='assistant', assigned_by=admin,
                                          assigned_at=ist(sd - timedelta(days=3), 11), start_date=sd,
                                          end_date=None if e is None else self.day(e)))
        LabAssignment.objects.bulk_create(rows)
        self.log(f'{len(rows)} lab assignments (COMPS LAB 2 changed hands mid-year; IoT LAB has no assistant now).')

    # ── 5. faults, fixes, ratings ────────────────────────────────────────
    def faults(self):
        rng, now = self.rng, self.now
        base_hours = {5: 5, 4: 12, 3: 26, 2: 50, 1: 80}
        plans = []   # (lab, system, type, risk, reported_at, reporter, repeat_of)
        for lab in self.labs:
            machines = [s for s in self.by_lab[lab.id] if s.kind in ('computer', 'server')] or self.by_lab[lab.id]
            others = [s for s in self.by_lab[lab.id] if s.kind not in ('computer', 'server')]
            busy = 0.10 + 0.006 * len(machines)
            for off in range(YEAR + 1):
                d = self.day(off)
                p = busy * (0.25 if d.weekday() == 6 else 0.6 if d.weekday() == 5 else 1.0)
                if rng.random() >= p:
                    continue
                system = rng.choice(others) if others and rng.random() < 0.12 else rng.choice(machines)
                weights = [30, 25, 45] if lab.code == 'NET' or system.kind in ('router', 'network_switch') else [45, 37, 18]
                ftype = rng.choices(['Hardware', 'Software', 'Network'], weights=weights)[0]
                risk = rng.choices([1, 2, 3, 4, 5], weights=[14, 26, 30, 20, 10])[0]
                at = self.random_time_on(d)
                if at > now:
                    continue
                asst = self.assistant_on(lab, d)
                reporter = lab.incharge if (asst is None or rng.random() < 0.62) else asst
                plans.append((lab, system, ftype, risk, at, reporter, False))

        faults, outcomes = [], []
        i = 0
        while i < len(plans):
            lab, system, ftype, risk, at, reporter, is_repeat = plans[i]
            i += 1
            asst = self.assistant_on(lab, at.astimezone(IST).date())
            age_days = (now - at).total_seconds() / 86400
            f = FaultReport(system_name=system, reported_by=reporter, fault_type=ftype, risk_factor=risk,
                            description=rng.choice(FAULT_TEXT[ftype]) if not is_repeat
                            else f'Came back: {rng.choice(FAULT_TEXT[ftype])}',
                            reported_at=at, status='unaddressed')
            repeat_follows = False
            if asst is None:
                f.status = rng.choice(['unaddressed', 'unaddressed', 'in-progress'])
            elif risk <= 2 and rng.random() < 0.05 and age_days > 3:
                f.status = 'ignored'
            else:
                prof = ASSISTANTS[asst.username]
                hours = base_hours[risk] * prof.speed * rng.lognormvariate(0, 0.55)
                resolved_at = at + timedelta(hours=max(0.4, hours))
                still_open = (age_days < 6 and rng.random() < 0.45) or (9 < age_days < 60 and rng.random() < 0.05)
                if resolved_at < now - timedelta(minutes=10) and not still_open:
                    f.status, f.resolved_by, f.resolved_at = 'resolved', asst, resolved_at
                    f.resolution_summary = rng.choice(RESOLUTION_TEXT[ftype])
                    if not is_repeat and rng.random() < prof.sloppiness:
                        back = resolved_at + timedelta(hours=rng.uniform(18, 140))
                        if back < now:
                            repeat_follows = True
                            plans.append((lab, system, ftype, min(5, risk + 1), back,
                                          lab.incharge if rng.random() < 0.8 else asst, True))
                else:
                    f.status = rng.choices(['in-progress', 'scheduled', 'unaddressed'], weights=[50, 20, 30])[0]
            faults.append(f)
            outcomes.append(repeat_follows)
        FaultReport.objects.bulk_create(faults, batch_size=500)
        self.faults_list = faults

        feedback = []
        for f, came_back in zip(faults, outcomes):
            if f.status != 'resolved' or f.reported_by.role != 'Lab Incharge' or rng.random() > 0.62:
                continue
            prof = ASSISTANTS[f.resolved_by.username]
            if came_back:
                rating, complaint = rng.choice([1, 2, 2, 3]), rng.random() < 0.5
            else:
                rating = max(1, min(5, round(rng.gauss(prof.rating, 0.75))))
                complaint = rating <= 2 and rng.random() < 0.3
            when = f.resolved_at + timedelta(hours=rng.uniform(1, 40))
            if when > now:
                when = now - timedelta(minutes=rng.randint(5, 60))
            feedback.append(ResolutionFeedback(
                fault=f, staff=f.resolved_by, rated_by=f.reported_by, rating=rating, is_complaint=complaint,
                comment=rng.choice(COMPLAINTS) if complaint else rng.choice(RATING_COMMENTS[rating]),
                created_at=when, updated_at=when))
        ResolutionFeedback.objects.bulk_create(feedback, batch_size=500)

        # Machines: broken if a hardware fault with high risk is still open, otherwise mostly fine.
        broken = {f.system_name_id for f in faults if f.status != 'resolved' and f.status != 'ignored'
                  and f.fault_type == 'Hardware' and f.risk_factor >= 4}
        for s in self.systems:
            s.status = 'non-functional' if s.id in broken else 'inactive' if rng.random() < 0.12 else 'active'
            s.updated_at = now - timedelta(days=rng.randint(0, 40))
        System.objects.bulk_update(self.systems, ['status', 'updated_at'], batch_size=500)

        by = {}
        for f in faults:
            by[f.status] = by.get(f.status, 0) + 1
        self.log(f'{len(faults)} faults ({", ".join(f"{v} {k}" for k, v in sorted(by.items()))}), '
                 f'{sum(outcomes)} came back after a fix, {len(feedback)} rated '
                 f'({sum(fb.is_complaint for fb in feedback)} complaints).')

    # ── 6. resource requests ─────────────────────────────────────────────
    def requests(self):
        rng, now = self.rng, self.now
        rows = []
        for lab in self.labs:
            for off in range(YEAR + 1):
                d = self.day(off)
                if d.weekday() == 6 or rng.random() >= 0.075:
                    continue
                at = self.random_time_on(d)
                if at > now:
                    continue
                asst = self.assistant_on(lab, d)
                requester = asst if asst and rng.random() < 0.55 else lab.incharge
                name, desc, price = rng.choice(RESOURCES)
                qty = rng.choices([1, 2, 3, 4, 5, 10], weights=[45, 22, 12, 8, 8, 5])[0]
                r = ResourceRequest(system_name=rng.choice(self.by_lab[lab.id]), requested_by=requester,
                                    resource_name=name, description=desc, quantity=qty, requested_at=at, status='Pending')
                if rng.random() < 0.6:   # the requester's approximate cost
                    r.cost = price
                if requester is asst:   # an assistant's own request is for the administrators
                    r.forwarded_at, r.forwarded_by = at, asst
                age = (now - at).days
                if age > 10 or rng.random() < 0.45:
                    outcome = rng.choices(['Fulfilled', 'Denied', 'Pending'], weights=[74, 18, 8 if age < 45 else 0])[0]
                    if outcome == 'Fulfilled':
                        done = at + timedelta(days=rng.uniform(0.5, 12))
                        if done < now:
                            handler = asst if asst and not r.forwarded_at and rng.random() < 0.8 else rng.choice(self.admins)
                            r.status, r.provided_by, r.provided_at = 'Fulfilled', handler, done
                            r.cost = (price * Decimal(str(round(rng.uniform(0.9, 1.15), 2)))).quantize(Decimal('1'))
                            r.provision_summary = f'Procured {qty} x {name} and installed on {r.system_name.host_name}.'
                    elif outcome == 'Denied':
                        r.status = 'Denied'
                rows.append(r)
        ResourceRequest.objects.bulk_create(rows, batch_size=500)
        self.requests_list = rows
        by = {}
        for r in rows:
            by[r.status] = by.get(r.status, 0) + 1
        self.log(f'{len(rows)} resource requests ({", ".join(f"{v} {k}" for k, v in sorted(by.items()))}).')

    def equipment(self):
        """Staff asking for their own desktop, laptop or component, at every stage."""
        rng, now = self.rng, self.now
        staff = [u for u in self.users.values() if u.role in ('Lab Incharge', 'Lab Assistant')]
        stages = [('Pending', 2), ('Pending', 5), ('Pending', 1), ('Submitted', 16), ('Submitted', 19),
                  ('Approved', 33), ('Issued', 70), ('Rejected', 48)]
        notes = {'Approved': 'Approved by the management; purchase in progress.', 'Issued': 'Collect it from the stores.',
                 'Rejected': 'Budget for this quarter is used up. Please ask again in April.'}
        rows = []
        for i, (status, days) in enumerate(stages):
            category, item, reason, domain, details, config, brand, url = EQUIPMENT[i % len(EQUIPMENT)]
            at = now - timedelta(days=days, hours=rng.uniform(0, 6))
            moved = status != 'Pending'
            rows.append(EquipmentRequest(
                requested_by=staff[i % len(staff)], category=category, item_name=item, reason=reason, job_domain=domain,
                cost=EQUIPMENT_COST[category], job_details=details, configuration=config, brand=brand, reference_url=url, status=status, requested_at=at,
                admin_note=notes.get(status, ''), updated_by=rng.choice(self.admins) if moved else None,
                status_changed_at=at + timedelta(days=days * 0.6) if moved else None))
        EquipmentRequest.objects.bulk_create(rows)
        self.log(f'{len(rows)} equipment requests from staff.')

    # ── 7. scheduled maintenance ─────────────────────────────────────────
    def maintenance(self):
        rng = self.rng
        plans = []
        for lab in self.labs:
            first = self.start + timedelta(days=(7 - self.start.weekday()) % 7)   # a Monday
            specs = [('Monthly preventive check', 30)]
            if lab.code not in ('SRV',):
                specs.append(('Weekly cleaning & peripheral check', 7))
            if lab.code in ('SRV', 'NET', 'AIML'):
                specs.append(('Quarterly UPS & network audit', 90))
            for title, freq in specs:
                plans.append(MaintenancePlan(lab=lab, title=title, checklist=CHECKLISTS[freq], frequency_days=freq,
                                             start_date=first, is_active=True, created_by=self.users['ChetanAdmin'],
                                             created_at=ist(first - timedelta(days=2), 12)))
        MaintenancePlan.objects.bulk_create(plans)

        visits, done, missed = [], 0, 0
        for p in plans:
            k = 0
            while True:
                ws = p.start_date + timedelta(days=k * p.frequency_days)
                if ws > self.today:
                    break
                we = ws + timedelta(days=p.frequency_days - 1)
                last_day = min(we, self.today)
                current = we >= self.today
                asst = self.assistant_on(p.lab, last_day)
                prof = ASSISTANTS.get(asst.username) if asst else None
                chance = prof.diligence if prof else 0
                if current:
                    chance *= min(1.0, ((self.today - ws).days + 1) / p.frequency_days) + 0.2
                if prof and rng.random() < chance:
                    on = ws + timedelta(days=rng.randint(0, (last_day - ws).days))
                    performer = self.assistant_on(p.lab, on)
                    if performer:
                        visits.append(MaintenanceVisit(plan=p, window_start=ws, performed_by=performer, performed_on=on,
                                                       notes=rng.choice(MAINT_NOTES),
                                                       created_at=min(self.now, ist(on, rng.uniform(10, 17)))))
                        done += 1
                elif not current:
                    missed += 1
                k += 1
        MaintenanceVisit.objects.bulk_create(visits, batch_size=1000)
        self.log(f'{len(plans)} maintenance plans; {done} checks done, {missed} periods missed.')

    # ── 8. monitoring ────────────────────────────────────────────────────
    def monitoring(self):
        rng, now = self.rng, self.now
        dense_from = self.today - timedelta(days=2)
        os_choices = [('Windows', '10.0.26100', '11'), ('Windows', '10.0.22631', '11'), ('Windows', '10.0.19045', '10'),
                      ('Linux', '#41-Ubuntu SMP', '6.8.0-49-generic')]
        cpus = ['Intel(R) Core(TM) i5-12400', 'Intel(R) Core(TM) i7-12700', 'AMD Ryzen 5 5600G', 'Intel(R) Core(TM) i3-10105']
        holidays = {date(2026, 1, 26), date(2026, 3, 4), date(2026, 8, 15), date(2026, 10, 2),
                    *[date(2026, 11, 7) + timedelta(days=i) for i in range(5)],          # Diwali break
                    *[date(2025, 12, 24) + timedelta(days=i) for i in range(9)]}         # winter break
        hosts = [s for s in self.systems if s.kind in ('computer', 'server') and rng.random() < 0.9]
        latest = {}
        batch, total = [], 0

        def flush():
            nonlocal batch, total
            SystemInfo.objects.bulk_create(batch, batch_size=2000)
            total += len(batch)
            batch = []

        for s in hosts:
            server = s.kind == 'server'
            sysname, version, release = os_choices[3] if server else rng.choice(os_choices[:3])
            spec = dict(
                ip=f'10.20.{s.lab_obj.subnet}.{rng.randint(10, 250)}',
                cpu=('Intel(R) Xeon(R) Silver 4310' if server else rng.choice(cpus)),
                cores=(12, 24) if server else rng.choice([(4, 8), (6, 12), (6, 12), (8, 16)]),
                mem=64.0 if server else rng.choice([8.0, 16.0, 16.0, 32.0]),
                disk=2000.0 if server else rng.choice([256.0, 512.0, 512.0, 1000.0]),
                disk_used=rng.uniform(0.35, 0.85),
                load=rng.uniform(0.6, 1.4),
                gpu=s.lab_obj.code == 'AIML',
            )
            # Broken machines stopped reporting some days ago.
            dead_after = self.today - timedelta(days=rng.randint(3, 40)) if s.status == 'non-functional' else None
            # A few machines lost their agent a while back: "not reporting" on the home page.
            if not server and dead_after is None and rng.random() < 0.04:
                dead_after = self.today - timedelta(days=rng.randint(2, 20))

            def snap(ts, boot, d):
                up = (ts - boot).total_seconds()
                day_start = ist(d, 0)
                today_up = (ts - max(boot, day_start)).total_seconds()
                busy = 0.5 + 0.5 * rng.random()
                mem_pct = min(97.0, rng.uniform(30, 70) * spec['load'] * (1.2 if server else 1))
                info = SystemInfo(
                    hostname=s.host_name, ip_address=spec['ip'], system=sysname, version=version, release=release,
                    machine='AMD64' if sysname == 'Windows' else 'x86_64', processor=spec['cpu'], architecture='64bit',
                    cpu_physical_cores=spec['cores'][0], cpu_total_cores=spec['cores'][1],
                    cpu_max_freq=4400.0, cpu_min_freq=800.0, cpu_current_freq=round(rng.uniform(1400, 4200), 1),
                    cpu_usage=round(min(99.0, rng.uniform(3, 55) * spec['load'] * busy), 1),
                    cpu_load_avg=[round(rng.uniform(0.2, 3.0), 2) for _ in range(3)],
                    memory_total=spec['mem'], memory_usage_percent=round(mem_pct, 1),
                    memory_used=round(spec['mem'] * mem_pct / 100, 2), memory_available=round(spec['mem'] * (1 - mem_pct / 100), 2),
                    swap_total=8.0, swap_used=round(rng.uniform(0, 2), 2), swap_usage_percent=round(rng.uniform(0, 25), 1),
                    disk_total=spec['disk'], disk_usage_percent=round(spec['disk_used'] * 100, 1),
                    disk_used=round(spec['disk'] * spec['disk_used'], 1), disk_free=round(spec['disk'] * (1 - spec['disk_used']), 1),
                    disk_read_bytes=int(up * rng.uniform(2e5, 9e5)), disk_write_bytes=int(up * rng.uniform(1e5, 5e5)),
                    bytes_sent=int(up * rng.uniform(5e3, 6e4)), bytes_received=int(up * rng.uniform(2e4, 3e5)),
                    top_processes=[{'name': n, 'cpu_percent': round(rng.uniform(0.5, 20), 1), 'memory_percent': round(rng.uniform(0.5, 12), 1)}
                                   for n in (['postgres', 'nginx', 'python3'] if server else ['chrome.exe', 'Code.exe', 'python.exe'])],
                    users_count=0 if server else 1,
                    logged_in_users='' if server else f'student{rng.randint(1, 60):02d}',
                    gpu_available=spec['gpu'],
                    gpu_stats={'name': 'NVIDIA RTX A2000', 'utilization': round(rng.uniform(0, 90), 1)} if spec['gpu'] else None,
                    boot_time=boot.timestamp(), uptime_seconds=round(up, 1),
                    today_uptime_seconds=round(today_up, 1),
                    today_uptime_formatted=f'{int(today_up // 3600)}h {int(today_up % 3600 // 60)}m',
                    today_date=d.isoformat(), timestamp=ts,
                )
                batch.append(info)
                latest[s.host_name] = ts
                if len(batch) >= 4000:
                    flush()

            for off in range(YEAR + 1):
                d = self.day(off)
                if dead_after and d > dead_after:
                    break
                dense = d >= dense_from
                if server:
                    boot = ist(d.replace(day=1), 6.0)            # monthly patch reboot
                    hours = [0.5 + h for h in range(0, 24, 6)] if not dense else [h / 12 for h in range(0, 24 * 12)]
                    for h in hours:
                        ts = ist(d, h)
                        if ts < now and ts > boot:
                            snap(ts, boot, d)
                    continue
                wd = d.weekday()
                on = 0.04 if wd == 6 else 0.4 if wd == 5 else 0.0 if d in holidays else 0.86
                if d == self.today:
                    on = 0.9   # a lab session is running while the demo is seeded
                if rng.random() >= on:
                    continue
                boot = ist(d, rng.uniform(8.4, 10.2))
                end = ist(d, rng.uniform(15.8, 18.6))
                if boot >= now:
                    continue
                end = min(end, now - timedelta(minutes=rng.randint(1, 4)))
                if end <= boot:
                    continue
                if dense:
                    t = boot + timedelta(minutes=1)
                    while t <= end:
                        snap(t, boot, d)
                        t += timedelta(minutes=5)
                else:
                    snap(boot + timedelta(minutes=2), boot, d)
                    snap(end, boot, d)
        if batch:
            flush()

        current = []
        last_ids = dict(SystemInfo.objects.order_by('hostname', '-timestamp').distinct('hostname')
                        .values_list('hostname', 'id')) if connection.vendor == 'postgresql' else {}
        for host, ts in latest.items():
            current.append(SystemCurrent(hostname=host, hostname_key=host.lower(), latest_info_id=last_ids.get(host),
                                         last_seen_at=ts,
                                         health_state='online' if timezone.localtime(ts, IST).date() == self.today else 'offline'))
        SystemCurrent.objects.bulk_create(current)
        online = sum(c.health_state == 'online' for c in current)
        self.log(f'{total} monitoring snapshots for {len(hosts)} machines with an agent ({online} online right now).')

    # ── 9. notifications ─────────────────────────────────────────────────
    def notifications(self):
        rng, now = self.rng, self.now
        cutoff = now - timedelta(days=30)
        admin_ids = [u.id for u in self.admins]
        rows = []

        def add(recipients, message, related_to, related_id, url, by, when):
            for rid in set(recipients):
                if rid:
                    rows.append(Notification(recipient_id=rid, message=message, related_to=related_to, related_id=related_id,
                                             target_url=url, created_by_id=by, created_at=when,
                                             is_read=(now - when > timedelta(days=2)) and rng.random() < 0.85))

        for f in self.faults_list:
            if f.reported_at < cutoff:
                continue
            lab = f.system_name.lab_obj
            asst = self.assistant_on(lab, f.reported_at.astimezone(IST).date())
            url = f'/app/issues?highlight={f.fault_id}'
            add([asst and asst.id, f.reported_by_id],
                f'{f.reported_by.username} reported a {f.fault_type} fault on {f.system_name.host_name} ({lab.lab_name}). Risk level: {f.risk_factor}/5.',
                'fault_report', f.fault_id, url, f.reported_by_id, f.reported_at)
            if f.status == 'resolved':
                add([asst and asst.id, f.reported_by_id],
                    f"{f.resolved_by.username} updated fault #{f.fault_id} on {f.system_name.host_name} ({lab.lab_name}) to 'Resolved'.",
                    'fault_status_update', f.fault_id, url, f.resolved_by_id, f.resolved_at)
        for r in self.requests_list:
            if r.requested_at < cutoff:
                continue
            lab = r.system_name.lab_obj
            asst = self.assistant_on(lab, r.requested_at.astimezone(IST).date())
            own = r.forwarded_at is not None   # raised by the assistant, for the administrators
            url = f'/app/requests?tab=lab&highlight={r.resource_id}' if own else f'/app/issues?tab=needs&highlight={r.resource_id}'
            add([r.requested_by_id] + (admin_ids if own else [asst and asst.id]),
                f"{r.requested_by.username} requested '{r.resource_name}' (qty: {r.quantity}) for {r.system_name.host_name} ({lab.lab_name}).",
                'resource_request', r.resource_id, url, r.requested_by_id, r.requested_at)
            if r.status == 'Fulfilled':
                add([asst and asst.id, r.requested_by_id] + (admin_ids if r.provided_by.role == 'Lab Assistant' else []),
                    f"{r.provided_by.username} marked resource request #{r.resource_id} ('{r.resource_name}' for "
                    f"{r.system_name.host_name}, {lab.lab_name}) as 'Fulfilled'.",
                    'resource_status_update', r.resource_id, url, r.provided_by_id, r.provided_at)
        everyone = [u.id for u in self.users.values() if u.role != 'No Roles']
        add(everyone, 'Labs will be closed on 26 January for Republic Day. Please shut down all machines on the 25th.',
            'admin_message', None, '/app', self.users['ChetanAdmin'].id, ist(date(2026, 1, 22), 11))
        add(everyone, 'End-semester practical exams start next week. Please finish pending fixes in your labs by Friday.',
            'admin_message', None, '/app', self.users['priya.nair'].id, now - timedelta(days=6, hours=3))
        for _ in range(4):
            host = rng.choice([s for s in self.systems if s.kind == 'server'])
            add(admin_ids, f'Auto alert: high RAM usage on {host.host_name} ({rng.uniform(90, 97):.1f}%).',
                'system_alert', None, '', None, now - timedelta(days=rng.uniform(0.2, 20)))
        rows = [n for n in rows if n.created_at <= now]
        Notification.objects.bulk_create(rows, batch_size=1000)
        self.log(f'{len(rows)} notifications from the last 30 days.')

    # ── 10. configuration ────────────────────────────────────────────────
    def configs(self):
        PrivilegesConfig.objects.create(pk=1, max_labs_per_incharge=5, max_labs_per_assistant=3,
                                        max_incharges_per_lab=1, max_assistants_per_lab=1)
        # Keep a year of monitoring history so the analytics have data to show.
        MonitoringConfig.objects.create(pk=1, heartbeat_interval_minutes=5, offline_detection_threshold_minutes=15,
                                        max_log_retention_days=400)
        self.log('Privileges and monitoring settings (log retention 400 days).')
