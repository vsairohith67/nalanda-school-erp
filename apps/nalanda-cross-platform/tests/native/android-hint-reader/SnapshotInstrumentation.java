package com.nalandaps.qa.snapshot;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Point;
import android.graphics.Rect;
import android.graphics.Region;
import android.hardware.display.DisplayManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import android.util.Xml;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.ByteArrayOutputStream;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.List;
import org.xmlpull.v1.XmlSerializer;

/** Test-only public Android accessibility reader; never runs in the ERP process. */
public final class SnapshotInstrumentation extends Instrumentation implements UiAutomation.OnAccessibilityEventListener, Runnable {
    private static final String PRODUCT = "com.nalandaps.erp";
    private static final String FOREGROUND = PRODUCT + ".NalandaForegroundWindow";
    private static final String PROTOCOL = "NPS_NATIVE_HINT_TREE_V1";
    private static final int LIMIT = 65536;
    private static final String IME_PROTOCOL = "NPS_NATIVE_DRAFT_IME_V1";
    private boolean imeRequest;
    private boolean requestValid;
    private String nonce;
    // Assigned only fixed source literals; never an exception or observed value.
    private String captureGuard = "NONCE";
    private int count;
    private int windowId;
    private Rect visibleBounds;
    private BoundedBytes writer;
    private final Object deliveryLock = new Object();
    private long deliveredAt;
    private long fencedAt;
    private boolean fencePending;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        nonce = arguments == null ? null : arguments.getString("nonce");
        imeRequest = arguments != null && arguments.containsKey("nps_request");
        requestValid = !imeRequest || IME_PROTOCOL.equals(arguments.getString("nps_request"));
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        String protocol = imeRequest ? IME_PROTOCOL : PROTOCOL;
        result.putString("nps_protocol", protocol);
        result.putString("nps_nonce", nonce == null ? "" : nonce);
        int code = Activity.RESULT_CANCELED;
        AccessibilityNodeInfo root = null;
        AccessibilityWindowInfo window = null;
        try {
            require(nonce != null && nonce.matches("[a-f0-9]{32}"));
            captureGuard = "REQUEST_MODE";
            require(requestValid);
            captureGuard = "AUTOMATION";
            UiAutomation automation = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            require(automation != null);
            captureGuard = "SERVICE_INFO";
            AccessibilityServiceInfo info = automation.getServiceInfo();
            require(info != null);
            captureGuard = "SERVICE_CONFIGURATION";
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
                    | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS
                    | AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            // Only tree captures arm a fresh foreground signal. The IME path stays separate.
            if (!imeRequest) automation.setOnAccessibilityEventListener(this);
            try {
                if (!imeRequest) {
                    synchronized (deliveryLock) { armedAt = SystemClock.uptimeMillis(); }
                }
                automation.setServiceInfo(info);
                captureGuard = "IDLE_READINESS";
                long configuredAt = SystemClock.uptimeMillis();
                automation.waitForIdle(1000, 10000);
                if (!imeRequest) awaitDeliveredIdle(configuredAt);
            } finally {
                if (!imeRequest) automation.setOnAccessibilityEventListener(null);
            }
            if (imeRequest) {
                String decision = draftIme(automation);
                captureGuard = "SERIALIZATION";
                result.putString("nps_status", "PASS");
                result.putString("nps_ime", decision);
                code = Activity.RESULT_OK;
                return;
            }
            root = foregroundRoot(automation);
            requireProductRoot(root);
            captureGuard = "WINDOW_OWNERSHIP";
            require(root.getWindowId() == windowId);
            // Do not accept the cached inventory as a post-root focus check.
            captureGuard = "TREE_WINDOW_REFRESH";
            require(automation.clearCache());
            window = root.getWindow();
            captureGuard = "WINDOW_OWNERSHIP";
            require(window != null && window.getId() == windowId);
            require(window.getDisplayId() == Display.DEFAULT_DISPLAY
                    && window.getType() == AccessibilityWindowInfo.TYPE_APPLICATION
                    && window.isActive() && window.isFocused());
            captureGuard = "DISPLAY_REGION";
            visibleBounds = new Rect();
            window.getBoundsInScreen(visibleBounds);
            DisplayManager displays = (DisplayManager) getContext().getSystemService(android.content.Context.DISPLAY_SERVICE);
            require(displays != null);
            Display display = displays.getDisplay(Display.DEFAULT_DISPLAY);
            require(display != null);
            Point size = new Point();
            display.getRealSize(size);
            require(size.x > 0 && size.y > 0 && visibleBounds.intersect(0, 0, size.x, size.y));
            captureGuard = "SERIALIZATION";
            writer = new BoundedBytes();
            XmlSerializer xml = Xml.newSerializer();
            xml.setOutput(writer, "UTF-8");
            xml.startTag(null, "hierarchy");
            captureGuard = "ROOT_VISIBILITY";
            require(root.isVisibleToUser());
            captureGuard = "NODE_TREE";
            node(xml, root, false, true, 0);
            captureGuard = "SERIALIZATION";
            xml.endTag(null, "hierarchy");
            xml.flush();
            byte[] bytes = writer.toByteArray();
            require(bytes.length > 0 && bytes.length <= LIMIT);
            result.putString("nps_status", "PASS");
            result.putString("nps_payload", Base64.encodeToString(bytes, Base64.NO_WRAP));
            result.putString("nps_bytes", Integer.toString(bytes.length));
            result.putString("nps_sha256", hex(MessageDigest.getInstance("SHA-256").digest(bytes)));
            code = Activity.RESULT_OK;
        } catch (Exception refused) {
            // No exception message, unknown string, hint or typed value leaves this process.
            result.clear();
            result.putString("nps_protocol", protocol);
            result.putString("nps_nonce", nonce != null && nonce.matches("[a-f0-9]{32}") ? nonce : "");
            result.putString("nps_status", "REFUSED");
            result.putString("nps_guard", captureGuard);
        } finally {
            if (window != null) window.recycle();
            if (root != null) root.recycle();
            // Public finish disconnects UiAutomation and terminates this self-targeted process.
            finish(code, result);
        }
    }

    // Same process-local clock as AccessibilityManager.sendAccessibilityEvent.
    // No event, text or node is retained. The event can only delay the existing
    // inventory, never stand in for foreground or package ownership.
    private long armedAt = -1;
    private int signalId = -1;
    private boolean signalConflict;

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        synchronized (deliveryLock) {
            deliveredAt = SystemClock.uptimeMillis();
            if (armedAt >= 0 && event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                    && PRODUCT.equals(event.getPackageName())
                    && FOREGROUND.equals(event.getClassName())
                    && event.getEventTime() > armedAt && event.getEventTime() <= deliveredAt) {
                int id = event.getWindowId();
                if (event.getDisplayId() != Display.DEFAULT_DISPLAY || id < 0
                        || (signalId >= 0 && id != signalId)) {
                    signalConflict = true;
                } else {
                    signalId = id;
                }
            }
            deliveryLock.notifyAll();
        }
    }

    // This marker runs on the same main looper as the accessibility callbacks.
    // It accounts only for messages already ahead of it in the local queue.
    @Override public void run() {
        synchronized (deliveryLock) {
            fencedAt = SystemClock.uptimeMillis();
            fencePending = false;
            deliveryLock.notifyAll();
        }
    }

    private void awaitDeliveredIdle(long configuredAt) throws InterruptedException {
        Looper main = getTargetContext().getMainLooper();
        require(main != null && Looper.myLooper() != main);
        Handler handler = new Handler(main);
        synchronized (deliveryLock) {
            for (;;) {
                long now = SystemClock.uptimeMillis();
                long remaining = 10000 - (now - configuredAt);
                captureGuard = "TREE_SIGNAL_CONFLICT";
                require(!signalConflict);
                captureGuard = signalId < 0 ? "TREE_SIGNAL_MISSING" : "IDLE_READINESS";
                require(remaining > 0);
                long quietAt = Math.max(configuredAt, deliveredAt) + 1000;
                if (signalId >= 0 && fencedAt >= quietAt) {
                    armedAt = -1;
                    return;
                }
                if (signalId < 0 || fencePending) {
                    deliveryLock.wait(remaining);
                } else if (now < quietAt) {
                    deliveryLock.wait(Math.min(remaining, quietAt - now));
                } else {
                    fencePending = true;
                    require(handler.post(this));
                }
            }
        }
    }

    // Idle events do not establish an accessible active window. Resolve exactly
    // one focused foreground app before the only root request in this capture.
    private AccessibilityNodeInfo foregroundRoot(UiAutomation automation) {
        captureGuard = "TREE_WINDOW_LIST";
        require(automation.clearCache());
        List<AccessibilityWindowInfo> windows = automation.getWindows();
        try {
            require(windows != null && !windows.isEmpty() && windows.size() <= 64);
            AccessibilityWindowInfo selected = null;
            HashSet<Integer> seen = new HashSet<>();
            for (AccessibilityWindowInfo row : windows) {
                captureGuard = "TREE_WINDOW_SCOPE";
                require(row != null && row.getDisplayId() == Display.DEFAULT_DISPLAY);
                require(row.getId() >= 0 && seen.add(row.getId()));
                if (!row.isActive() && !row.isFocused()) continue;
                captureGuard = "TREE_WINDOW_FOCUS";
                require(selected == null && row.isActive() && row.isFocused());
                require(row.getType() == AccessibilityWindowInfo.TYPE_APPLICATION);
                selected = row;
            }
            captureGuard = "TREE_WINDOW_MISSING";
            require(selected != null);
            captureGuard = "TREE_SIGNAL_MISMATCH";
            require(signalId == selected.getId());
            windowId = selected.getId();
            captureGuard = "ROOT_LOOKUP";
            // Do not prefetch children before binding package and current window.
            return selected.getRoot(0);
        } finally {
            if (windows != null) for (AccessibilityWindowInfo row : windows) {
                if (row != null) row.recycle();
            }
        }
    }

    private void requireProductRoot(AccessibilityNodeInfo candidate) {
        captureGuard = "ROOT_MISSING";
        require(candidate != null);
        captureGuard = "ROOT_PACKAGE_LOOKUP";
        CharSequence owner = candidate.getPackageName();
        captureGuard = "ROOT_PACKAGE_MISSING";
        require(owner != null);
        captureGuard = "ROOT_PACKAGE_COMPARISON";
        boolean product = PRODUCT.contentEquals(owner);
        captureGuard = "ROOT_PACKAGE_MISMATCH";
        require(product);
    }

    // One current display snapshot. No child prefetch, title, field or IME node access.
    private String draftIme(UiAutomation automation) {
        captureGuard = "DISPLAY_REGION";
        DisplayManager displays = (DisplayManager) getContext().getSystemService(android.content.Context.DISPLAY_SERVICE);
        require(displays != null);
        Display display = displays.getDisplay(Display.DEFAULT_DISPLAY);
        require(display != null && display.isValid());
        Point size = new Point();
        display.getRealSize(size);
        require(size.x > 0 && size.y > 0);
        Rect screen = new Rect(0, 0, size.x, size.y);

        captureGuard = "IME_WINDOWS";
        require(automation.clearCache());
        List<AccessibilityWindowInfo> windows = automation.getWindows();
        AccessibilityNodeInfo candidate = null;
        try {
            require(windows != null && !windows.isEmpty() && windows.size() <= 64);
            AccessibilityWindowInfo app = null, ime = null;
            HashSet<Integer> seen = new HashSet<>();
            int previousLayer = Integer.MAX_VALUE;
            Region above = new Region();
            for (AccessibilityWindowInfo row : windows) {
                captureGuard = "IME_WINDOW_SCOPE";
                require(row != null && row.getDisplayId() == Display.DEFAULT_DISPLAY);
                require(row.getId() >= 0 && seen.add(row.getId()));
                require(row.getLayer() >= 0 && row.getLayer() < previousLayer);
                previousLayer = row.getLayer();
                Region visible = new Region();
                row.getRegionInScreen(visible);
                visible.op(screen, Region.Op.INTERSECT);
                visible.op(above, Region.Op.DIFFERENCE);
                if (row.getType() == AccessibilityWindowInfo.TYPE_APPLICATION) {
                    captureGuard = "IME_APP_AUTHORITY";
                    require(app == null && row.isActive() && row.isFocused() && !visible.isEmpty());
                    app = row;
                } else {
                    captureGuard = "IME_OTHER_WINDOW";
                    require(!row.isActive() && !row.isFocused());
                    if (row.getType() == AccessibilityWindowInfo.TYPE_INPUT_METHOD) {
                        captureGuard = "IME_AMBIGUOUS";
                        require(ime == null && !visible.isEmpty());
                        ime = row;
                    } else {
                        require(row.getType() == AccessibilityWindowInfo.TYPE_SYSTEM);
                    }
                }
                above.op(visible, Region.Op.UNION);
            }
            captureGuard = "IME_APP_AUTHORITY";
            require(app != null);
            captureGuard = "IME_AMBIGUOUS";
            require(ime == null || ime.getLayer() > app.getLayer());
            captureGuard = "ROOT_LOOKUP";
            candidate = app.getRoot(0);
            requireProductRoot(candidate);
            captureGuard = "WINDOW_OWNERSHIP";
            require(candidate.getWindowId() == app.getId());
            captureGuard = "ROOT_VISIBILITY";
            require(candidate.isVisibleToUser());
            // No reported IME is a reason to withhold Back, never proof of dismissal.
            return ime == null ? "WITHHOLD_BACK" : "INTERACTIVE_IME";
        } finally {
            if (candidate != null) candidate.recycle();
            if (windows != null) for (AccessibilityWindowInfo row : windows) {
                if (row != null) row.recycle();
            }
        }
    }

    private void node(XmlSerializer xml, AccessibilityNodeInfo item, boolean passwordAncestor, boolean visibleAncestor, int depth) throws Exception {
        require(depth <= 128 && ++count <= 1000);
        // Refuse incomplete/foreign structure before any value/description/hint getter.
        require(PRODUCT.contentEquals(item.getPackageName()) && item.getWindowId() == windowId);
        boolean secret = passwordAncestor || item.isPassword();
        Rect bounds = new Rect();
        item.getBoundsInScreen(bounds);
        boolean visible = visibleAncestor && item.isVisibleToUser() && bounds.intersect(visibleBounds);
        if (visible) {
            xml.startTag(null, "node");
            attr(xml, "package", PRODUCT);
            attr(xml, "class", item.getClassName());
            attr(xml, "password", Boolean.toString(secret));
            attr(xml, "focused", Boolean.toString(item.isFocused()));
            attr(xml, "clickable", Boolean.toString(item.isClickable()));
            attr(xml, "enabled", Boolean.toString(item.isEnabled()));
            attr(xml, "bounds", "[" + bounds.left + "," + bounds.top + "][" + bounds.right + "," + bounds.bottom + "]");
            if (!secret) {
                attr(xml, "text", item.getText());
                attr(xml, "content-desc", item.getContentDescription());
                attr(xml, "resource-id", item.getViewIdResourceName());
                attr(xml, "hint", item.getHintText());
            }
        }
        for (int i = 0; i < item.getChildCount(); i++) {
            AccessibilityNodeInfo child = item.getChild(i);
            require(child != null);
            // Hidden branches are still structurally validated; they cannot supply assertion text.
            try { node(xml, child, secret, visible, depth + 1); }
            finally { child.recycle(); }
        }
        if (visible) xml.endTag(null, "node");
    }

    private static void attr(XmlSerializer xml, String name, CharSequence value) throws Exception {
        require(value == null || value.length() <= LIMIT);
        xml.attribute(null, name, value == null ? "" : value.toString());
    }
    private static void require(boolean value) { if (!value) throw new IllegalStateException("NPS_NATIVE_HINT_REFUSED"); }
    private static final class BoundedBytes extends ByteArrayOutputStream {
        @Override public synchronized void write(int value) {
            require(count < LIMIT);super.write(value);
        }
        @Override public synchronized void write(byte[] bytes, int offset, int length) {
            require(length >= 0 && count <= LIMIT - length);super.write(bytes, offset, length);
        }
    }
    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder();
        for (byte value : bytes) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 255));
        return result.toString();
    }
}
