import android.app.UiAutomation;
import android.os.Bundle;
import android.os.HandlerThread;
import android.os.Looper;
import android.view.accessibility.AccessibilityNodeInfo;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Local emulator driver; ACTION_SET_TEXT supports exact Unicode unlike `adb shell input text`. */
public final class AgentUi {
    private static void collect(AccessibilityNodeInfo node, List<AccessibilityNodeInfo> result) {
        if (node == null) return;
        if (node.isVisibleToUser()) result.add(node);
        for (int i = 0; i < node.getChildCount(); i++) collect(node.getChild(i), result);
    }

    private static boolean action(UiAutomation ui, String mode, String selector, String value) {
        var root = ui.getRootInActiveWindow();
        if (root == null || !"brain.mobile.local33".contentEquals(root.getPackageName())) return false;
        var nodes = new ArrayList<AccessibilityNodeInfo>();
        collect(root, nodes);
        if (mode.equals("set")) {
            var fields = nodes.stream().filter(AccessibilityNodeInfo::isEditable).toList();
            int idx = Integer.parseInt(selector);
            if (idx >= fields.size()) return false;
            var args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
            return fields.get(idx).performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        }
        for (var node : nodes) {
            var text = node.getText();
            if (text == null) continue;
            if ((mode.equals("prefix") || mode.equals("click-prefix")) ? text.toString().startsWith(selector)
                    : selector.contentEquals(text)) {
                if (!mode.startsWith("click")) return true;
                for (var target = node; target != null; target = target.getParent())
                    if (target.isClickable() && target.isEnabled() && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
            }
        }
        return false;
    }

    public static void main(String[] args) throws Exception {
        var worker = new HandlerThread("qa-accessibility");
        worker.start();
        Class<?> connection = Class.forName("android.app.IUiAutomationConnection");
        var impl = Class.forName("android.app.UiAutomationConnection").getDeclaredConstructor();
        Constructor<UiAutomation> cons = UiAutomation.class.getDeclaredConstructor(Looper.class, connection);
        cons.setAccessible(true);
        UiAutomation ui = cons.newInstance(worker.getLooper(), impl.newInstance());
        Method connect = UiAutomation.class.getDeclaredMethod("connect");
        connect.invoke(ui);
        try (var in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            String line;
            int n = 0;
            while ((line = in.readLine()) != null) {
                String[] parts = line.split("\t", 3);
                var deadline = System.nanoTime() + 45_000_000_000L;
                while (!action(ui, parts[0], parts[1], parts.length == 3 ? parts[2] : "")) {
                    if (System.nanoTime() >= deadline) throw new IllegalStateException("Android check #" + (n + 1));
                    Thread.sleep(250);
                }
                System.out.println("PASS " + (++n)); // No credentials, UI tree or message content.
            }
        } finally {
            UiAutomation.class.getDeclaredMethod("disconnect").invoke(ui);
            worker.quitSafely();
        }
    }
}
