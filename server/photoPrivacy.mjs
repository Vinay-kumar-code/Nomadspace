import { crc32 } from 'node:zlib';

function orientation(data) {
  const tiff = data.subarray(0, 6).toString('ascii') === 'Exif\0\0' ? data.subarray(6) : data;
  if (tiff.length < 14) return;
  const little = tiff.subarray(0, 2).toString() === 'II';
  if (!little && tiff.subarray(0, 2).toString() !== 'MM') return;
  const short = offset => little ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);
  const long = offset => little ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);
  if (short(2) !== 42) return;
  const start = long(4);
  if (start > tiff.length - 2) return;
  const count = short(start);
  for (let index = 0; index < count; index++) {
    const entry = start + 2 + index * 12;
    if (entry + 12 > tiff.length) return;
    if (short(entry) === 274 && short(entry + 2) === 3 && long(entry + 4) === 1) {
      const value = short(entry + 8);
      return value >= 2 && value <= 8 ? value : undefined;
    }
  }
}

function orientationTiff(data) {
  const value = orientation(data);
  if (!value) return;
  const tiff = Buffer.from('49492a0008000000010012010300010000000100000000000000', 'hex');
  tiff.writeUInt16LE(value, 18);
  return tiff;
}

function jpeg(data) {
  const chunks = [data.subarray(0, 2)];
  for (let offset = 2; offset < data.length;) {
    const start = offset;
    if (data[offset++] !== 255) throw new Error('Invalid JPEG segment');
    while (data[offset] === 255) offset++;
    const type = data[offset++];
    if (type === 0xda || type === 0xd9) return Buffer.concat([...chunks, data.subarray(start)]);
    if (offset + 2 > data.length) throw new Error('Invalid JPEG segment');
    const length = data.readUInt16BE(offset);
    const end = offset + length;
    if (length < 2 || end > data.length) throw new Error('Invalid JPEG length');
    if (type === 0xe1) {
      const tiff = orientationTiff(data.subarray(offset + 2, end));
      if (tiff) {
        const segment = Buffer.from('ffe10022457869660000', 'hex');
        chunks.push(segment, tiff);
      }
    } else if (type !== 0xed && type !== 0xfe) chunks.push(data.subarray(start, end));
    offset = end;
  }
  throw new Error('Invalid JPEG data');
}

function png(data) {
  const chunks = [data.subarray(0, 8)];
  for (let offset = 8; offset + 12 <= data.length;) {
    const length = data.readUInt32BE(offset);
    const end = offset + length + 12;
    if (end > data.length) throw new Error('Invalid PNG length');
    const type = data.toString('ascii', offset + 4, offset + 8);
    if (type === 'eXIf') {
      const tiff = orientationTiff(data.subarray(offset + 8, end - 4));
      if (tiff) {
        const payload = Buffer.concat([Buffer.from('eXIf'), tiff]);
        const chunk = Buffer.alloc(payload.length + 8);
        chunk.writeUInt32BE(tiff.length);
        payload.copy(chunk, 4);
        chunk.writeUInt32BE(crc32(payload), chunk.length - 4);
        chunks.push(chunk);
      }
    } else if (!['tEXt', 'zTXt', 'iTXt'].includes(type)) chunks.push(data.subarray(offset, end));
    if (type === 'IEND') return Buffer.concat(chunks);
    offset = end;
  }
  throw new Error('Invalid PNG data');
}

function webp(data) {
  const header = Buffer.from(data.subarray(0, 12));
  const chunks = [header];
  let flags;
  let keepExif = false;
  for (let offset = 12; offset < data.length;) {
    if (offset + 8 > data.length) throw new Error('Invalid WebP chunk');
    const length = data.readUInt32LE(offset + 4);
    const end = offset + 8 + length + (length % 2);
    if (end > data.length) throw new Error('Invalid WebP length');
    const type = data.toString('ascii', offset, offset + 4);
    if (type === 'VP8X') {
      if (length !== 10) throw new Error('Invalid WebP flags');
      flags = Buffer.from(data.subarray(offset, end));
      chunks.push(flags);
    } else if (type === 'EXIF') {
      const tiff = orientationTiff(data.subarray(offset + 8, offset + 8 + length));
      if (tiff) {
        const chunk = Buffer.alloc(8 + tiff.length);
        chunk.write('EXIF');
        chunk.writeUInt32LE(tiff.length, 4);
        tiff.copy(chunk, 8);
        chunks.push(chunk);
        keepExif = true;
      }
    } else if (type !== 'XMP ') chunks.push(data.subarray(offset, end));
    offset = end;
  }
  if (flags) flags[8] &= keepExif ? ~4 : ~12;
  const result = Buffer.concat(chunks);
  result.writeUInt32LE(result.length - 8, 4);
  return result;
}

export function withoutPhotoMetadata(data, mime) {
  switch (mime) {
    case 'image/jpeg': return jpeg(data);
    case 'image/png': return png(data);
    case 'image/webp': return webp(data);
    default: return data;
  }
}
