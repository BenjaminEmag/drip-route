#!/bin/sh
# Only needed if you edit src/viewer.js. Requires Node.
cd "$(dirname "$0")" && npm install --no-save three@0.188.0 esbuild@0.28.2 && npx esbuild src/viewer.js --bundle --minify --format=iife --legal-comments=eof --outfile=viewer.js
