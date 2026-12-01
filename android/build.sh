#!/usr/bin/env bash
# Builds public/download/kasirpro.apk from the web app in public/.
# Requires: JDK 17+, Android SDK with platforms;android-34 and build-tools;36.0.0
# Usage: ANDROID_HOME=/path/to/sdk ./android/build.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; ROOT="$(dirname "$HERE")/public"
SDK="${ANDROID_HOME:?set ANDROID_HOME}"; BT="$SDK/build-tools/${BUILD_TOOLS:-36.0.0}"; JAR="$SDK/platforms/android-34/android.jar"
OUT="$(mktemp -d)"; KS="${KEYSTORE:-$HERE/release.keystore}"
mkdir -p "$OUT"/{assets/www,res/mipmap,gen,classes,dex}
# web assets: offline fallback only — the app loads the live site (APP_URL in MainActivity) so it always runs the latest version
cp "$ROOT"/index.html "$ROOT"/manifest.json "$ROOT"/icon-*.png "$OUT/assets/www/"
cp "$ROOT/android-bridge.js" "$OUT/assets/www/android-bridge.js"
curl -fsSL -o "$OUT/assets/www/xlsx.full.min.js" https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js
sed -i -e 's#https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js#xlsx.full.min.js#' "$OUT/assets/www/index.html"
cp -r "$HERE/res/values" "$OUT/res/"; cp "$ROOT/icon-192.png" "$OUT/res/mipmap/ic_launcher.png"
"$BT/aapt2" compile --dir "$OUT/res" -o "$OUT/res.zip"
"$BT/aapt2" link -o "$OUT/base.apk" -I "$JAR" --manifest "$HERE/AndroidManifest.xml" -A "$OUT/assets" --java "$OUT/gen" "$OUT/res.zip"
javac -source 11 -target 11 -nowarn -Xlint:-options -classpath "$JAR" -d "$OUT/classes" $(find "$HERE/src" "$OUT/gen" -name '*.java')
"$BT/d8" --release --min-api 24 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"; (cd "$OUT/dex" && zip -qj "$OUT/unsigned.apk" classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
if [ ! -f "$KS" ]; then
  : "${KS_PASS:?set KS_PASS to create a new signing key}"
  keytool -genkeypair -keystore "$KS" -alias kasirpro -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KS_PASS" -keypass "$KS_PASS" -dname "CN=Kasir Pro, O=Kasir Pro, C=ID"
fi
mkdir -p "$ROOT/download"
"$BT/apksigner" sign --ks "$KS" --ks-key-alias kasirpro --ks-pass env:KS_PASS --key-pass env:KS_PASS --out "$ROOT/download/kasirpro.apk" "$OUT/aligned.apk"
rm -f "$ROOT/download/kasirpro.apk.idsig"
"$BT/apksigner" verify "$ROOT/download/kasirpro.apk" && echo "OK -> download/kasirpro.apk"
