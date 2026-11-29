import sharp from 'sharp';

const cache = new Map();
let active = 0;
const maxEntries = 80;
export async function thumbnail(key, width, input) {
  const id = key + ':' + width;
  if (cache.has(id)) return cache.get(id);
  if (active >= 3) throw new Error('Thumbnail service busy');
  active++;
  const operation = sharp(input, { limitInputPixels: 32_000_000, animated: false })
    .rotate().resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 76 }).toBuffer();
  cache.set(id, operation);
  if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
  try { return await operation; }
  catch (error) { cache.delete(id); throw error; }
  finally { active--; }
}
