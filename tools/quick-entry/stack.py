"""Own disposable loopback-only integration stack. Does not read any existing environment or project credentials."""
from pathlib import Path
import subprocess, secrets, json, time, base64, hmac, hashlib, sys, os
root=Path(__file__).resolve().parents[2]
state_path=Path('/private/tmp/urbano-quick-entry-local-state.json')
def docker(*args,**kw):return subprocess.run(['docker',*args],check=True,capture_output=True,**kw)
def jwt(secret,role):
 enc=lambda b:base64.urlsafe_b64encode(b).rstrip(b'=')
 a=enc(b'{"alg":"HS256","typ":"JWT"}')+b'.'+enc(json.dumps({'role':role,'iss':'supabase','exp':int(time.time())+86400*3}).encode())
 return (a+b'.'+enc(hmac.new(secret.encode(),a,hashlib.sha256).digest())).decode()
if sys.argv[1]=='prepare':
 if state_path.exists():raise SystemExit('Own state already exists; use existing resources, do not overwrite.')
 state={'password':secrets.token_urlsafe(30),'jwt_secret':secrets.token_urlsafe(40)}
 state['anon']=jwt(state['jwt_secret'],'anon');state['service']=jwt(state['jwt_secret'],'service_role')
 state_path.write_text(json.dumps(state));state_path.chmod(0o600)
 docker('network','create','ug-qe-net')
 docker('run','-d','--name','ug-qe-db','--network','ug-qe-net','-p','127.0.0.1:60240:5432','-e','POSTGRES_PASSWORD='+state['password'],'public.ecr.aws/supabase/postgres:17.11.0.004')
 for _ in range(60):
  try:docker('exec','ug-qe-db','pg_isready','-U','postgres');break
  except subprocess.CalledProcessError:time.sleep(1)
 docker('exec','-i','ug-qe-db','psql','-U','supabase_admin','-d','postgres','-v','ON_ERROR_STOP=1',input=("alter role supabase_auth_admin password '"+state['password']+"';").encode())
 # Auth owns its schema; only synthetic local accounts will be created.
 auth_env={'GOTRUE_API_HOST':'0.0.0.0','GOTRUE_API_PORT':'9999','API_EXTERNAL_URL':'http://127.0.0.1:60245/auth/v1','GOTRUE_SITE_URL':'http://127.0.0.1:60244','GOTRUE_DB_DRIVER':'postgres','GOTRUE_DB_DATABASE_URL':f"postgres://supabase_auth_admin:{state['password']}@ug-qe-db:5432/postgres",'GOTRUE_JWT_SECRET':state['jwt_secret'],'GOTRUE_JWT_EXP':'3600','GOTRUE_JWT_ADMIN_ROLES':'service_role','GOTRUE_JWT_AUD':'authenticated','GOTRUE_JWT_DEFAULT_GROUP_NAME':'authenticated','GOTRUE_DISABLE_SIGNUP':'false','GOTRUE_EXTERNAL_EMAIL_ENABLED':'true','GOTRUE_MAILER_AUTOCONFIRM':'false','GOTRUE_SMTP_HOST':'ug-qe-mail','GOTRUE_SMTP_PORT':'1025','GOTRUE_SMTP_ADMIN_EMAIL':'noreply@urbano-ensayo.test','GOTRUE_SMTP_SENDER_NAME':'URBANO local','GOTRUE_MAILER_OTP_LENGTH':'6','GOTRUE_MAILER_OTP_EXP':'600','GOTRUE_MAILER_TEMPLATES_MAGIC_LINK':'http://ug-qe-mail:8025/unused'}
 # Default local templates use the link; the tests retrieve its token hash through the local mailbox only.
 auth_env.pop('GOTRUE_MAILER_TEMPLATES_MAGIC_LINK')
 docker('run','-d','--name','ug-qe-mail','--network','ug-qe-net','-p','127.0.0.1:60243:8025','public.ecr.aws/supabase/mailpit:v1.31.3')
 args=['run','-d','--name','ug-qe-auth','--network','ug-qe-net','-p','127.0.0.1:60241:9999']
 for k,v in auth_env.items():args+=['-e',k+'='+v]
 docker(*args,'public.ecr.aws/supabase/gotrue:v2.197.0')
 for _ in range(60):
  check=docker('exec','ug-qe-db','psql','-U','postgres','-tAc',"select to_regclass('auth.users') is not null;").stdout.decode().strip()
  if check=='t':break
  time.sleep(1)
 for p in sorted((root/'supabase/migrations').glob('*.sql')):
  try:docker('exec','-i','ug-qe-db','psql','-U','postgres','-v','ON_ERROR_STOP=1',input=p.read_bytes())
  except subprocess.CalledProcessError as e:
   print('Migration failed:',p.name);print(e.stderr.decode()[-2500:]);raise SystemExit(1)
 rest_env={'PGRST_DB_URI':f"postgres://postgres:{state['password']}@ug-qe-db:5432/postgres",'PGRST_DB_SCHEMAS':'public','PGRST_DB_ANON_ROLE':'anon','PGRST_JWT_SECRET':state['jwt_secret'],'PGRST_DB_MAX_ROWS':'1000'}
 args=['run','-d','--name','ug-qe-rest','--network','ug-qe-net','-p','127.0.0.1:60242:3000']
 for k,v in rest_env.items():args+=['-e',k+'='+v]
 docker(*args,'public.ecr.aws/supabase/postgrest:v16.4')
 print('Own local stack prepared; secret state stored with mode 0600. No hosted connection.')
elif sys.argv[1]=='app':
 state=json.loads(state_path.read_text());env=os.environ.copy();env.update({'SUPABASE_URL':'http://127.0.0.1:60245','SUPABASE_SERVICE_ROLE_KEY':state['service'],'SUPABASE_ANON_KEY':state['anon'],'NEXT_TELEMETRY_DISABLED':'1','URBANO_QUICK_ENTRY':'enabled'})
 os.execve(str(root/'node_modules/.bin/next'),['next','start','-H','127.0.0.1','-p','60244'],env)
elif sys.argv[1]=='gateway':
 import http.server,urllib.request,urllib.error
 class Proxy(http.server.BaseHTTPRequestHandler):
  def log_message(self,*args):pass
  def do_GET(self):self.proxy()
  def do_POST(self):self.proxy()
  def do_PATCH(self):self.proxy()
  def do_PUT(self):self.proxy()
  def do_DELETE(self):self.proxy()
  def proxy(self):
   prefix,port=('/auth/v1',60241) if self.path.startswith('/auth/v1') else ('/rest/v1',60242)
   if not self.path.startswith(prefix):self.send_error(404);return
   headers={k:v for k,v in self.headers.items() if k.lower() not in ('host','content-length','connection')}
   data=self.rfile.read(int(self.headers.get('content-length','0'))) if self.command!='GET' else None
   try:r=urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:'+str(port)+self.path[len(prefix):],data=data,headers=headers,method=self.command))
   except urllib.error.HTTPError as e:r=e
   except urllib.error.URLError:
    self.send_error(503);return
   self.send_response(r.status)
   for k,v in r.headers.items():
    if k.lower() not in ('content-length','connection','transfer-encoding'):self.send_header(k,v)
   self.end_headers();self.wfile.write(r.read())
 print('Own local gateway listening on 60245',flush=True);http.server.ThreadingHTTPServer(('127.0.0.1',60245),Proxy).serve_forever()
