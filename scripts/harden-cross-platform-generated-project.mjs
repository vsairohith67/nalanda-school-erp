import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const platform = process.argv[2];
const generatedRoot = resolve(process.argv[3] ?? "apps/nalanda-cross-platform/src-tauri/gen");

function filesBelow(directory, name) {
  if (!existsSync(directory)) return [];
  const result = [];
  for (const entry of readdirSync(directory)) {
    const target = join(directory, entry);
    if (statSync(target).isDirectory()) result.push(...filesBelow(target, name));
    else if (entry === name) result.push(target);
  }
  return result;
}

// The hosted, no-remote Android job builds a disposable debug APK. Keep the
// observer out of normal generation, even for local debug builds.
function withForegroundSignal(activity) {
  const env = process.env;
  const hosted = env.GITHUB_ACTIONS === "true" && env.RUNNER_ENVIRONMENT === "github-hosted"
    && env.RUNNER_OS === "Linux" && env.RUNNER_ARCH === "X64"
    && env.GITHUB_WORKFLOW === "Cross-platform apps 1A" && env.GITHUB_JOB === "android"
    && env.NALANDA_NATIVE_PROFILE === "NO_REMOTE_SERVER_CONFIGURED";
  const secure = "window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)";
  const registration = `
    if (android.os.Build.VERSION.SDK_INT == 35 &&
        (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
      val service = getSystemService(android.view.accessibility.AccessibilityManager::class.java)
      if (service != null) {
        registerActivityLifecycleCallbacks(NalandaForegroundWindow(window.decorView, service))
      }
    }`;
  const observer = `

// Report the focused window to newly configured accessibility clients. This
// sends no announcement or view contents and never controls the application.
@android.annotation.TargetApi(35)
private class NalandaForegroundWindow(
  private val decor: android.view.View,
  private val manager: android.view.accessibility.AccessibilityManager
) : android.app.Application.ActivityLifecycleCallbacks,
    android.view.accessibility.AccessibilityManager.AccessibilityServicesStateChangeListener,
    android.view.ViewTreeObserver.OnWindowFocusChangeListener, Runnable {
  private var resumed = false
  private var scheduled = false

  override fun onActivityResumed(activity: android.app.Activity) {
    if (resumed) return
    resumed = true
    manager.addAccessibilityServicesStateChangeListener(this)
    decor.viewTreeObserver.addOnWindowFocusChangeListener(this)
    scheduleIfFocused()
  }

  override fun onAccessibilityServicesStateChanged(service: android.view.accessibility.AccessibilityManager) {
    if (service === manager) scheduleIfFocused()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    if (hasFocus) scheduleIfFocused() else cancelFrame()
  }

  private fun scheduleIfFocused() {
    if (resumed && !scheduled && decor.isAttachedToWindow && decor.hasWindowFocus()) {
      scheduled = true
      decor.postOnAnimation(this)
    }
  }

  private fun cancelFrame() {
    if (scheduled) decor.removeCallbacks(this)
    scheduled = false
  }

  override fun run() {
    if (!scheduled) return
    scheduled = false
    if (!resumed || !decor.isAttachedToWindow || !decor.hasWindowFocus() ||
        !decor.isShown || decor.windowVisibility != android.view.View.VISIBLE ||
        decor.width <= 0 || decor.height <= 0 ||
        decor.display?.displayId != android.view.Display.DEFAULT_DISPLAY ||
        !manager.isEnabled) return
    val event = android.view.accessibility.AccessibilityEvent(
      android.view.accessibility.AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)
    event.setSource(decor)
    if (event.windowId < 0) return
    event.packageName = decor.context.packageName
    event.className = NalandaForegroundWindow::class.java.name
    try {
      manager.sendAccessibilityEvent(event)
    } catch (_: IllegalStateException) {
      // Accessibility may have been disabled between the check and the send.
      // No synthetic acknowledgement or retry.
    }
  }

  private fun stop() {
    if (!resumed) return
    resumed = false
    cancelFrame()
    manager.removeAccessibilityServicesStateChangeListener(this)
    decor.viewTreeObserver.removeOnWindowFocusChangeListener(this)
  }

  override fun onActivityPaused(activity: android.app.Activity) = stop()
  override fun onActivityStopped(activity: android.app.Activity) = stop()
  override fun onActivityDestroyed(activity: android.app.Activity) {
    stop()
    activity.unregisterActivityLifecycleCallbacks(this)
  }
  override fun onActivityCreated(activity: android.app.Activity, state: android.os.Bundle?) {}
  override fun onActivityStarted(activity: android.app.Activity) {}
  override fun onActivitySaveInstanceState(activity: android.app.Activity, state: android.os.Bundle) {}
}
`;
  if (activity.includes("NalandaForegroundWindow")) {
    if (!hosted || !activity.endsWith(observer) || !activity.includes(secure + registration)) {
      throw new Error("Unexpected Android foreground observer.");
    }
    activity = activity.slice(0, -observer.length).replace(secure + registration, secure);
    if (activity.includes("NalandaForegroundWindow")) throw new Error("Duplicate Android foreground observer.");
  }
  if (!hosted) return activity;
  if (!/^package com\.nalandaps\.erp\s*$/m.test(activity) || activity.split(secure).length !== 2
      || activity.split("super.onCreate(savedInstanceState)").length !== 2
      || activity.indexOf(secure) < activity.indexOf("super.onCreate(savedInstanceState)")) {
    throw new Error("Unrecognized Android foreground lifecycle.");
  }
  return activity.replace(secure, secure + registration) + observer;
}

