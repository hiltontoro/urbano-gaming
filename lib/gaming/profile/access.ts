import {NextResponse} from 'next/server';
import {createClient} from '@supabase/supabase-js';
export const profileHeaders={'Cache-Control':'no-store, max-age=0',Vary:'Authorization'};
export const profileReply=(status:number,body:unknown)=>NextResponse.json(body,{status,headers:profileHeaders});
export async function profileIdentity(request:Request) {
 const bearer=/^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization')||'');
 if(!bearer)return {response:profileReply(401,{error:'Authentication required'})};
 const url=process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!url||!key)return {response:profileReply(503,{error:'Profile unavailable'})};
 try {
 const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(input,init)=>fetch(input,{...init,cache:'no-store'})}});
 const {data,error}=await client.auth.getUser(bearer[1]);
 if(error||!data.user||data.user.is_anonymous)return {response:profileReply(401,{error:'Authentication required'})};
 return {client,user:data.user};
 }catch{return {response:profileReply(503,{error:'Profile unavailable'})};}
}
