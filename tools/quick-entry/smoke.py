"""Synthetic local HTTP/PostgreSQL checks. Refuses every non-loopback destination; never prints tokens/passwords."""
import urllib.request,urllib.error,json,secrets,subprocess
from pathlib import Path
state=json.loads(Path('/private/tmp/urbano-quick-entry-local-state.json').read_text())
APP='http://127.0.0.1:60244';API='http://127.0.0.1:60245';checks=[]
def call(base,path,body=None,token=None,secondary=None,method=None):
 assert base in [APP,API]
 headers={'content-type':'application/json'}
 if base==API:headers['apikey']=state['anon']
 if token:headers['authorization']='Bearer '+token
 if secondary:headers['x-urbano-authorization']='Bearer '+secondary
 request=urllib.request.Request(base+path,headers=headers,data=json.dumps(body).encode() if body is not None else None,method=method or ('POST' if body is not None else 'GET'))
 try:r=urllib.request.urlopen(request,timeout=20)
 except urllib.error.HTTPError as e:r=e
 raw=r.read();return r.status,json.loads(raw) if raw else None

def sql(statement):
 r=subprocess.run(['docker','exec','-i','ug-qe-db','psql','-U','postgres','-v','ON_ERROR_STOP=1','-tA'],input=statement.encode(),capture_output=True)
 if r.returncode:raise AssertionError(r.stderr.decode()[-1200:])
 return r.stdout.decode().strip()
def check(name,passed):
 assert passed,name
 checks.append(name);print('PASS',name,flush=True)
def account(name):
 email=name+'-'+secrets.token_hex(3)+'@urbano-ensayo.test';pw='LocalOnly-'+secrets.token_hex(10)+'9'
 status,_=call(APP,'/api/gaming/quick-registration',{'email':email,'password':pw})
 check(name+' quick registration',status==201)
 status,data=call(API,'/auth/v1/token?grant_type=password',{'email':email,'password':pw})
 check(name+' password sign in',status==200 and bool(data.get('access_token')))
 return email,pw,data
