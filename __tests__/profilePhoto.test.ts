import {describe,it,expect} from 'vitest';
import sharp from 'sharp';
import {normalizeProfilePhoto,PHOTO_INPUT_MAX} from '@/lib/gaming/profile/photo';
describe('private profile photo normalization',()=>{
 it('decodes, bounds and re-encodes raster photos without embedded metadata',async()=>{const input=await sharp({create:{width:800,height:600,channels:3,background:'#abc'}}).jpeg().withExif({IFD0:{Artist:'private synthetic metadata'}}).toBuffer();const out=await normalizeProfilePhoto(input);const m=await sharp(out).metadata();expect(m.format).toBe('jpeg');expect(m.width).toBe(512);expect(m.height).toBe(512);expect(m.exif).toBeUndefined();expect(out.length).toBeLessThan(262144);});
 it('refuses SVG, arbitrary bytes, empty and oversized input',async()=>{for(const b of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"></svg>'),Buffer.from('not an image'),Buffer.alloc(0),Buffer.alloc(PHOTO_INPUT_MAX+1)])await expect(normalizeProfilePhoto(b)).rejects.toThrow();});
});
