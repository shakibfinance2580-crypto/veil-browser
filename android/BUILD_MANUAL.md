# Veil Android — Manual APK Build Recipe (no Gradle)

The APK is built manually because this environment cannot run a normal
Gradle/Android Studio build. Everything below was used for v0.1.0/v0.1.1.
Build workspace: `/tmp/apk-build` (ephemeral — recreate from this recipe).
Toolchain: Temurin JDK 17 (`~/tools/jdk-17.0.21.1+2`), Android SDK
(`~/tools/android-sdk`, platform android-35, build-tools 35.0.0),
Kotlin compiler 2.0.21 standalone.

## 1. Dependencies
Java networking is blocked in this sandbox (proxy is MITM + Basic-auth
CONNECT, which Java tools won't do), so Maven/Gradle cannot resolve.
A Python POM resolver (`resolve.py` in the build workspace) fetches the
transitive closure via curl from Google Maven + Maven Central:
79 artifacts, highest-version-wins. Direct deps: activity-compose 1.9.3,
compose material3 1.3.1 / foundation+ui+runtime 1.7.6, webkit 1.12.1,
core-ktx 1.15.0, kotlinx-coroutines-android 1.9.0, kotlin-stdlib 2.0.21.

## 2. Resources (CRITICAL — this caused the v0.1.0 launch crash)
- `aapt2 compile` app + each library `res/` dir into flat zips.
- `aapt2 link` MUST pass `--extra-packages <pkg1:pkg2:...>` listing every
  AAR manifest package (skip `*.anchor`), otherwise library `R` classes are
  not generated and the app crashes at startup with
  `NoClassDefFoundError: Landroidx/.../R$...` (22 missing in v0.1.0).
  v0.1.1 generates 43 R.java files (app + 42 library packages).
- Link flags: `-I android.jar --manifest <merged manifest>
  --min-sdk-version 26 --target-sdk-version 35 --version-code N
  --version-name X --auto-add-overlay --java <gen dir> -R <each flat zip>`.
- Merged manifest is hand-written: app manifest + `package="app.veil.browser"`
  + `androidx.startup.InitializationProvider` with EmojiCompat /
  ProcessLifecycle / ProfileInstaller meta-data.
- Compile ALL generated R.java with `javac -source 8 -target 8`.

## 3. Kotlin compile
Standalone kotlinc 2.0.21 with the **non-embeddable**
`kotlin-compose-compiler-plugin-2.0.21.jar` from Maven Central
(the embeddable/bundled plugin crashes standalone kotlinc — shaded
IntelliJ classes). Classpath: android.jar + all dependency jars/AAR
classes.jars. `-jvm-target 11`.

## 4. Dex (d8)
- d8 does not accept directories: jar app classes + R classes first
  (exclude the stale app `R*.class` from compiled app classes so the
  freshly generated R is used).
- Prefer `-android` AAR variant jars; drop non-Android duplicates
  (animation, ui-*, lifecycle-runtime plain, etc.), anchor jars
  (annotation/atomicfu plain), kotlin-stdlib-common, old
  kotlinx-coroutines-core 1.7.3 (keep core-jvm 1.9.0), collection 1.4.2
  (keep collection-jvm 1.4.4), lifecycle-common plain (keep -jvm).
- KEEP both emoji2 jars: `emoji2-1.3.0.jar` holds EmojiCompat itself,
  `-repackaged` holds its shaded deps. Dropping either breaks startup.
- `d8 --min-api 26 --lib android.jar` (needs `java` on PATH / JAVA_HOME).
  Expect ~2 dex files; d8 takes ~2-3 min on this VM.

## 5. Assemble + sign
- Start from aapt2 `base.apk`; add `classes*.dex` (deflated),
  `META-INF/services/*` from kotlinx-coroutines-android jar,
  `lib/<abi>/libandroidx.graphics.path.so` from graphics-path AAR
  (STORED, page-aligned).
- `zipalign -p -f 4`, then `apksigner sign` with the debug keystore
  (kept in the build workspace, NOT in this repo; standard debug
  credentials). Same keystore across versions so updates install over.

## 6. Verify (every build)
- `apksigner verify --verbose` → Verifies, v2+v3 true.
- `zipalign -c -p 4` OK; `aapt2 dump badging` version/min/target SDK.
- Dex referenced-vs-defined diff: parse type_ids vs class_defs of all
  dex files; missing non-framework types must be 0
  (`org.xmlpull.*` is Android framework). v0.1.0 had 22 missing R
  classes; v0.1.1 has 0.
- Record SHA-256 + size in the release report.

## Known limits
Debug-signed only (sideload, not Play). No emulator/device here:
compile+dex+sign verified locally, real-device test is the owner's
Android 11 phone. Rebuild script: `rebuild_v011.py` in the build
workspace implements steps 2/4/5 given existing deps/flat/classes.
