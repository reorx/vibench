#!/bin/bash
# Keep stdin for EOF detection. macOS ships Python 3 with the Git command line tools.
set -eu
exec /usr/bin/python3 -u -c "$(cat <<'PY'
import fcntl, os, select, shutil, signal, subprocess, sys, time
from pathlib import Path

root = Path.home() / 'vibench-remote'
repo = root / 'repo.git'
tools = root / 'tools'
# From closes to opens (HHMM) no job starts: remote-test.ts has the times and says them.
closes,opens,mode = sys.argv[1:4]

def clock():
    test = os.getenv('VRT_TEST_CLOCK')
    return Path(test).read_text() if test else time.strftime('%H%M')

if mode=='clock':
    print(clock())
    sys.exit(0)
os.umask(0o077)
if root.is_symlink():
    sys.exit('拒绝使用符号链接')
if mode in ('status','clean') and not root.exists():
    print('没有远程任务')
    sys.exit(0)
root.mkdir(exist_ok=True)
guard = os.open(root,os.O_RDONLY)
try:
    fcntl.flock(guard,(fcntl.LOCK_EX if mode=='clean' else fcntl.LOCK_SH)|fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit('仍有任务，不能清理')
if mode=='status':
    for job in sorted(root.glob('*.job')):
        print(job.read_text().strip())
    if not any(root.glob('*.job')):
        print('没有远程任务')
    sys.exit(0)
if mode=='clean':
    shutil.rmtree(root)
    print('已清理专用目录。')
    for name in ('Caches/bun','Caches/org.webkit.Playwright','WebKit/org.webkit.Playwright'):
        path = Path.home()/'Library'/name
        if path.exists():
            print('保留可能共用的缓存',path)
    sys.exit(0)

def awake():
    if closes <= clock() < opens:
        sys.exit(76)

def evening():
    # Someone else uses the machine from 19:00 to 24:00.
    return clock() >= '1900'

awake()
if mode=='prepare':
    subprocess.run(['git','init','--bare','-q',repo],check=True)
    sys.exit(0)

job,group,base,head,staged,tree,fresh = sys.argv[4:]
# The test host may opt in for stories alone. Keep the ordinary resource budget for test:all.
if group!='stories':
    os.environ.pop('VIBENCH_STORY_SHARDS',None)
ticket = root/(job+'.job')
started = time.monotonic()
logs = root/'logs'/job
logs.mkdir(parents=True)
os.nice(10)
lanes = [1,2] if group=='all' else [2 if group in ('stories','hosted') else 1]
locks = []
children = []
# Wake promptly on process exit without polling while long tests run.
reader,writer = os.pipe()
os.set_blocking(writer,False)
signal.set_wakeup_fd(writer)
signal.signal(signal.SIGCHLD,lambda *_: None)

def check_connection(timeout):
    ready = select.select([0,reader],[],[],timeout)[0]
    if reader in ready:
        os.read(reader,4096)
    if 0 in ready and not os.read(0,1):
        sys.exit(130)

def acquire(name,alone=None):
    lock = (root/name).open('a+')
    next_report = 0
    while True:
        check_connection(0)
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            break
        except BlockingIOError:
            lock.seek(0)
            msg = f'{job} {group} 排队 {int(time.monotonic()-started)} 秒，等待 {lock.read()}'
            if alone:
                msg += '（19:00–24:00 一次只跑一组）'
            ticket.write_text(msg)
            if time.monotonic() >= next_report:
                print(msg)
                next_report = time.monotonic()+10
            check_connection(0.25)
            awake()
            if alone not in (None,evening()):
                return
    lock.seek(0)
    lock.truncate()
    lock.write(job+' '+group)
    lock.flush()
    locks.append(lock)
    return lock

def reserve():
    # In the evening a job takes both lanes, always in this order, so that nothing runs next to it. That holds for
    # jobs from checkouts with an older copy of this script too: they take their own lane.
    alone = None
    while alone != evening():
        alone = evening()
        while locks:
            locks.pop().close()
        for lane in [1,2] if alone else lanes:
            acquire(str(lane)+'.lane',alone)
    return alone

def launch(args,cwd):
    child = subprocess.Popen(args,cwd=cwd,stdin=subprocess.DEVNULL,start_new_session=True)
    children.append(child)
    return child

def wait(child):
    while child.poll() is None:
        check_connection(None)
    children.remove(child)
    return child.returncode

def checked(args,cwd=root):
    if wait(launch(args,cwd)):
        sys.exit('准备失败 '+str(args))

def restore(n):
    slot = root/'slots'/str(n)
    if not (slot/'.git').exists():
        checked(['git','init','-q',slot])
    (slot/'.git/objects/info/alternates').write_text(str(repo/'objects')+'\n')
    (slot/'.git/shallow').write_text(head+'\n')
    def git(*args):
        subprocess.run(['git',*args],cwd=slot,check=True)
    git('clean','-ffdx','-e','node_modules/')
    git('update-ref','--no-deref','HEAD',head)
    git('read-tree','--reset','-u',tree)
    git('read-tree',staged)
    stamp = root/f'{n}.lockfile'
    lock = (slot/'pnpm-lock.yaml').read_bytes()
    if not stamp.exists() or stamp.read_bytes()!=lock:
        stamp.unlink(missing_ok=True)
        checked(['pnpm','install','--frozen-lockfile'],slot)
        for package in ('apps/web','apps/e2e','packages/noise'):
            checked(['pnpm','--dir',package,'exec','playwright','install','chromium','webkit'],slot)
        stamp.write_bytes(lock)
    return slot

def install():
    tools.mkdir(exist_ok=True)
    (root/'t').mkdir(exist_ok=True)
    for key in ('MISE_DATA_DIR','MISE_CACHE_DIR','MISE_STATE_DIR','MISE_CONFIG_DIR','XDG_CONFIG_HOME',
                'XDG_CACHE_HOME','XDG_DATA_HOME','XDG_STATE_HOME','PNPM_HOME','UV_CACHE_DIR',
                'UV_PYTHON_INSTALL_DIR','UV_PYTHON_BIN_DIR','PLAYWRIGHT_BROWSERS_PATH',
                'BUN_INSTALL_CACHE_DIR','npm_config_store_dir','npm_config_cache'):
        os.environ[key] = str(tools/key)
    os.environ.update(TMPDIR=str(root/'t')+'/',GIT_CONFIG_GLOBAL=str(root/'git.config'),
        MISE_GLOBAL_CONFIG_FILE=str(tools/'global.toml'),MISE_TRUSTED_CONFIG_PATHS=str(root/'slots'),
        MISE_YES='1',VIBENCH_TEST_WORKERS='6',VIBENCH_TEST_UNLOCKED='1',
        # The root commands started here run here, whatever names a test machine.
        VIBENCH_TEST_LOCAL='1',VIBENCH_TEST_FRESH=fresh,VIBENCH_TEST_PASSED_DIR=str(root/'passed'),
        npm_config_manage_package_manager_versions='false')
    versions = ['node@24.18.0','bun@1.4.5','pnpm@10.15.0']
    os.environ['PATH'] = ':'.join([str(tools/'MISE_DATA_DIR'/'installs'/v.replace('@','/')/('' if v.startswith('pnpm@') else 'bin'))
        for v in versions]+[str(tools/'UV_PYTHON_BIN_DIR'),os.environ['PATH']])
    # One stamp per set of versions: they are installed side by side, and a branch on other versions keeps its own.
    stamp = tools/('ready '+' '.join(versions))
    if not stamp.exists():
        checked(['git','config','--global','user.name','Vibench tests'])
        checked(['git','config','--global','user.email','test@example.invalid'])
        checked(['mise','install',*versions])
        checked(['uv','python','install','--default','3.12'])
        stamp.touch()

def collect(slot):
    for folder in ('hosted','tunnel'):
        for file in (slot/'apps/e2e/tmp'/folder).rglob('*'):
            if file.suffix in ('.png','.log','.jsonl') and file.is_file() and not file.is_symlink():
                target = logs/slot.name/file.relative_to(slot)
                target.parent.mkdir(parents=True,exist_ok=True)
                shutil.copyfile(file,target)
    for folder in ['tmp/test-runs','apps/web/.vitest','apps/e2e/test-results','packages/noise/.vitest']:
        path = slot/folder
        if path.is_dir() and not path.is_symlink():
            shutil.copytree(path,logs/slot.name/folder,symlinks=True)

def run():
    alone = reserve()
    ticket.write_text(job+' '+group+' 运行中')
    launch(['/usr/bin/caffeinate','-i','-w',str(os.getpid())],root)
    setup = acquire('setup')
    install()
    slots = [restore(n) for n in lanes]
    setup.close()
    awake()
    ticket.write_text(job+' '+group+' 运行中')
    def test(slot,name):
        # test-lock.ts says in the summary what ran in the other lane and outside both. A job that runs alone holds
        # the other lane itself: the file that is not there says that nothing runs in it.
        os.environ['VIBENCH_TEST_OTHER_LANE'] = str(root/('none' if alone else f'{3-int(slot.name)}.lane'))
        return launch(['pnpm','test' if name=='unit' else 'test:'+name]+(['--changed',base] if base else []),slot)
    if group=='all':
        hosted = None if alone else test(slots[1],'hosted')
        codes = [wait(test(slots[0],name)) for name in ('unit','stories','deploy')]
        codes.append(wait(hosted or test(slots[1],'hosted')))
    else:
        codes = [wait(test(slots[0],group))]
    for slot in slots:
        collect(slot)
    if any(code<0 for code in codes):
        sys.exit('测试进程被信号终止')
    (logs/'exit').write_text(str(next((code for code in codes if code),0)))

def stop(*_):
    sys.exit(130)

for sig in (signal.SIGHUP,signal.SIGINT,signal.SIGTERM):
    signal.signal(sig,stop)
try:
    run()
finally:
    for sig in (signal.SIGHUP,signal.SIGINT,signal.SIGTERM):
        signal.signal(sig,signal.SIG_IGN)
    for child in children:
        if child.poll() is None:
            try:
                os.killpg(child.pid,signal.SIGTERM)
            except ProcessLookupError:
                continue
            try:
                child.wait(timeout=7)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid,signal.SIGKILL)
                child.wait()
    ticket.unlink(missing_ok=True)
PY
)" "$@"
