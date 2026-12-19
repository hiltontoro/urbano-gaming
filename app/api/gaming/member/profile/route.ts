import { NextResponse } from 'next/server';
import {profileIdentity as identity} from '@/lib/gaming/profile/access';
import { parseProfileInput as parseLegacyProfileInput } from '@/lib/gaming/profile/legacyPreferences';
import { parseProfileInput } from '@/lib/gaming/profile/preferences';
export const dynamic = 'force-dynamic';
const headers = {'Cache-Control':'no-store, max-age=0',Vary:'Authorization'};
const reply=(status:number,body:unknown)=>NextResponse.json(body,{status,headers});

function result(data:unknown,v2=false) {
 const row=Array.isArray(data)?data[0]:null;
 if(!row)return reply(403,{error:'Complete your account first'});
 return reply(200,{profile:{displayName:row.display_name,phone:row.phone,...(v2?{favoriteTeams:row.favorite_teams,birthDate:row.birth_date}:{favoriteTeam:row.favorite_team,age:row.age,ageReportedAt:row.age_reported_at}),favoriteFood:row.favorite_food,sex:row.sex,musicGenres:row.music_genres,gameCategories:row.game_categories,favoriteGames:row.favorite_games,revision:row.revision,phoneVerified:false}});
}
export async function GET(request:Request) {
 const a=await identity(request);if(a.response)return a.response;
 try {const {data,error}=await a.client!.rpc(request.headers.get('x-profile-schema')==='2'?'get_gaming_member_profile_preferences_v2':'get_gaming_member_profile_preferences',{p_auth_user_id:a.user!.id});if(error)return reply(503,{error:'Profile unavailable'});return result(data,request.headers.get('x-profile-schema')==='2');}catch{return reply(503,{error:'Profile unavailable'});}
}
export async function PATCH(request:Request) {
 const a=await identity(request);if(a.response)return a.response;
 const v2=request.headers.get('x-profile-schema')==='2';
 let input;try {const raw=await request.text();if(raw.length>4096)return reply(413,{error:'Profile too large'});input=(v2?parseProfileInput:parseLegacyProfileInput)(JSON.parse(raw));}catch{return reply(400,{error:'Check the name (1–40 characters), international phone number, and preferences (up to 80 characters).'})}
 try {const {data,error}=await a.client!.rpc(v2?'update_gaming_member_profile_preferences_v2':'update_gaming_member_profile_preferences',{p_auth_user_id:a.user!.id,p_display_name:input.displayName,p_phone:input.phone,...('favoriteTeams' in input?{p_favorite_teams:input.favoriteTeams,p_birth_date:input.birthDate}:{p_favorite_team:input.favoriteTeam,p_age:input.age}),p_favorite_food:input.favoriteFood,p_sex:input.sex,p_music_genres:input.musicGenres,p_game_categories:input.gameCategories,p_favorite_games:input.favoriteGames,p_revision:input.revision});
 if(error)return reply(error.code==='40001'?409:error.code==='P0002'?403:['22023','23514'].includes(error.code)?400:503,{error:error.code==='40001'?'Your profile changed. Reload before saving.':'Could not save profile'});
 return result(data,request.headers.get('x-profile-schema')==='2');
 }catch{return reply(503,{error:'Could not confirm save. Reload to check before trying again.'});}
}
