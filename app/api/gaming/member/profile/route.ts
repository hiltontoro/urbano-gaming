import { NextResponse } from 'next/server';
import {profileIdentity as identity} from '@/lib/gaming/profile/access';
import { cleanDisplayName, isDisplayNameTaken } from '@/lib/gaming/displayName';
import { NAME_PROBLEM_MESSAGE, usernameProblem } from '@/lib/gaming/nameRules';
import { parseProfileInput as parseLegacyProfileInput } from '@/lib/gaming/profile/legacyPreferences';
import { parseProfileInput, parseRankedProfileInput } from '@/lib/gaming/profile/preferences';
export const dynamic = 'force-dynamic';
const headers = {'Cache-Control':'no-store, max-age=0',Vary:'Authorization'};
const reply=(status:number,body:unknown)=>NextResponse.json(body,{status,headers});

// X-Profile-Schema: none = first shape, 2 = teams and birth date, 3 = 2 plus food in order of preference (favoriteFoods, otherFood, orderSaved).
const schemaOf=(request:Request)=>{const asked=request.headers.get('x-profile-schema');return asked==='2'||asked==='3'?asked:'1';};
const READ={1:'get_gaming_member_profile_preferences',2:'get_gaming_member_profile_preferences_v2',3:'get_gaming_member_profile_preferences_v3'} as const;
const SAVE={1:'update_gaming_member_profile_preferences',2:'update_gaming_member_profile_preferences_v2',3:'update_gaming_member_profile_preferences_v3'} as const;
const PARSE={1:parseLegacyProfileInput,2:parseProfileInput,3:parseRankedProfileInput} as const;

function result(data:unknown,schema:'1'|'2'|'3') {
 const row=Array.isArray(data)?data[0]:null;
 if(!row)return reply(403,{error:'Complete your account first'});
 return reply(200,{profile:{displayName:row.display_name,phone:row.phone,...(schema==='1'?{favoriteTeam:row.favorite_team,age:row.age,ageReportedAt:row.age_reported_at}:{favoriteTeams:row.favorite_teams,birthDate:row.birth_date}),...(schema==='3'?{favoriteFoods:row.favorite_foods,otherFood:row.other_food,orderSaved:row.order_saved}:{}),favoriteFood:row.favorite_food,sex:row.sex,musicGenres:row.music_genres,gameCategories:row.game_categories,favoriteGames:row.favorite_games,revision:row.revision,phoneVerified:false}});
}
export async function GET(request:Request) {
 const a=await identity(request);if(a.response)return a.response;
 const schema=schemaOf(request);
 try {const {data,error}=await a.client!.rpc(READ[schema],{p_auth_user_id:a.user!.id});if(error)return reply(503,{error:'Profile unavailable'});return result(data,schema);}catch{return reply(503,{error:'Profile unavailable'});}
}
export async function PATCH(request:Request) {
 const a=await identity(request);if(a.response)return a.response;
 const schema=schemaOf(request);
 let input;try {const raw=await request.text();if(raw.length>4096)return reply(413,{error:'Profile too large'});input=PARSE[schema](JSON.parse(raw));}catch{return reply(400,{error:'Check the name (1–40 characters), international phone number, and preferences (up to 80 characters).'})}
 // Only a name that changes is checked: an account keeps the one it has. Every save sends the name, so the stored one is read
 // when the name sent would not be accepted today.
 const problem=usernameProblem(input.displayName);
 if(problem){
  try {const {data,error}=await a.client!.rpc(READ[schema],{p_auth_user_id:a.user!.id});if(error)return reply(503,{error:'Profile unavailable'});
   const row=Array.isArray(data)?data[0]:null;if(!row)return reply(403,{error:'Complete your account first'});
   // A tab that is behind is told so, as before: the old name it still holds is not a rename.
   if(Number(row.revision)!==input.revision)return reply(409,{error:'Your profile changed. Reload before saving.'});
   if(cleanDisplayName(String(row.display_name))!==input.displayName)return reply(400,{error:NAME_PROBLEM_MESSAGE[problem],code:problem});
  }catch{return reply(503,{error:'Profile unavailable'});}
 }
 try {const {data,error}=await a.client!.rpc(SAVE[schema],{p_auth_user_id:a.user!.id,p_display_name:input.displayName,p_phone:input.phone,...('favoriteTeams' in input?{p_favorite_teams:input.favoriteTeams,p_birth_date:input.birthDate}:{p_favorite_team:input.favoriteTeam,p_age:input.age}),...('favoriteFoods' in input?{p_favorite_foods:input.favoriteFoods,p_other_food:input.otherFood,p_order_confirmed:input.orderConfirmed}:{p_favorite_food:input.favoriteFood}),p_sex:input.sex,p_music_genres:input.musicGenres,p_game_categories:input.gameCategories,p_favorite_games:input.favoriteGames,p_revision:input.revision});
 if(error&&isDisplayNameTaken(error))return reply(409,{error:'That display name is already in use.',code:'DISPLAY_NAME_TAKEN'});
 if(error)return reply(error.code==='40001'?409:error.code==='P0002'?403:['22023','23514'].includes(error.code)?400:503,{error:error.code==='40001'?'Your profile changed. Reload before saving.':'Could not save profile'});
 return result(data,schema);
 }catch{return reply(503,{error:'Could not confirm save. Reload to check before trying again.'});}
}
