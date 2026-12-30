// Only the daemon's own home determines the script path. The mounted prompt
// supplies expected values for comparison only. Never relay provider diagnostics.
export const quotaSource = String.raw`
import datetime,subprocess,shutil

def require(ok):
 if not ok: raise ValueError()

def read_status():
 home=Path(os.environ.get('PASEO_HOME') or Path.home()/'.paseo')
 require(home.is_absolute() and home.parent!=home and home.resolve(strict=True)==home and Path(o['home'])==home)
 env=os.environ.copy()
 for name in ('PASEO_HOST','NODE_OPTIONS','NODE_PATH','PYTHONPATH','PYTHONHOME'):
  env.pop(name,None)
 env['PASEO_HOME']=str(home)
 env['PATH']=os.pathsep.join(p for p in env.get('PATH','').split(os.pathsep) if Path(p).is_absolute())
 def call(cmd,timeout):
  result=subprocess.run(cmd,stdin=subprocess.DEVNULL,capture_output=True,check=True,cwd=home,timeout=timeout,env=env)
  return json.loads(result.stdout)
 cli=shutil.which('paseo',path=env['PATH'])
 require(cli and Path(cli).is_absolute())
 if cli.lower().endswith(('.cmd','.bat')):
  require(not re.search(r'[&|<>^%!\r\n"]',cli+str(home)))
 status=call([cli,'daemon','status','--home',str(home),'--json'],10)
 require(status['connectedDaemon']=='reachable' and status['serverId']==o['serverId'] and Path(status['home'])==home)
 root=home/'shared-config'
 def checked(path):
  require(path.resolve(strict=True)==path and path.is_file() and path.stat().st_nlink==1)
  return path
 pending=root/'pending.json'
 require(not pending.exists())
 marker=checked(root/'installed.json')
 record=json.loads(marker.read_text(encoding='utf-8'))
 digest=record['digest']
 require(record['version']==2 and digest==o['digest'] and re.fullmatch('[0-9a-f]{64}',digest))
 require(isinstance(record['skills'],list) and 'paseo-engineering' in record['skills'])
 skill=root/'releases'/digest/'skills'/'paseo-engineering'
 checked(skill/'SKILL.md')
 script=checked(skill/'scripts'/'quota_status.py')
 require(not any(p.is_symlink() for p in script.parent.rglob('*')))
 # -I excludes the working directory, PYTHONPATH and user site. Add only the verified sibling modules.
 run="import sys,runpy;sys.path.append(sys.argv.pop(1));sys.argv.pop(0);runpy.run_path(sys.argv[0],run_name='__main__')"
 args=['--refresh','--json'] if o['refresh'] else ['--json']
 data=call([sys.executable,'-ISB','-c',run,str(script.parent),str(script),*args],60)
 require(not pending.exists() and json.loads(checked(marker).read_text(encoding='utf-8'))==record)
 require(isinstance(data,dict) and set(data)=={'version','pools'} and type(data['version']) is int and data['version']==1)
 require(isinstance(data['pools'],list) and len(data['pools'])<=64)
 seen=set()
 for row in data['pools']:
  require(isinstance(row,dict) and set(row)=={'source','pool','state','fetchedAt','expiresAt'})
  src,pool=row['source'],row['pool']
  require(isinstance(src,str) and isinstance(pool,str))
  require(bool(re.fullmatch(r'[a-z0-9][a-z0-9._-]{0,63}',src,re.ASCII)))
  require(src not in ('acp','__proto__','constructor','prototype'))
  require(pool in ('gemini','3p') if src=='antigravity' else pool==src)
  pair=(src,pool)
  require(pair not in seen)
  seen.add(pair)
  require(isinstance(row['state'],str) and row['state'] in ('unknown','exhausted','available'))
  for key in ('fetchedAt','expiresAt'):
   if row[key] is None: continue
   require(isinstance(row[key],str) and bool(re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)',row[key],re.ASCII)))
   datetime.datetime.fromisoformat(row[key][:19])
 return {'serverId':status['serverId'],'projection':data}

try: payload=read_status()
except Exception: payload=None
emit(payload)
`;
