import sharp from 'sharp';
export const PHOTO_INPUT_MAX=3*1024*1024;
export async function normalizeProfilePhoto(bytes:Buffer):Promise<Buffer>{
 if(!bytes.length||bytes.length>PHOTO_INPUT_MAX)throw new Error('Photo size');
 const image=sharp(bytes,{limitInputPixels:16_000_000,failOn:'warning',animated:false});
 const meta=await image.metadata();
 if(!['jpeg','png','webp'].includes(meta.format||'')||(meta.pages||1)>1)throw new Error('Unsupported photo');
 // A decoded raster is freshly encoded without EXIF/GPS or the original filename.
 const out=await image.rotate().resize(512,512,{fit:'cover',withoutEnlargement:true}).flatten({background:'#161616'}).jpeg({quality:82}).toBuffer();
 if(out.length>262144)throw new Error('Photo size');return out;
}
