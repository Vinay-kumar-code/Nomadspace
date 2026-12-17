import { getAuthToken } from '../lib/localAuth';
import { getR2Url } from '../lib/r2';
import { storeMedia } from '../lib/localMedia';

export interface UploadResult {
  url: string;
  key: string;
  error?: string | null;
}

export type MediaFolder = 'avatars' | 'images' | 'videos';

export async function uploadMediaToR2(
  file: File | Blob,
  folder: MediaFolder = 'images',
  customFileName?: string,
): Promise<UploadResult> {
  const extension = file.type ? file.type.split('/')[1] || 'jpg' : 'jpg';
  const cleanExtension = extension.replace('jpeg', 'jpg');
  const filename = customFileName || `${Date.now()}-${Math.random().toString(36).substring(2, 9)}.${cleanExtension}`;
  const key = `${folder}/${filename}`;

  try {
    const token = getAuthToken();
    const presignEndpoint = import.meta.env.VITE_R2_PRESIGN_ENDPOINT as string | undefined;

    if (presignEndpoint) {
      const presignRes = await fetch(presignEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          key,
          contentType: file.type || 'application/octet-stream',
          folder,
        }),
      });

      if (!presignRes.ok) {
        throw new Error(`Failed to obtain pre-signed URL: ${presignRes.statusText}`);
      }

      const { uploadUrl, publicUrl } = await presignRes.json();

      const uploadRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
        },
        body: file,
      });

      if (!uploadRes.ok) {
        throw new Error(`Failed to upload to R2: ${uploadRes.statusText}`);
      }

      return {
        url: publicUrl || getR2Url(key),
        key,
      };
    }

    const asFile = file instanceof File ? file : new File([file], filename, { type: file.type || 'image/jpeg' });
    const url = await storeMedia(asFile);
    return { url, key };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Upload failed';
    return {
      url: URL.createObjectURL(file),
      key,
      error: message,
    };
  }
}
