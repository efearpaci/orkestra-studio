#!/usr/bin/env python3
"""Compact, local Orkestra experience. Only Astra supplies verified observations."""
import argparse, contextlib, datetime, json, os, re, tempfile, time
from pathlib import Path
from statistics import median
from collections import Counter

if os.name=='nt':
    import msvcrt
else:
    import fcntl

root=Path(__file__).resolve().parent
memory=root/'experience.json'
levels={'helium':('medium','high','xhigh'),'opus':('medium',),
        'astra':('low','medium','high','xhigh','max','unknown')}
def number(s):
    v=int(s)
    if v<0: raise argparse.ArgumentTypeError('Expected a nonnegative count')
    return v
def load():
    if not memory.exists():return []
    data=json.loads(memory.read_text(encoding='utf-8'))
    if not isinstance(data,list):raise ValueError('Invalid experience file')
    return data
@contextlib.contextmanager
def file_lock(path,timeout=30.0):
    if os.name=='nt':
        with path.open('a+b') as lock:
            lock.seek(0,os.SEEK_END)
            if lock.tell()==0:
                lock.write(b'\0')
                lock.flush()
            deadline=time.monotonic()+timeout
            while True:
                lock.seek(0)
                try:
                    msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
                    break
                except OSError:
                    if time.monotonic()>=deadline:
                        raise TimeoutError('Timed out acquiring experience lock')
                    time.sleep(0.05)
            try:
                yield
            finally:
                lock.seek(0)
                msvcrt.locking(lock.fileno(),msvcrt.LK_UNLCK,1)
    else:
        with path.open('a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            yield
def write(row):
    if os.name!='nt': os.umask(0o077)
    with file_lock(root/'.learn.lock'):
        rows=load()+[row]
        with tempfile.NamedTemporaryFile('w',encoding='utf-8',dir=root,delete=False) as tmp:
            json.dump(rows[-300:],tmp,ensure_ascii=False,indent=1)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name,memory)
    print('Recorded',row['area'],row['model'],row['effort'],row['result'])
def show(area,brief):
    groups={}
    for r in reversed(load()):
        if area and r['area']!=area:continue
        groups.setdefault((r['area'],r['model'],r['effort']),[]).append(r)
    if not groups:print('No comparable experience yet.')
    for key,rows in list(groups.items())[:12 if brief else None]:
        tally=Counter(r['result'] for r in rows)
        parts=['/'.join(key),'n='+str(len(rows))]+[k+'='+str(v) for k,v in tally.items()]
        for field in ('tokens','seconds'):
            nums=[r[field] for r in rows if r.get(field)!=None]
            if nums:parts.append('median '+field+'='+str(median(nums))+' (n='+str(len(nums))+')')
        print(' '.join(parts))
        lessons=dict.fromkeys(r['lesson'] for r in rows if r['lesson'])
        for lesson in list(lessons)[:(4 if area else 2) if brief else None]:print('  '+lesson)
def main():
    parser=argparse.ArgumentParser()
    modes=parser.add_subparsers(dest='op',required=True)
    view=modes.add_parser('show')
    view.add_argument('--brief',action='store_true')
    view.add_argument('area',nargs='?')
    record=modes.add_parser('record')
    for field in ('area','model','effort'):record.add_argument(field)
    record.add_argument('result',choices=['pass','rework','fail','partial'])
    record.add_argument('lesson')
    for field in ('tokens','seconds'):record.add_argument('--'+field,type=number)
    a=parser.parse_args()
    if a.op=='show':return show(a.area,a.brief)
    if a.effort not in levels.get(a.model,()): parser.error('Invalid model or effort')
    if not re.fullmatch('[a-z][a-z-]{1,30}',a.area):parser.error('Use a generic task area')
    if len(a.lesson)>180 or not a.lesson.isprintable() or re.search(r'[/\\@<>`]|https?:|\b(?:sk-|ghp_|AKIA)|[A-Za-z0-9_=-]{32,}',a.lesson):
        parser.error('Use a short, anonymous plain-text observation')
    row={k:v for k,v in vars(a).items() if k!='op' and v!=None}
    if row['lesson']=='-':row['lesson']=''
    row['date']=datetime.date.today().isoformat()
    write(row)
if __name__=='__main__':main()
