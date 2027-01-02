# Epix Discover

Epix Discover is an optional, cloneable [EpixNet](https://github.com/EpixZone/EpixNet)
Xite for finding public files across [Epix Lockrs](https://github.com/EpixZone/EpixLockr-Xite).
Each community runs its own directory. Installing Discover leaves your
Lockrs and your other Xites alone. Uploading to Lockr never creates a
listing here.

Use a node with signed item listings and community voting
([EpixNet PR #913](https://github.com/EpixZone/EpixNet/pull/913)).
The Xite checks both the signed policy and node support before showing results.
It has no startup prerequisites, external services or background publisher.

## Find a file

Open the directory you want to search. Browse recent submissions or choose
a file type. Search by title, filename, description, publisher xID or source
Lockr address. The publisher filter and **My listings** use the verified
submitting xID. Anyone can list a public file, so the submitter may be
different from the creator.

Search reads the local community index with 12 results per page. It
doesn't grant access to a source, fetch thumbnails or download file contents.
**Details** shows the source and publisher. When community voting is on,
it also shows vote counts for the file and its source.

1. Choose **Check and open** to compare the listing against the signed Lockr
   metadata. EpixNet may ask for read access to this Lockr. A first visit
   can fetch the required Xite files and the selected metadata pages.
2. If the name, media type, size or reviewed digest has changed, ask the
   publisher to review the new version. Discover will withhold the link.
3. Choose **Show** to preview supported media in the file dialog. PDF
   previews use the installed Lockr viewer. Archives offer **Download**.
   You can also use **Open in Lockr** to visit the file in a new tab. Copy the
   portable `epix://` link to share it. The destination is a live source,
   and can change after verification. Only open files from sources you trust.

## Check the creator

**Listed by** identifies the person who submitted the listing. After
**Check and open**, **Verified creator** shows the xID or full `0x`
wallet address that signed this file version. A creator can sign with a
wallet without linking an xID. Publishing a listing still requires an xID.
The signature covers the Lockr address, file ID, content digest, size,
filename and stored media type. It cannot establish copyright ownership
or file safety.

Discover asks EpixNet to check version 2 proofs with `creatorVerify`.
EpixNet checks the wallet signature or the linked identity signature
and current xID link. Readers need no wallet connection or additional
permissions. Discover can also check older version 1 xID signatures.

Discover shows **No verified creator for this version** for unsigned
files, older chunk layouts, invalid signatures, revoked signers,
unsupported proofs and unavailable lookups. You can still open a
matching public file. Checking the creator uses metadata only.
Searches never trigger creator lookups.

## Publish and withdraw

1. Select a linked xID. Open **Publish a file** and choose **Attach from Lockr**
   or paste a single public file link. You can use a local EpixNet URL.
2. Choose **Check file**. The picker runs in the main Lockr Xite. It can
   upload to your Lockr, but the directory receives only the link. Password
   links, private files and arbitrary external URLs cannot be listed through
   the publishing form.
3. Enter a title and optional description. Review the source file,
   creator status, publishing xID and destination directory. Choose
   **Publish listing** to sign and sync it. If the verified creator or
   signature changes during review, check the file again before publishing.

The creator signature stays in Lockr. Discover checks it when you
open a file or prepare a listing and checks it again before publishing.

A public listing contains the source address, stable file ID, filename,
type, byte size, reviewed revision, title, description, publication time
and signer information. Never enter passwords or private details in these
fields. Peers verify the xID signature. They do not guarantee that another
publisher's description or claims are accurate.

Choose **My listings**, then **Details** to edit or withdraw a submission.
Withdrawal affects only your listing in this directory. Other publishers
can list the same file. Search shows the most recent matching submission
for each file. Listing a file in another directory reuses the original
upload. The other directory has independent votes and withdrawals.

## Community moderation

Community voting starts on. Check the current setting beside **About
this directory**. Open **Details** to review a file. When voting is on,
the file dialog offers **Vote on file** and **Vote on source**. You can
report a suspicious listing without opening or downloading the file. Choose
**Keep listed** or report malware, abuse or a scam. Each verified xID
gets one final vote per file and one per source in each directory. Votes
and voting identities are public.

EpixNet removes a target automatically when at least 10 distinct xIDs
vote to remove it and at least 75% of all votes favor removal. With
11 remove and 4 keep the file stays visible. With 12 remove and 4 keep
it disappears.

- Removing a file hides all submissions of the same ID in that Lockr.
  Renaming it or moving it to another folder does not reset its votes.
  A new ID or source is a new target.
- Removing a source hides all its listings in this directory.
- A peer that accepts removal discards affected listing records. Signed
  votes use opaque keys. A known address and ID can still be checked
  against their hash.

These decisions affect discovery only. Direct links, earlier copies and
other directories remain independent. Peers can see different votes during
a network partition. The node enforces the [community index limits](https://github.com/EpixZone/EpixNet/blob/xid-lockr-media/docs/community-index.md),
including 8 MiB per snapshot and 8,192 entries per directory. Votes and
withdrawals also consume space. Large Lockrs can list just selected files.

## Start your own directory

Choose **Clone directory**, then **Create directory**. Confirm the EpixNet
prompt and open the new address. A new clone starts with voting on even
if the source has paused it. It inherits thresholds and policy blocks.
The clone starts without listings or votes. Back up your private node profile to keep control of
the Xite. Share the public address and keep the Xite serving.

### Manage voting

On the node that holds the directory owner key, choose **Manage voting**.
Review the directory address and confirm **Turn voting off** or **Turn
voting on**. You do not need to select an xID. While voting is off,
Discover hides vote counts and controls for files and sources. Existing
removals stay blocked. Publishing, verifying and withdrawing listings
continue to work.

EpixNet signs the setting and publishes the updated directory. If
Discover reports that the setting was saved locally, publish the Xite
again when connected. Other peers see the change when they sync.

The control requires an EpixNet node that reports `canSetModeration`
through `communityIndexList` and supports `communityIndexSetModeration`.
The signed policy uses `settings.communityIndex.moderation: false` to
disable voting. Omitting the field enables voting by default.

### Build a signed ZIP

Use Python 3.9 or later and an EpixNet server binary. The source manifest
is a template. The script signs a fresh address, verifies the public
assets and imports the ZIP into a second, empty profile.

```sh
python3 scripts/build.py --server /path/to/epix-server --output-dir dist
```

Import the resulting ZIP into EpixNet and clone it to own your copy.
The build discards its temporary signing profile by default. To keep
the original address, add `--data-dir /new/private/profile`. Choose a
new directory outside the project and output tree. Never share that
profile or put it in version control.

## Test and maintain

Use Node.js 22 with npm. The browser tests use Chromium and a simulated
wrapper. The native test uses a local EpixNet checkout with cached Cargo
dependencies and disposable xIDs.

```sh
npm ci --ignore-scripts
npm test
npx --no-install playwright install chromium
npm run test:browser
python3 tests/clone.native.py --epixnet /path/to/EpixNet /path/to/signed-directory.zip
```

The public bundle includes local copies of
[EpixFrame and EpixFiles](https://github.com/EpixZone/epixframe/tree/22be65a4fcefb37e57e5a5a7e9860af3fb3b6d3f/dist),
the [preview styles and worker](https://github.com/EpixZone/epixframe/tree/22be65a4fcefb37e57e5a5a7e9860af3fb3b6d3f/extras)
and the [EpixSites removal registry](https://github.com/EpixZone/EpixSites-Xite/blob/96b54e44266489154edf0087d8785bdcc560599d/js/utils/RemovalRegistry.js).
Run `npm run build:hash` to rebuild the digest helper from `src/hash.mjs`
and the locked version of `@noble/hashes`. Keep the licenses in `vendor/`
with the application.
