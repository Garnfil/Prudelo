# Deploy Prudelo on Railway

Use one app service and one PostgreSQL service in the same Railway project. Keep the app at one replica with sleeping disabled so its Gmail and retention workers can run. The login is still restricted to the owner. This setup starts with an empty database and leaves local data untouched.

## 1. Prepare the project

1. Review the working tree and push the version you want to host to a private GitHub repository. Include the root Dockerfile, railway.json, workspace files, lockfile and all migrations under `apps/api/drizzle`, including metadata. Keep .env files, database dumps and credentials private.
2. In [Railway](https://railway.com/dashboard), create an empty project. Add [PostgreSQL](https://docs.railway.com/databases/postgresql) and wait for it to start. Keep its name `Postgres` or adjust the database reference below.
3. Add an empty app service named `prudelo`. Under **Settings → Networking → Public Networking**, choose **Generate Domain** for the app. Leave the target port automatic. Use the generated hostname in place of `YOUR_HOST` below. [Railway public networking](https://docs.railway.com/networking/public-networking)

## 2. Configure Google sign-in

In [Google Cloud](https://console.cloud.google.com/auth/clients), create or select a Web application OAuth client. Add the following authorized redirect URIs, keeping any localhost entries you still use. The second URI is for optional Gmail import. Enable the Gmail API if you use it. If the OAuth app is in testing, add your owner account as a test user.

```text
https://YOUR_HOST/api/auth/google/callback
https://YOUR_HOST/api/gmail/callback
```

Match the scheme, hostname and paths exactly. [Google OAuth setup](https://developers.google.com/identity/protocols/oauth2/web-server)

## 3. Set app variables

In the **prudelo** service's **Variables** tab, use the raw editor. Replace the placeholders before applying. Use the [reference variable](https://docs.railway.com/variables) for the database so Railway supplies the private connection string.

```dotenv
DATABASE_URL=${{Postgres.DATABASE_URL}}
WEB_ORIGIN=https://YOUR_HOST
TRUST_PROXY_COUNT=1
SESSION_SECRET=REPLACE_WITH_RANDOM_SECRET
OWNER_EMAIL=REPLACE_WITH_YOUR_GOOGLE_EMAIL
GOOGLE_CLIENT_ID=REPLACE_WITH_WEB_CLIENT_ID
GOOGLE_CLIENT_SECRET=REPLACE_WITH_WEB_CLIENT_SECRET
GOOGLE_REDIRECT_URI=https://YOUR_HOST/api/auth/google/callback
GOOGLE_GMAIL_REDIRECT_URI=https://YOUR_HOST/api/gmail/callback
AI_ENABLED=false
```

Generate a session secret locally with the following command. For Gmail, run it again and set the second value as `TOKEN_ENCRYPTION_KEY`. Store both securely and keep them stable across deployments. Losing the encryption key makes stored Gmail tokens unreadable.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

The Docker image sets production mode. Railway supplies `PORT`. Leave `API_PORT` and `API_HOST` unset. Keep the default single Railway proxy for this setup. Do not copy your local .env into Railway.

## 4. Deploy and verify

1. Connect the app service's **Settings → Source** to the GitHub repository and intended branch. Use the repository root and leave build and start command overrides empty. Apply staged changes.
2. Check deployment logs. The [Railway configuration](../railway.json) builds the Dockerfile, runs `npm run db:migrate` [before deployment](https://docs.railway.com/deployments/pre-deploy-command), then checks `/api/ready`. A failed migration should be investigated before retrying. Back up PostgreSQL before future schema changes.
3. Open `https://YOUR_HOST/api/ready` and expect `{"status":"ready"}`. If it fails, check the Postgres reference, migration logs and session secret. Check `/api/me` in a private window for `"googleLoginAvailable":true`.
4. Sign in with the owner account, refresh `/budget`, and confirm you stay signed in. If Google reports a redirect mismatch, compare the registered callback with the deployed variable. If login loops, check HTTPS, the exact origin and proxy count. Verify logout. Test Gmail separately if enabled.
