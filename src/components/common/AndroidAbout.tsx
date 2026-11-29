import { useEffect, useState } from 'react';
import { getAndroidVersion, isNative } from '../../lib/device';

export function AndroidAbout() {
  const [version, setVersion] = useState(getAndroidVersion);
  useEffect(() => {
    if (!isNative) return;
    const sync = () => setVersion(getAndroidVersion());
    window.addEventListener('nomadspace:version', sync);
    return () => window.removeEventListener('nomadspace:version', sync);
  }, []);
  if (!isNative) return null;
  return <details>
    <summary>About Nomadspace for Android</summary>
    {version && <p>Version {version.versionName} · Build {version.versionCode}</p>}
    <a href="https://github.com/Vinay-kumar-code/Nomadspace/releases" target="_blank" rel="noreferrer">Android downloads</a>
  </details>;
}
