# Lenzerheide Live – notes for changes

- There are two apps from ONE source: `/` (original) and `/lenzerheide-sarah/` (copy with extra features).
- Edit only the root files (`index.html`, `version.json`, `manifest.webmanifest`, `icons/`).
  Never edit `lenzerheide-sarah/` by hand: run `scripts/sync-sarah.sh` before committing
  (the `sync-sarah` workflow also does it on push).
- Every change to shared parts therefore lands in both apps automatically.
- Features only for the copy go behind `FEATURES` (`IS_SARAH` = running under `/lenzerheide-sarah/`),
  e.g. the Wind tab (`FEATURES.wind`). The original must not show them.
- When changing `index.html`, bump `APP_VERSION` in `index.html` and `version.json` (same value).
