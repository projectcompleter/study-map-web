# Study map for iPhone and iPad

The phone version of Study map. It reads and writes the same `Study Map Data` folder in your Google Drive that your laptops use, and keeps a copy on the device for offline use.

This repo holds code only. Your study data stays in your Google Drive.

## One-time setup (about 15 minutes)

### 1. Google Cloud (free)
1. Go to console.cloud.google.com and create a project named "Study map".
2. APIs & Services > Library > search "Google Drive API" > Enable.
3. APIs & Services > OAuth consent screen: User type External. App name "Study map", your email as support and developer contact. On the Audience page leave it in Testing and add your own Google account under Test users. On Data access, add the scope `.../auth/drive`.
4. APIs & Services > Credentials > Create credentials > OAuth client ID > Web application.
   - Authorized JavaScript origin: `https://projectcompleter.github.io`
   - Authorized redirect URI: `https://projectcompleter.github.io/study-map-web/`
5. Copy the Client ID (ends in `.apps.googleusercontent.com`). It is not a secret.

### 2. Put the Client ID in `config.js`
Replace the empty string and commit.

### 3. GitHub Pages
Repo Settings > Pages > Deploy from branch `main`, folder `/ (root)`. After a minute the app is at `https://projectcompleter.github.io/study-map-web/`.

### 4. On iPhone / iPad
Open that address in Safari > Share > Add to Home Screen. Open it from the new icon and tap "Connect Google Drive". Google will say it hasn't verified the app (it is your own app in Testing mode): choose Advanced > Continue.

## Good to know
- Google keeps the sign-in for 1 hour. When the app opens later it briefly bounces to Google and back; that is normal. If it can't, tap the pill at the bottom left.
- In Testing mode Google may ask you to sign in again about every 7 days.
- Edits made offline are saved on the device and sync when you are back online. If both devices changed the same subject, the newer one wins and the other copy is saved in `backups/` in your Drive folder.
- The page is generated from the desktop app's page (`tools/make-web.py`).
