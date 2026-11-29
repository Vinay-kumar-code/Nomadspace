import assert from 'node:assert/strict';
import test from 'node:test';
import { withoutPhotoMetadata } from './photoPrivacy.mjs';

function segment(marker, bytes) {
  const header = Buffer.from([255, marker, 0, 0]);
  header.writeUInt16BE(bytes.length + 2, 2);
  return Buffer.concat([header, bytes]);
}

test('JPEG metadata retains only the orientation tag', () => {
  const exif = Buffer.from('45786966000049492a0008000000020012010300010000000600000025880400010000002600000000000000', 'hex');
  const gps = Buffer.from('51.5000,0.1234');
  const privateMetadata = segment(0xe1, Buffer.concat([exif, gps]));
  const comment = segment(0xfe, Buffer.from('Traveler name'));
  const image = Buffer.concat([Buffer.from([255, 216]), privateMetadata, comment, Buffer.from([255, 217])]);
  const clean = withoutPhotoMetadata(image, 'image/jpeg');
  assert.equal(clean.readUInt16LE(30), 6, 'orientation remains intact');
  assert.equal(clean.readUInt16LE(20), 1, 'only one tag remains');
  assert(!clean.includes(gps));
  assert(!clean.includes(Buffer.from('Traveler name')));
});
