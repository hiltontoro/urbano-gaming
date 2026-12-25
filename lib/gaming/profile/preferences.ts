import { cleanDisplayName, isShowableName } from '../displayName';
export const MUSIC_GENRES=['pop','rock','reggaeton','latin','electronic','hip_hop','salsa_bachata','regional','other'] as const;
export const GAME_CATEGORIES=['trivia','sports','cards','strategy','racing','party','puzzle','action','other'] as const;
export const FOOD_CHOICES=['pizza','burgers','grill','sushi','honduran','other'] as const;
export type ProfileInput={displayName:string;phone:string|null;sex:string|null;birthDate:string|null;favoriteTeams:string[];favoriteFood:string|null;musicGenres:string[];gameCategories:string[];favoriteGames:string|null;revision:number};
// A list the person picked, kept in the order sent: the first entry is the favourite.
function choices(list:unknown,key:string,allowed:readonly string[]):string[]{if(!Array.isArray(list)||list.some(x=>typeof x!=='string'||!allowed.includes(x))||new Set(list).size!==list.length)throw new Error('Invalid '+key);return list;}
export function parseProfileInput(value:unknown):ProfileInput {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid profile');
 const v=value as Record<string,unknown>;
 const keys=['displayName','phone','sex','birthDate','favoriteTeams','favoriteFood','musicGenres','gameCategories','favoriteGames','revision'];
 if(Object.keys(v).some(k=>!keys.includes(k))||keys.some(k=>!(k in v)))throw new Error('Invalid fields');
 function text(key:string,max:number,required=false,raw:unknown=v[key]):string|null {if(raw===null&&!required)return null;if(typeof raw!=='string')throw new Error('Invalid '+key);const result=raw.trim();if(/\p{Cc}/u.test(result)||[...result].length>max||(required&&!result))throw new Error('Invalid '+key);return result||null;}
 const displayName=text('displayName',40,true,typeof v.displayName==='string'?cleanDisplayName(v.displayName):v.displayName)!;
 if(!isShowableName(displayName))throw new Error('Invalid displayName');
 let phone=text('phone',40);if(phone){phone=phone.replace(/[\s().-]/g,'').replace(/^00/,'+');if(!/^\+[1-9]\d{6,14}$/.test(phone))throw new Error('Invalid international phone');}
 const sex=text('sex',32);if(sex&&!['female','male','other','prefer_not_to_say'].includes(sex))throw new Error('Invalid sex');
 const birthDate=text('birthDate',10);
 if(birthDate){const d=new Date(birthDate+'T12:00:00Z');const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Tegucigalpa',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());if(!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)||isNaN(d.valueOf())||d.toISOString().slice(0,10)!==birthDate||birthDate<'1900-01-01'||birthDate>today)throw new Error('Invalid birth date');}
 const teams=v.favoriteTeams;if(!Array.isArray(teams)||teams.length>10||teams.some(x=>typeof x!=='string'||!x.trim()||[...x.trim()].length>80||/\p{Cc}/u.test(x)))throw new Error('Invalid teams');
 const favoriteTeams=teams.map(x=>x.trim());if(new Set(favoriteTeams.map(x=>x.toLowerCase())).size!==favoriteTeams.length)throw new Error('Duplicate teams');

 if(!Number.isSafeInteger(v.revision)||Number(v.revision)<0||Number(v.revision)>2147483646)throw new Error('Invalid revision');
 return {displayName,phone,sex,birthDate,favoriteTeams,favoriteFood:text('favoriteFood',80),musicGenres:choices(v.musicGenres,'musicGenres',MUSIC_GENRES),gameCategories:choices(v.gameCategories,'gameCategories',GAME_CATEGORIES),favoriteGames:text('favoriteGames',160),revision:Number(v.revision)};
}
// Schema 3: food is ranked too. Instead of the single answer it sends the ranking, the person's own «Otra»
// text, and whether they are saving the preferences themselves (which confirms the order of their lists).
export type RankedProfileInput=Omit<ProfileInput,'favoriteFood'>&{favoriteFoods:string[];otherFood:string|null;orderConfirmed:boolean};
export function parseRankedProfileInput(value:unknown):RankedProfileInput {
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid profile');
 const {favoriteFoods,otherFood,orderConfirmed,...rest}=value as Record<string,unknown>;
 if('favoriteFood' in rest||typeof orderConfirmed!=='boolean')throw new Error('Invalid fields');
 const {favoriteFood,...base}=parseProfileInput({...rest,favoriteFood:otherFood});
 return {...base,favoriteFoods:choices(favoriteFoods,'favoriteFoods',FOOD_CHOICES),otherFood:favoriteFood,orderConfirmed};
}
