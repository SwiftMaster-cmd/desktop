# Bossman's Desktop

A personal desktop for notes, website shortcuts, and plans. Organize items into Personal, Minecraft, Work, and People workspaces; search, pin, edit, view history, move items to Trash, and restore them later.

The hosted app uses **Firebase Authentication** for email/password accounts, **Firebase Realtime Database** for saved records, and **Firebase Analytics** in supported browsers. It is configured for Firebase project `desktop-6562f`, with database URL `https://desktop-6562f-default-rtdb.firebaseio.com`. The Site is private: its owner signs in through ChatGPT to open the Site, then uses a Firebase account for their notes.

This is a new application. The original Bossman's Desktop plugin and its saved records are unchanged. Importing old records is a separate action. Notes remain plain text; shortcuts accept HTTP and HTTPS addresses. The People workspace organizes notes; the separate Contacts and Harvest tools link personal reflections to saved contacts.

## Finish Firebase setup

The web configuration in `firebase.config.mjs` identifies the Firebase project. It is public application configuration, not an administrator credential. Do not add service-account keys, administrator tokens, or personal records to source control.

In the [Firebase Console](https://console.firebase.google.com/project/desktop-6562f/overview), finish these settings before using hosted accounts and saved notes:

1. Under **Authentication → Sign-in method**, enable **Email/Password** and **Google**. For Google, select the project support email and save.
2. Under **Realtime Database → Rules**, publish the checked-in [database.rules.json](database.rules.json) for `desktop-6562f-default-rtdb`. These rules restrict each `user-desktops/{uid}` record to the Firebase account with that UID. [firebase.json](firebase.json) also points Firebase's deployment tools to this rules file.
3. Under **Authentication → Settings → Authorized domains**, add the deployed Site's hostname if it is not listed.
4. Confirm that Analytics is enabled for the project's web app if you want usage measurement.

The Firebase plugin is not connected yet, and the account configuration remains pending. The initial Authentication configuration check returned `CONFIGURATION_NOT_FOUND`. An anonymous read of an empty database test path was allowed; the desktop deliberately blocks notes until private rules are published and anonymous access is denied. Having a project ID in the code does not enable sign-in or publish database rules.

The hosted interface offers **Continue with Google**, email/password account creation and sign-in, and password-reset email. Google sign-in requires popups to be allowed. Enable Google at https://console.firebase.google.com/project/desktop-6562f/authentication/providers and add `bossmans-desktop-v2-swift.violetpetal2.chatgpt.site` under Authentication → Settings → Authorized domains. Provider enablement and authorized domains are Firebase account settings; the source change alone does not apply them. Once Firebase setup is complete, use the same Firebase account to access the same records across devices. A public Web Push VAPID key is saved in `firebase.config.mjs` for future notifications; notifications are not enabled by this version.

Target Site URL: <https://bossmans-desktop-v2-swift.violetpetal2.chatgpt.site>. This is the configured target; confirm deployment success before treating it as a live release.

## Build the hosted app

Install **Node.js 24 or later**, then run:

```sh
git clone https://github.com/SwiftMaster-cmd/desktop.git
cd desktop
npm ci
npm run build
```

The build creates the static hosted app in `dist/`, including the Firebase browser integration. Publishing through Sites uses the project's `.openai/hosting.json` configuration. Building does not publish the app or change Firebase settings.

## Keep the source and your records safe

GitHub stores the application source. Your Firebase account and Realtime Database notes are **not backed up by pushing code to GitHub**. Keep database rules under version control and publish rule changes when needed.

Use **Export backup** in the desktop to download your notes and shortcuts as JSON. Exports include items in Trash; keep these private files somewhere separate from the app. Imports add new item IDs and skip IDs already present, so they do not overwrite current records. Item exports do not contain account credentials or complete edit history.

The hosted app accepts up to **250 items per import**, with a **5 MB** limit. Split larger exports into smaller JSON files containing an `items` array before importing. Separate app installations and Firebase projects do not synchronize automatically.

## Optional local desktop

The repository also includes a separate local version that uses its own password and SQLite database. It runs directly from the source files and does not use Firebase for sign-in or saved notes:

```sh
npm start
```

Open <http://localhost:3000> and create a local desktop password of at least 10 characters. This password is separate from your Firebase account, and the local version has no email password-reset service.

No dependency installation or build is required for this local version. By default it listens on `127.0.0.1:3000` and stores its database at `.data/desktop.sqlite` beneath the current working directory. To change the port or data location:

```sh
PORT=3001 DATA_DIR=/path/to/private-data npm start
```

The local version accepts up to **1,000 items per import**, with the same 5 MB limit. It has its own records and edit history. Use JSON export/import to move item content between it and the hosted app; there is no automatic migration between them.

The ignored `.data/` directory contains local records, password credentials, sessions, and edit history. For a full local backup, stop the app and copy the entire directory to secure storage; restore it while the app is stopped. Do not commit databases, export downloads, personal notes, or secrets.

## Run the local version in a container

```sh
docker build -t bossmans-desktop .
docker run --name bossmans-desktop \
  -p 127.0.0.1:3000:3000 \
  -v bossmans-desktop-data:/app/.data \
  bossmans-desktop
```

The named volume preserves local records when the container is replaced. Back it up separately from the image. The container listens on `0.0.0.0:3000`; this example exposes it only on the host's loopback address.

For remote access to the local version, use an HTTPS reverse proxy or an authenticated private preview and persistent storage. Keep initial password setup private. A running cloud workspace is a development instance; it does not replace permanent hosting or backups.

## Check changes

```sh
npm test
```

Backend tests use temporary SQLite databases. They verify the local backend and do not establish that Firebase providers or deployed rules are configured correctly. GitHub Actions runs checks on Node.js 24.

## Project layout

```text
public/               Desktop interface and styles
firebase.config.mjs   Public Firebase web configuration
database.rules.json   Rules restricting Realtime Database records to their owner
firebase.json         Firebase deployment configuration
scripts/              Hosted build and validation tools
src/                  Local server and SQLite modules
server.mjs            Local application entry point
test/                 Automated checks
dist/                 Generated hosted app
.data/                Local records and account data (ignored)
```

## ChatGPT connection

The private Site publishes a plugin with tools to list, create, update, and move desktop items to Trash. On the desktop, sign in to Firebase, then choose **Link ChatGPT to this account**. Install the Site’s plugin in ChatGPT. The plugin then uses the same Firebase records and history as the website. **Disconnect ChatGPT** removes the saved link. Signing out of the website alone does not disconnect the plugin.

The Site’s private R2 binding (`BUCKET`) stores a Firebase refresh token per authenticated ChatGPT Site identity so the connection works while the page is closed. Tokens never appear in tool results, source, or browser storage added by this connection. Firebase rules still authorize every read/write as the linked Firebase user; no administrator service-account key is used. The link endpoints require ChatGPT identity and same-origin requests for changes. Updates use ETags and item versions to reject conflicting writes. The Site stays owner-private.

## Contacts and Harvest

Open **Contacts** to add a contact or import selected iPhone/iCloud contacts from an Apple vCard (`.vcf`). Import is a copy, not continuous iCloud sync. Up to 500 contacts / 5 MB can be reviewed per import. Repeated imports skip existing contacts and preserve their Harvest reflections. Apple’s vCard UID provides a stable ID when available; otherwise matching uses the contact name, first email, and first phone. Only the name, first email, and first phone are imported; photos and other fields are omitted.

Open **Harvest**, choose a contact, and use **Can find** / **Have found** across the 14 qualities in `config/harvest.json`. Have found also checks Can find; unchecking Can find clears Have found. Reflection notes and observation dates are saved with **Save Harvest & contact**. The form reports unsaved changes and rejects saves made against an outdated version. These checkboxes describe personal experiences, not objective ratings.

Contacts and Harvest are stored separately from desktop notes at `user-people/{firebaseUid}/contacts/{contactId}`, with Firebase rules limiting access to the same user. Use **Export Contacts & Harvest** for a JSON backup; the desktop’s existing notes-only backup is separate. The connected ChatGPT plugin exposes `list_contacts`, `get_harvest_form`, and `update_harvest` through the same linked Firebase identity.

### Chat write tools

The linked plugin supports `create_contact` and `update_contact` for contact names, phone numbers, emails and Harvest reflections. Contact updates preserve unspecified values and require the current version from `list_contacts`. `update_harvest_quality` edits per-account quality display names, cultivation descriptions and reflection prompts; read `get_harvest_form` for definition versions first. These edits appear when Contacts/Harvest reloads. Stable record/quality IDs and timestamps remain system-managed. Contact edits apply to the website copy; they do not write back to iCloud. Notes and shortcuts can also be archived/restored using the `archived` field.

## Connected Notes, Reminders, and Calendar

Notes and Shortcuts have separate screens and dedicated ChatGPT read/create/update/archive actions. Existing saved items remain in their original Firebase location. The desktop’s Reminders and Calendar tools store per-user records at `user-organizer/{firebaseUid}`. Reminders support due dates, completion, priority, and archive/restore. Calendar events use explicit timezone-aware start/end timestamps and a month/day view. Both can link to existing notes and contacts; reminders can also link to calendar events. Linked notes show related plans in their editor. Updates check record versions and Firebase ETags/transactions to reject conflicts.

The desktop planner is not currently synchronized with Apple/iCloud, and reminders do not send background notifications. The user selected Apple/iCloud sync: the iCloud Calendar plugin was discovered and offered for installation; its authorization and Sites eligibility/tool access are still required before implementing website sync. Apple Notes and Apple Reminders access was not available in the discovered connector. Settings and planner screens show that sync is pending. No Apple account credentials are collected by this website.

Use **Export Reminders & Calendar** for a separate JSON export. This contains planner records and their link IDs; export notes and contacts separately to retain the linked source records.
