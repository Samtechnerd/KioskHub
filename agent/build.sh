#!/bin/sh
# Builds KioskHub Agent without Gradle: aapt2 + javac + d8 + apksigner.
# Needs ANDROID_HOME with build-tools;34.0.0 and platforms;android-34, and a JDK 17.
# Signing key: $AGENT_KEYSTORE (created on first run if missing), password $AGENT_KEYSTORE_PASS.
# Output: agent/build/kioskhub-agent.apk
set -eu
cd "$(dirname "$0")"
: "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"
BT="$ANDROID_HOME/build-tools/34.0.0"
JAR="$ANDROID_HOME/platforms/android-34/android.jar"
KS="${AGENT_KEYSTORE:-$HOME/.kioskhub-agent.keystore}"
KSPASS="${AGENT_KEYSTORE_PASS:-kioskhub-agent}"
OUT=build
rm -rf "$OUT" && mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/res"

# ZXing core (Apache-2.0) reads the pairing QR code. Fetched once from Maven Central and checked.
ZXING=libs/zxing-core-3.5.3.jar
ZXING_SHA256=8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82
if [ ! -f "$ZXING" ]; then
  mkdir -p libs
  curl -sfL -o "$ZXING.part" https://repo1.maven.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar
  mv "$ZXING.part" "$ZXING"
fi
echo "$ZXING_SHA256  $ZXING" | sha256sum -c - >/dev/null || { echo "$ZXING checksum mismatch" >&2; exit 1; }

"$BT/aapt2" compile --dir res -o "$OUT/res/res.zip"
"$BT/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --min-sdk-version 24 --target-sdk-version 34 \
  --java "$OUT/gen" -o "$OUT/unsigned.apk" "$OUT/res/res.zip"

find src "$OUT/gen" -name '*.java' > "$OUT/sources.txt"
javac -nowarn -source 8 -target 8 -bootclasspath "$JAR:$BT/core-lambda-stubs.jar" -classpath "$ZXING" -d "$OUT/classes" @"$OUT/sources.txt" 2>&1 \
  | grep -v 'bootstrap class path\|^1 warning' || true
[ -n "$(find "$OUT/classes" -name 'AgentService.class')" ] || { echo "javac failed" >&2; exit 1; }

"$BT/d8" --lib "$JAR" --min-api 24 --release --output "$OUT" $(find "$OUT/classes" -name '*.class') "$ZXING"
(cd "$OUT" && zip -q unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -storepass "$KSPASS" -keypass "$KSPASS" -alias agent \
    -keyalg RSA -keysize 3072 -validity 10000 -dname "CN=KioskHub Agent" >/dev/null 2>&1
fi
"$BT/apksigner" sign --ks "$KS" --ks-pass "pass:$KSPASS" --ks-key-alias agent \
  --out "$OUT/kioskhub-agent.apk" "$OUT/aligned.apk"
echo "Built $OUT/kioskhub-agent.apk"
