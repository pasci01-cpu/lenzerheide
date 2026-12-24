#!/bin/sh
# lenzerheide-sarah/ is a generated copy of the root app. Never edit files in lenzerheide-sarah/ directly:
# change the root files, then run this script (the sync-sarah workflow also runs it on every push).
set -e
cd "$(dirname "$0")/.."
mkdir -p lenzerheide-sarah/icons
cp index.html version.json manifest.webmanifest lenzerheide-sarah/
cp icons/* lenzerheide-sarah/icons/
