package com.nalandaps.qa.snapshot;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Point;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Bundle;
import android.util.Base64;
import android.util.Xml;
import android.view.Display;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.ByteArrayOutputStream;
import java.security.MessageDigest;
import org.xmlpull.v1.XmlSerializer;

/** Test-only public Android accessibility reader; never runs in the ERP process. */
public final class SnapshotInstrumentation extends Instrumentation {
    private static final String PRODUCT = "com.nalandaps.erp";
    private static final String PROTOCOL = "NPS_NATIVE_HINT_TREE_V1";
    private static final int LIMIT = 65536;
    private String nonce;
    // Assigned only fixed source literals; never an exception or observed value.
    private String captureGuard = "NONCE";
    private int count;
    private int windowId;
    private Rect visibleBounds;
    private BoundedBytes writer;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        nonce = arguments == null ? null : arguments.getString("nonce");
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        result.putString("nps_protocol", PROTOCOL);
        result.putString("nps_nonce", nonce == null ? "" : nonce);
        int code = Activity.RESULT_CANCELED;
        AccessibilityNodeInfo root = null;
        AccessibilityWindowInfo window = null;
        try {
            require(nonce != null && nonce.matches("[a-f0-9]{32}"));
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
            automation.setServiceInfo(info);
            // Same idle bounds as the platform dump; no connection retry or added sleep.
            captureGuard = "IDLE_READINESS";
            automation.waitForIdle(1000, 10000);
            captureGuard = "ROOT_OWNERSHIP";
            root = automation.getRootInActiveWindow();
            require(root != null && PRODUCT.contentEquals(root.getPackageName()));
            captureGuard = "WINDOW_OWNERSHIP";
            windowId = root.getWindowId();
            window = root.getWindow();
            require(window != null && window.isActive() && window.getId() == windowId);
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
            result.putString("nps_protocol", PROTOCOL);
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
