import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import catalogue from '../src/data/indiaDestinations.json' with { type: 'json' };

const errors = [];
const groups = [
  ['Destination IDs', new Map(), true], ['Slugs', new Map(), true], ['Pins', new Map()], ['Photo sources', new Map()], ['Identical photo files', new Map()],
];
function track(index, value, label) {
  const seen = groups[index][1];
  const entries = seen.get(value) ?? [];
  entries.push(label);
  seen.set(value, entries);
}

for (const place of catalogue) {
  const label = `${place.name} (${place.state})`;
  track(0, place.id, label);
  track(1, place.slug, label);
  if (!Number.isFinite(place.latitude) || !Number.isFinite(place.longitude) || Math.abs(place.latitude) > 90 || Math.abs(place.longitude) > 180) {
    errors.push(`${label} has invalid coordinates.`);
  } else {
    track(2, `${place.latitude},${place.longitude}`, label);
  }
  if (place.coverImage) {
    if (!/^\/media\/destinations\/[a-z\d-]+\.webp$/.test(place.coverImage)) {
      errors.push(`${label} needs a local WebP cover path.`);
      continue;
    }
    try {
      const bytes = readFileSync(new URL(`../public${place.coverImage}`, import.meta.url));
      if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw new Error('file is not a WebP');
      track(4, createHash('sha256').update(bytes).digest('hex'), label);
    } catch (error) { errors.push(`${label} cover: ${error.message}`); }
    if (!place.photoCredit?.author || !place.photoCredit.license || !place.photoCredit.licenseUrl || !place.photoCredit.source) {
      errors.push(`${label} has incomplete photo attribution.`);
    } else {
      track(3, decodeURIComponent(place.photoCredit.source).replaceAll(' ', '_'), label);
    }
  }
}

for (const [title, entries, mustBeUnique] of groups) {
  for (const names of entries.values()) {
    if (names.length <= 1) continue;
    const result = `${title} shared: ${names.join(' / ')}`;
    if (mustBeUnique) errors.push(result); else console.log(`Review: ${result}`);
  }
}
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
console.log(`Audited ${catalogue.length} destination entries. ${errors.length} errors.`);
