"""Checks the budget stop function in messaging.yaml with a pretend AWS (no network).
    python3 messaging/infra/autostop-selftest.py
"""
import contextlib, io, os, re, sys, textwrap, types
from pathlib import Path

template = (Path(__file__).parent / 'messaging.yaml').read_text()
code = textwrap.dedent(re.search(r'ZipFile: \|\n(.*?)\n  AutoStopPermission:', template, re.S).group(1))
os.environ.update(INSTANCE='i-1', DATABASE='db-1', SCHEDULE='restop', SETTING='/medsociety/messaging-autostop', ALERTS='topic')
A = '/medsociety/messaging/MESSAGING_ALERTS_'


class Busy(Exception):
    pass


def run(settings, fail=(), busy=False):
    calls, mails = [], []

    class Client:
        exceptions = types.SimpleNamespace(InvalidDBInstanceStateFault=Busy)

        def __getattr__(self, name):
            def call(**kw):
                if name in fail:
                    raise ValueError(name)
                if name == 'get_parameters':
                    return {'Parameters': [{'Name': n, 'Value': settings[n]} for n in kw['Names'] if n in settings]}
                if name == 'get_schedule':
                    return {'Name': 'restop', 'Arn': 'x', 'State': 'DISABLED', 'ScheduleExpression': 'cron', 'Target': {'RoleArn': 'r'},
                            'FlexibleTimeWindow': {'Mode': 'OFF'}, 'ResponseMetadata': {}}
                if name == 'publish':
                    assert len(kw['Subject']) < 100 and kw['Subject'].isascii()
                    mails.append(kw['Subject'])
                    return
                calls.append((name, kw))
                if name == 'stop_db_instance' and busy:
                    raise Busy()
            return call

    sys.modules['boto3'] = types.SimpleNamespace(client=lambda _: Client())
    scope = {}
    exec(code, scope)
    raised = False
    with contextlib.redirect_stdout(io.StringIO()):
        try:
            scope['handler']({}, None)
        except RuntimeError:
            raised = True
    return calls, mails, raised


ON = {'/medsociety/messaging-autostop': 'on'}
ALL = ['update_schedule', 'stop_instances', 'stop_db_instance']
n = 0


def check(what, got, stopped, word, raised=False):
    global n
    calls, mails, r = got
    ok = [c[0] for c in calls] == stopped and len(mails) == 1 and word in mails[0] and r == raised
    print('ok  ' if ok else 'FAIL', what)
    if not ok:
        print('    ', got)
        sys.exit(1)
    n += 1


first = run(ON)
check('testing, alerts never set: stops both and keeps the database stopped', first, ALL, 'stopping')
kw = dict(first[0])
assert kw['update_schedule']['State'] == 'ENABLED' and 'Arn' not in kw['update_schedule'] and kw['update_schedule']['Target'] == {'RoleArn': 'r'}
assert kw['stop_instances'] == {'InstanceIds': ['i-1']} and kw['stop_db_instance'] == {'DBInstanceIdentifier': 'db-1'}
check('alerts off: stops', run({**ON, A + 'SEND': 'off'}), ALL, 'stopping')
check('alerts to a test e-mail: stops', run({**ON, A + 'SEND': 'on', A + 'TEST_EMAIL': 'x'}), ALL, 'stopping')
check('alerts live: stops nothing', run({**ON, A + 'SEND': 'on'}), [], 'NOT stopped')
check('switched off: stops nothing', run({'/medsociety/messaging-autostop': 'off'}), [], 'NOT stopped')
check('setting missing: stops nothing', run({}), [], 'NOT stopped')
check('settings unreadable: stops nothing', run(ON, fail=('get_parameters',)), [], 'NOT stopped')
check('database already stopped or busy: not an error', run(ON, busy=True), ALL, 'stopping')
check('server fails: the database still stops, and AWS retries', run(ON, fail=('stop_instances',)), ['update_schedule', 'stop_db_instance'], 'INCOMPLETE', True)
check('schedule fails: both still stop, and AWS retries', run(ON, fail=('update_schedule',)), ALL[1:], 'INCOMPLETE', True)
assert len(code) <= 4096, 'inline Lambda code is limited to 4096 characters'
print(f'all {n} checks passed')
