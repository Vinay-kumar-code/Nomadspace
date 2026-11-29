import { useEffect, useRef, useState } from 'react';
import { Modal } from './Primitives';

type Capturable = HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };

function seek(video: HTMLVideoElement, seconds: number) {
  if (Math.abs(video.currentTime - seconds) < 0.02 && !video.seeking) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { video.removeEventListener('seeked', complete); reject(new Error('The video could not seek to that frame.')); }, 5000);
    function complete() { clearTimeout(timer); resolve(); }
    video.addEventListener('seeked', complete, { once: true });
    video.currentTime = seconds;
  });
}

export function ReelEditor({ source, file, close, saveClip, saveCover }: {
  source: string; file: File; close: () => void; saveClip: (file: File) => void; saveCover: (file: File) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState('0');
  const [end, setEnd] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function captureCover() {
    const video = player.current;
    if (!video?.videoWidth) return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return setError('Wait for this frame to load, then try again.');
    setError('');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1000 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const context = canvas.getContext('2d');
    if (!context) return setError('Could not prepare this cover.');
    video.pause();
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(blob => {
      if (blob) { saveCover(new File([blob], 'reel-cover.jpg', { type: 'image/jpeg' })); close(); }
      else setError('Could not save this frame.');
    }, 'image/jpeg', 0.86);
  }
  async function trim() {
    const video = player.current as Capturable | null;
    const capture = video?.captureStream ?? video?.mozCaptureStream;
    const from = Number(start);
    const to = Number(end);
    if (!video || !capture || typeof MediaRecorder === 'undefined') return setError('Video trimming is unavailable in this browser. You can still choose a cover frame.');
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to > duration + 0.05 || to - from < 0.5 || to - from > 60) {
      return setError('Choose a range between 0.5 and 60 seconds inside this video.');
    }
    setBusy(true); setError('');
    let stream: MediaStream | undefined;
    try {
      video.pause();
      await seek(video, from);
      stream = capture.call(video);
      await video.play();
      if (!stream.getVideoTracks().length) throw new Error('This device could not capture the video track.');
      const type = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(value => MediaRecorder.isTypeSupported(value));
      if (!type) throw new Error('No supported video encoder was found.');
      const recorder = new MediaRecorder(stream, { mimeType: type });
      const parts: BlobPart[] = [];
      await new Promise<void>((resolve, reject) => {
        const timer = window.setInterval(() => {
          if ((video.currentTime >= to || video.ended) && recorder.state === 'recording') recorder.stop();
        }, 35);
        const timeout = window.setTimeout(() => {
          if (recorder.state === 'recording') recorder.stop();
          finish(new Error('Video trimming timed out.'));
        }, (to - from + 10) * 1000);
        function finish(error?: Error) {
          clearInterval(timer); clearTimeout(timeout);
          video?.pause();
          if (error) reject(error); else resolve();
        }
        recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
        recorder.onstop = () => finish();
        recorder.onerror = () => finish(new Error('Could not encode the selected clip.'));
        try { recorder.start(250); } catch (error) { finish(error as Error); }
      });
      const mime = type.startsWith('video/mp4') ? 'video/mp4' : 'video/webm';
      const clip = new File(parts, file.name.replace(/\.[^.]+$/, '') + '-clip.' + (mime === 'video/mp4' ? 'mp4' : 'webm'), { type: mime });
      if (!clip.size || clip.size > 60 * 1024 * 1024) throw new Error('This clip could not be saved within the 60 MB upload limit.');
      saveClip(clip);
      close();
    } catch (error) { setError((error as Error).message); }
    finally { video.pause(); stream?.getTracks().forEach(track => track.stop()); setBusy(false); }
  }
  return <Modal title="Edit reel video" onClose={() => { if (!busy) close(); }}><div className="sn-secondary-form sn-secondary-stack">
    <video ref={player} src={source} controls={!busy} muted playsInline preload="auto" className="sn-reel-editor-video"
      onLoadedMetadata={event => {
        const length = event.currentTarget.duration;
        if (Number.isFinite(length)) { setDuration(length); setEnd(String(Math.min(60, Math.floor(length * 100) / 100))); }
      }} />
    <button className="sn-button secondary" disabled={busy || !duration} onClick={() => void captureCover()}>Use current frame as cover</button>
    <div className="sn-account-fields">
      <label>Start (seconds)<input className="sn-field" type="number" step="0.01" min={0} max={duration} value={start} disabled={busy} onChange={event => setStart(event.target.value)} /></label>
      <label>End (seconds)<input className="sn-field" type="number" step="0.01" min={0} max={duration} value={end} disabled={busy} onChange={event => setEnd(event.target.value)} /></label>
    </div>
    <button className="sn-button" disabled={busy || !duration} onClick={() => void trim()}>{busy ? 'Preparing clip…' : 'Keep this clip'}</button>
    {error && <p role="alert">{error}</p>}
  </div></Modal>;
}

export function ReelCaptionTrack({ captions }: { captions?: string }) {
  const [source, setSource] = useState('');
  useEffect(() => {
    if (!captions) { setSource(''); return; }
    const url = URL.createObjectURL(new Blob([captions], { type: 'text/vtt' }));
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [captions]);
  return source ? <track kind="captions" label="Creator captions" src={source} default /> : null;
}
