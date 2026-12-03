#!/bin/sh
# Store post-install check of the mgu-lampa runtime tool (packaged as
# files/check.sh). Fork of pllanaio/mgu-browser release/runtime_check.sh (MIT).
set -eu
BASE=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
for file in "$BASE"/backend/*.js "$BASE"/network/*.js "$BASE"/runtime/*.js; do /usr/bin/node --check "$file"; done
/usr/bin/node -e 'const b=process.argv[1],p=require(b+"/backend/peer_uid.node"),j=require(b+"/backend/jpeg_frame.node");if(typeof p.peerUid!=="function"||typeof j.decode!=="function")process.exit(1);console.log("Native Node/N-API modules loaded");' "$BASE"
/usr/bin/node -e 'const id=require(process.argv[1]+"/runtime/identity").load(process.argv[1]+"/shared/identity.json");console.log("Identity "+id.toolId+" / app "+id.appId+" / uid "+id.serviceUid);' "$BASE"
/usr/bin/node "$BASE/runtime/check.js"
