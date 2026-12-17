# Deploy Nomadspace on Ubuntu with Coolify

Nomadspace runs as one Docker Compose application or directly on a Node.js host. The service serves the React website and the API at the same origin. The local SQLite database (`safarnama.sqlite`) stores user accounts, sessions, travel data, and uploaded photo/video metadata, while uploaded media lives on disk under `DATA_DIR`. The Android build points to that API. No Supabase or external database is required.

The existing Compose service name, volume name, and environment variable names are retained so a redeploy uses the current database, uploads, and backup settings.

## 1. Prepare the domain and sign-in

- Point your website's DNS record to the Ubuntu server that will run the application. In this guide, replace `travel.example.com` with your domain. Verify the server accepts HTTPS traffic through the Coolify proxy. [Coolify DNS setup](https://coolify.io/docs/core/networking/dns)
- Sign-in and sessions are handled directly by the local SQLite database (`/api/auth/*`), so no external auth project or redirect allowlist is required.

## 2. Create the application in Coolify

1. Put this code on a branch your Coolify Git source can read. In Coolify, open a project and choose **+ New**. Connect the repository and select that branch for deployment.
2. Choose the **Docker Compose** build pack. Use the repository root as the base directory and `/compose.yaml` as the Compose file location. Load the Compose configuration. It defines one service named `safarnama`. [Coolify Docker Compose setup](https://coolify.io/docs/applications/builds/docker-compose)
3. In **Domains**, assign the HTTPS domain to `safarnama` with internal port **3000**. On versions that take a domain string including the port, enter `https://travel.example.com:3000` there. Visitors still use `https://travel.example.com` on the standard HTTPS port. [Coolify domain settings](https://coolify.io/docs/applications/configuration/general)
4. In **Environment Variables**, enter the following. The Compose configuration passes the public Supabase variables to both the build and runtime. [Coolify environment variables](https://coolify.io/docs/applications/configuration/environment-variables)

| Variable | Value |
| --- | --- |
| `SAFARNAMA_ORIGIN` | `https://travel.example.com` with no trailing slash |
| `VITE_GOOGLE_MAPS_API_KEY` | Optional browser key restricted to your website, with Maps JavaScript API and Geocoding API |
| `MIN_FREE_MIB` | Optional. Defaults to `5120` MiB of free disk reserved for the database and host. |

5. Verify **Persistent Storage** lists the Compose-managed volume `safarnama-data` at `/app/data`. Coolify may prefix the actual Docker volume name. Keep this mount when you redeploy. Run one app instance against this volume. [Coolify persistent storage](https://coolify.io/docs/applications/configuration/persistent-storage)
6. Deploy. When the status is healthy, open `https://travel.example.com/api/health` and check that it returns `{"ok":true}`. Open the home page, sign in, publish a small photo story, and open it in a second browser. Restart the application in Coolify, then verify that the story and image still load. Sign in again with the same account to check your private passport and journey.

**Access model.** Published stories, guide pages, reviews, and attached media are readable by visitors. Sign-in is required to publish or modify data. Journeys, passport stamps, bookmarks, and follows are scoped to the signed-in account. Hosting on a privately owned VM does not itself restrict who can open the public domain.

## 3. Connect Android to the same server

- For a GitHub Actions build, set the repository **Actions variable** `VITE_API_URL` to `https://travel.example.com`. Keep the existing Supabase build settings pointed at the same project. Build a fresh APK after changing the domain.
- For a local Android build, add `VITE_API_URL=https://travel.example.com` to the root `.env` and rebuild. The web build uses its own domain automatically.
- Sign in on the APK and verify that the photo story appears. Play a reel to verify both the upload and streaming path.

## 4. Protect the 60 GB of disk space

The first startup imports the catalogue of 700 destination entries plus the starter guides into SQLite on the mounted `/app/data` volume. The catalogue migration corrects specific prior records when their affected fields still match the shipped values. The 25 additional gallery photographs are served from the site's own domain. Android packages the catalogue media for offline viewing.

- Check the Docker volume is on the filesystem with the reported free space. The default 5 GiB reserve blocks uploads near capacity. Docker images, logs, SQLite files, and backups also consume disk. The reserve is not a storage quota or backup.
- Uploads support JPG, PNG, WebP, and GIF up to 8 MiB per image, and MP4 or WebM up to 60 MiB per video. Photos and videos are stored in their uploaded form. Media abandoned during a failed publication is cleaned up after its grace period. Only linked media is served.
- Back up the entire `/app/data` volume, which contains the SQLite database and the uploads folder. For a manual consistent backup, stop Nomadspace in Coolify, archive that volume using its actual Docker volume name, and restart the application. Save a copy off the server. For restore testing, unpack into a separate volume on a staging instance first. [Coolify volume mounts](https://coolify.io/docs/core/persistent-storage/storage-mounts/volume-mounts)

Previously created browser-only or APK-only data is still in its original app or browser storage. Enabling the server does not import it automatically. Keep local drafts and source media until you have republished anything you want to carry over.

Current clients page stories and load individual conversations on demand. The original bootstrap response remains available for older APKs.

## Encrypted backups and restore checks

The health endpoint returns HTTP 503 when free storage drops below the upload reserve. Point the host's existing health monitor at that endpoint to receive alerts.

Run the backup tool with Node 24 and a folder on separate storage, ideally off the Ubuntu host. Supply `SAFARNAMA_BACKUP_KEY` as a secret containing 32 random bytes encoded in base64, and keep a separate copy of the key. Mount the backup target into the container or run the script on a host with access to the application data directory.

```sh
node server/backup.mjs backup /app/data /backups
node server/backup.mjs restore /backups/<timestamp> /restore/nomadspace-check
```

The backup takes a SQLite snapshot, encrypts the database and each upload, and records SHA-256 digests. A backup only appears as a completed timestamp after all files are written. If a concurrent cleanup removes an upload during backup, retry the backup. Restore verifies the data and refuses to replace an existing directory. Start a separate Nomadspace instance with that restored directory and spot-check a photo story, a public guide, and a private journey.

For scheduled backups, attach a writable off-server storage mount separate from `/app/data`. Set `SAFARNAMA_BACKUP_DIR` to that mount inside the container, add `SAFARNAMA_BACKUP_KEY` as a runtime secret, and set `BACKUP_EVERY_HOURS` to the desired interval (default 24). Every scheduled run restores into a temporary directory to verify the encrypted copy. Leave enough temporary disk space for the restore. Use the backup destination’s retention policy to manage older copies.

Administrators can see the last backup, last verified restore, and available upload space in **My journal → Moderation → Storage and backups**. Failures appear in Coolify logs. `WARN_FREE_MIB` defaults to 10240 and logs a warning before the upload reserve is reached. Connect existing log monitoring to receive alerts outside Nomadspace.

## Local verification

Use Node.js 24. Copy `.env.example` to `.env`. Server storage and local SQLite authentication are enabled by default. To work with the backend from Vite dev mode, run `npm start` and `npm run dev` in separate terminals, or run `npm run build` followed by `npm start` to serve both frontend and API on port 3000. The backend initializes `safarnama.sqlite` in `.safarnama-data/` by default.

Run `npm run test:server` for the API tests and `npm run build` for the production frontend build.
