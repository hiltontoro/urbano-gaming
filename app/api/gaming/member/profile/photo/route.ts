import {profileIdentity,profileReply,profileHeaders} from '@/lib/gaming/profile/access';
import {normalizeProfilePhoto,PHOTO_INPUT_MAX} from '@/lib/gaming/profile/photo';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const bucket='urbano-member-profile-photos';
async function own(request:Request){
 const a=await profileIdentity(request);if(a.response)return a;
 try{const {data,error}=await a.client!.from('gaming_members').select('gaming_member_id').eq('auth_user_id',a.user!.id).maybeSingle();if(error)return {response:profileReply(503,{error:'Photo unavailable'})};if(!data)return {response:profileReply(403,{error:'Complete your profile first'})};return {...a,path:data.gaming_member_id+'/profile.jpg'};}catch{return {response:profileReply(503,{error:'Photo unavailable'})};}
}
export async function GET(request:Request){const a=await own(request);if(a.response)return a.response;
 try{const {data,error}=await a.client!.storage.from(bucket).download(a.path!);if(error||!data)return profileReply(error&&['404','400'].includes(String(error.statusCode))?404:503,{error:'Photo unavailable'});const bytes=await data.arrayBuffer();return new Response(bytes,{headers:{...profileHeaders,'Content-Type':'image/jpeg','X-Content-Type-Options':'nosniff','Content-Disposition':'inline; filename="profile.jpg"'}});}catch{return profileReply(503,{error:'Photo unavailable'});}}
export async function PUT(request:Request){const a=await own(request);if(a.response)return a.response;
 if(!['image/jpeg','image/png','image/webp'].includes(request.headers.get('content-type')||''))return profileReply(415,{error:'Use JPEG, PNG or WebP'});
 if(Number(request.headers.get('content-length'))>PHOTO_INPUT_MAX)return profileReply(413,{error:'Photo too large'});
 let image:Buffer;try{const reader=request.body?.getReader();if(!reader)return profileReply(400,{error:'Photo required'});let size=0;const chunks:Uint8Array[]=[];while(true){const next=await reader.read();if(next.done)break;size+=next.value.length;if(size>PHOTO_INPUT_MAX){await reader.cancel();return profileReply(413,{error:'Photo too large'});}chunks.push(next.value);}image=await normalizeProfilePhoto(Buffer.concat(chunks));}catch{return profileReply(400,{error:'Invalid photo'});}
 try{const {error}=await a.client!.storage.from(bucket).upload(a.path!,image,{contentType:'image/jpeg',upsert:true,cacheControl:'0'});if(error)return profileReply(503,{error:'Photo could not be saved'});return profileReply(200,{saved:true});}catch{return profileReply(503,{error:'Photo save could not be confirmed'});}}
export async function DELETE(request:Request){const a=await own(request);if(a.response)return a.response;try{const {error}=await a.client!.storage.from(bucket).remove([a.path!]);return profileReply(error?503:200,error?{error:'Photo could not be removed'}:{removed:true});}catch{return profileReply(503,{error:'Photo removal could not be confirmed'});}}
