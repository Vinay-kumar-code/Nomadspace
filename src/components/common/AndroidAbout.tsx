import { useEffect, useState } from 'react';
import { getAndroidVersion, isNative } from '../../lib/device';
import { useServerData } from '../../context/ServerDataContext';
import { offlineStorageMiB, offlineStorageOptions, setOfflineStorageMiB } from '../../lib/offlineJourneys';

export function AndroidAbout() {
  const [version, setVersion] = useState(getAndroidVersion);
  const [online, setOnline] = useState(navigator.onLine);
  const [limit, setLimit] = useState(offlineStorageMiB);
  const { syncedAt, error, refresh, loading } = useServerData();
  useEffect(() => {
    const sync = () => setVersion(getAndroidVersion());
    const connection = () => setOnline(navigator.onLine);
    window.addEventListener('nomadspace:version', sync);
    window.addEventListener('online', connection);
    window.addEventListener('offline', connection);
    return () => {
      window.removeEventListener('nomadspace:version', sync);
      window.removeEventListener('online', connection);
      window.removeEventListener('offline', connection);
    };
  }, []);
  return <details className="sn-secondary-stack">
    <summary>App and offline storage</summary>
    <p>{isNative ? version ? `Android ${version.versionName} · Build ${version.versionCode}` : 'Nomadspace for Android' : 'Nomadspace website'}</p>
    <p>Connection · {online ? 'Online' : 'Offline'}</p>
    <p>Last successful sync · {syncedAt ? new Date(syncedAt).toLocaleString('en-IN') : 'None in this session'}</p>
    {error && <p>{error}</p>}
    <button type="button" className="sn-community-link" disabled={!online || loading} onClick={() => void refresh()}>Check connection and sync</button>
    <label className="sn-secondary-label">Offline pack storage limit<select className="sn-field" value={limit} onChange={event => {
      const amount = Number(event.target.value);
      try { setOfflineStorageMiB(amount); setLimit(amount); } catch { /* Storage may be disabled by the browser. */ }
    }}>
      {offlineStorageOptions.map(amount => <option key={amount} value={amount}>{amount} MB</option>)}
    </select></label>
    <small>Existing packs stay on this device when you lower the limit.</small>
    {isNative && <a href="https://github.com/Vinay-kumar-code/Nomadspace/releases" target="_blank" rel="noreferrer">Android downloads</a>}
  </details>;
}