if (platform === "android") {
  const manifest = join(generatedRoot, "android", "app", "src", "main", "AndroidManifest.xml");
  if (!existsSync(manifest)) throw new Error("Generated Android manifest was not found.");
  let text = readFileSync(manifest, "utf8");
  text = text.replace(/\sandroid:allowBackup="[^"]*"/g, "").replace(/\sandroid:fullBackupContent="[^"]*"/g, "").replace(/\sandroid:usesCleartextTraffic="[^"]*"/g, "");
  text = text.replace("<application", '<application android:allowBackup="false" android:fullBackupContent="false" android:usesCleartextTraffic="false"');
  if (!text.includes('android:allowBackup="false"') || !text.includes('android:usesCleartextTraffic="false"')) throw new Error("Android backup or cleartext hardening was not applied.");
  writeFileSync(manifest, text);
  const activities = filesBelow(join(generatedRoot, "android"), "MainActivity.kt");
  if (activities.length !== 1) throw new Error("Generated Android MainActivity was not found uniquely.");
  let activity = readFileSync(activities[0], "utf8");
  if (!activity.includes("FLAG_SECURE")) {
    if (!activity.includes("import android.os.Bundle")) activity = activity.replace(/(package[^\n]+\n)/, "$1\nimport android.os.Bundle\n");
    if (!activity.includes("import android.view.WindowManager")) activity = activity.replace(/(package[^\n]+\n)/, "$1\nimport android.view.WindowManager\n");
    if (activity.includes("super.onCreate(savedInstanceState)")) {
      activity = activity.replace(
        "super.onCreate(savedInstanceState)",
        "super.onCreate(savedInstanceState)\n    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)"
      );
    } else if (/class MainActivity\s*:\s*TauriActivity\(\)\s*\{\s*\}/.test(activity)) {
      activity = activity.replace(
        /class MainActivity\s*:\s*TauriActivity\(\)\s*\{\s*\}/,
        "class MainActivity : TauriActivity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(savedInstanceState)\n    window.setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE)\n  }\n}"
      );
    } else {
      throw new Error("Generated Android MainActivity lifecycle was not recognized.");
    }
  }
  if (!activity.includes("WindowManager.LayoutParams.FLAG_SECURE")) throw new Error("Android sensitive-screen protection was not applied.");
  writeFileSync(activities[0], withForegroundSignal(activity));
} else if (platform === "ios") {
  const candidates = filesBelow(join(generatedRoot, "apple"), "Info.plist");
  if (candidates.length < 1) throw new Error("Generated iOS Info.plist was not found.");
  for (const plist of candidates) {
    let text = readFileSync(plist, "utf8");
    if (!text.includes("UIFileSharingEnabled")) {
      text = text.replace("</dict>", "  <key>UIFileSharingEnabled</key>\n  <false/>\n  <key>LSSupportsOpeningDocumentsInPlace</key>\n  <false/>\n</dict>");
      writeFileSync(plist, text);
    }
  }
  const projects = filesBelow(join(generatedRoot, "apple"), "project.pbxproj");
  if (projects.length !== 1) throw new Error("Generated iOS Xcode project was not found uniquely.");
  let project = readFileSync(projects[0], "utf8");
  const xcodePnpmCommand = 'shellScript = "pnpm tauri ios xcode-script';
  const nonInteractiveXcodePnpmCommand = 'shellScript = "CI=true pnpm tauri ios xcode-script';
  if (!project.includes(nonInteractiveXcodePnpmCommand)) {
    if (!project.includes(xcodePnpmCommand)) throw new Error("Generated iOS Rust build phase was not recognized.");
    project = project.replace(xcodePnpmCommand, nonInteractiveXcodePnpmCommand);
    writeFileSync(projects[0], project);
  }
  if (!project.includes(nonInteractiveXcodePnpmCommand)) throw new Error("Generated iOS Rust build phase was not hardened for non-interactive CI.");
} else {
  throw new Error("Use android or ios.");
}

console.log(`Applied generated-project hardening for ${platform}.`);