# All accounts and administrative setup exist exclusively in the own disposable stack.
baseline_sessions=sql('select count(*) from sessions;')
email,pw,player=account('player');token=player['access_token'];uid=player['user']['id']
status,proof=call(APP,'/api/gaming/email-ownership',token=token)
check('provider administrative confirmation is not email proof',status==200 and proof['emailVerified'] is False)
status,_=call(APP,'/api/sessions',{'experience':'TRIVIA'},token)
check('ordinary account cannot create Trivia',status==403)
check('refusal did not create a Session',sql('select count(*) from sessions;')==baseline_sessions)
status,generic=call(APP,'/api/sessions',{},token)
check('unrelated generic Session creation preserved',status==201)
status,_=call(APP,f"/api/sessions/{generic['sessionId']}/capabilities",{'hostToken':generic['hostToken'],'capabilities':['TRIVIA']},token,token)
check('generic room cannot bypass Trivia permission',status==403)
status,_=call(APP,'/api/gaming/trivia/organizer',{'venueName':'Synthetic '+uid},token)
check('organizer request persists without granting access',status==200)
status,_=call(APP,'/api/gaming/trivia/organizer/review',token=token)
check('ordinary account cannot review requests',status==403)
# Verify through the actual provider one-use-code contract; only the local admin generates the synthetic fixture code.
status,link=call(API,'/auth/v1/admin/generate_link',{'type':'magiclink','email':email},state['service'])
check('local Auth issues a verification code',status==200 and bool(link.get('email_otp')))
status,_=call(APP,'/api/gaming/email-ownership',{'email':email,'code':link['email_otp']})
check('valid provider code records email ownership',status==200)
status,proof=call(APP,'/api/gaming/email-ownership',token=token)
check('ownership read is fresh with old access token',status==200 and proof['emailVerified'] is True)
status,_=call(APP,'/api/gaming/email-ownership',{'email':email,'code':link['email_otp']})
check('one-use code cannot be replayed',status==400)
# Synthetic governance fixture uses the existing authority class, not a new role.
admin_email,admin_pw,admin=account('admin');admin_uid=admin['user']['id'];admin_token=admin['access_token']
status,link=call(API,'/auth/v1/admin/generate_link',{'type':'magiclink','email':admin_email},state['service'])
status,_=call(APP,'/api/gaming/email-ownership',{'email':admin_email,'code':link['email_otp']})
check('administrator proves email too',status==200)
admin_member=sql(f"select gaming_member_id from gaming_members where auth_user_id='{admin_uid}';")
sql(f"insert into authority_grants(gaming_member_id,authority_class,granted_by) values('{admin_member}','PRODUCT_GOVERNANCE',null);")
status,review=call(APP,'/api/gaming/trivia/organizer/review',token=admin_token)
check('existing governance may review Trivia requests',status==200 and any(r['venue_name']=='Synthetic '+uid for r in review['requests']))
request_row=next(r for r in review['requests'] if r['venue_name']=='Synthetic '+uid)
check('admin sees exact applicant email and verification evidence',request_row['applicant_email']==email and request_row['applicant_email_verified'] is True)
request_id=request_row['request_id']
status,_=call(APP,'/api/gaming/trivia/organizer/review',{'requestId':request_id,'decision':'APPROVE'},admin_token)
check('explicit admin approval succeeds',status==200)
status,room=call(APP,'/api/sessions',{'experience':'TRIVIA'},token)
check('approved organizer creates room',status==201)
sid=room['sessionId'];ht=room['hostToken'];code=room['roomCode']
status,_=call(APP,f'/api/sessions/{sid}/capabilities',{'hostToken':ht,'capabilities':['TRIVIA']},token,token)
check('approved owner declares Trivia',status==200)
status,_=call(APP,f'/api/sessions/{code}/join',{'displayName':'Guest'})
check('Guest cannot join Trivia',status==401)
_,_,second=account('participant');second_token=second['access_token']
status,seat=call(APP,f'/api/sessions/{code}/join',{},second_token)
check('unverified account may join Trivia',status==201)
status,_=call(APP,f'/api/sessions/{sid}/prepared-questions',{'hostToken':ht,'questions':[{'promptText':'Local synthetic question','options':['Yes','No'],'correctOptionIndex':0}]},token,token)
check('approved owner prepares question',status==200 or status==201)
status,_=call(APP,f'/api/sessions/{sid}/submit',{'text':'0'},seat['participantToken'])
check('seat token alone cannot submit Trivia',status==401)
status,_=call(APP,f'/api/sessions/{sid}/submit',{'text':'0'},seat['participantToken'],token)
check('another account cannot use that seat',status==403)
status,_=call(APP,f'/api/sessions/{sid}/submit',{'text':'0'},seat['participantToken'],second_token)
check('own unverified account passes identity but closed question rejects',status==409)
# A complete question accepts an answer from a new account without email proof.
question_id=sql(f"select prepared_question_id from prepared_questions where session_id='{sid}' limit 1;")
status,_=call(APP,f'/api/sessions/{sid}/lock',{'hostToken':ht},token,token)
check('approved host locks lobby',status==200)
status,_=call(APP,f'/api/sessions/{sid}/start',{'hostToken':ht,'preparedQuestionId':question_id},token,token)
check('approved host starts question',status==200)
status,_=call(APP,f'/api/sessions/{sid}/submit',{'text':'0'},seat['participantToken'],second_token)
check('new unverified account submits answer',status==200 or status==201)
status,_=call(APP,f'/api/sessions/{sid}/close-submissions',{'hostToken':ht},token,token)
check('approved host closes submissions',status==200)
status,_=call(APP,f'/api/sessions/{sid}/reveal',{'hostToken':ht},token,token)
check('approved host reveals answer',status==200)
# Revocation must stop the old host token on the HTTP and database paths.
status,_=call(APP,'/api/gaming/trivia/organizer/review',{'requestId':request_id,'decision':'REVOKE'},admin_token)
check('admin revokes organizer',status==200)
status,_=call(APP,f'/api/sessions/{sid}/lock',{'hostToken':ht},token,token)
check('revocation defeats an existing host token',status==403)
try:sql(f"update sessions set state='LOBBY_LOCKED' where session_id='{sid}';");blocked=False
except AssertionError as e:blocked='TRIVIA_ORGANIZER_REQUIRED' in str(e)
check('database also blocks revoked organizer',blocked)
status,_=call(API,'/rest/v1/trivia_host_authorizations',token=state['anon'])
check('public client cannot read organizer grants',status in (401,403))
# Exercise the installed redemption guard with actual Auth rows; transaction is rolled back.
second_member=sql(f"select gaming_member_id from gaming_members where auth_user_id='{second['user']['id']}';")
player_member=sql(f"select gaming_member_id from gaming_members where auth_user_id='{uid}';")
probe=sql(f"""begin;
create temporary table qe_redemption_probe(gaming_member_id uuid,redeemed_at timestamptz);
create trigger qe_prize_guard before update of redeemed_at on qe_redemption_probe for each row execute function public.guard_prize_email_ownership();
insert into qe_redemption_probe values('{second_member}',null),('{player_member}',null);
do $$ begin
 begin update qe_redemption_probe set redeemed_at=now() where gaming_member_id='{second_member}';
 raise exception 'UNVERIFIED_REDEMPTION_ACCEPTED';
 exception when raise_exception then if sqlerrm <> 'VERIFIED_EMAIL_REQUIRED' then raise; end if; end;
end $$;
update qe_redemption_probe set redeemed_at=now() where gaming_member_id='{player_member}';
select 'PROOF_OK' where (select count(*) from qe_redemption_probe where redeemed_at is not null)=1;
rollback;""")
check('installed prize guard requires real email proof and allows verified member','PROOF_OK' in probe)
check('prize table has installed ownership trigger',sql("select count(*) from pg_trigger where tgrelid='public.prize_qualifications'::regclass and tgname='prize_email_ownership' and not tgisinternal;")=='1')
# Email-change proof never carries over.
status,_=call(API,'/auth/v1/admin/users/'+uid,{'email':'changed-'+secrets.token_hex(3)+'@urbano-ensayo.test'},state['service'],method='PUT')
check('synthetic email change applied',status==200)
status,proof=call(APP,'/api/gaming/email-ownership',token=token)
check('old email proof does not verify the new address',status==200 and proof['emailVerified'] is False)
Path('/private/tmp/urbano-quick-entry-smoke-results.json').write_text(json.dumps({'passed':len(checks),'checks':checks},indent=2))
print('Total checks:',len(checks))
