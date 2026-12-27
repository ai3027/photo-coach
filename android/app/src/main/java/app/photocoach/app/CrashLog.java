package app.photocoach.app;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import java.io.FileWriter;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 没有真机、没有 adb 时的"遥控日志"：任何未捕获异常先把堆栈写进 last-crash.txt，
 * 再交给系统原来的处理（照常闪退）。下次启动 JS 通过 NativeCamera.lastCrash() 读出来显示。
 */
final class CrashLog {
    private static final String FILE = "last-crash.txt";
    private static boolean reporting = false;

    static void install(Context ctx) {
        Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            if (reporting) {
                if (prev != null) prev.uncaughtException(t, e);
                return;
            }
            reporting = true;
            try {
                write(ctx, e);
            } catch (Throwable ignore) {
            }
            showFatal(ctx, e, prev, t);
        });
    }

    static void write(Context ctx, Throwable e) throws Exception {
        StringWriter sw = new StringWriter();
        e.printStackTrace(new PrintWriter(sw));
        try (FileWriter w = new FileWriter(new java.io.File(ctx.getFilesDir(), FILE), true)) {
            w.write("=== " + new SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(new Date()) + " ===\n" + sw + "\n");
        }
    }

    /** 最多保留最近 2 次，文本控制在 6KB 内，方便在页面横幅里显示 */
    static String read(Context ctx) {
        try {
            java.io.File f = new java.io.File(ctx.getFilesDir(), FILE);
            if (!f.exists()) return "";
            String s = new String(java.nio.file.Files.readAllBytes(f.toPath()));
            int parts = 0, idx = s.length();
            while (parts < 2 && (idx = s.lastIndexOf("=== ", idx - 1)) > 0) parts++;
            if (parts == 2 && idx > 0) s = s.substring(idx);
            return s.length() > 6000 ? s.substring(0, 6000) : s;
        } catch (Exception e) {
            return "";
        }
    }

    static void clear(Context ctx) {
        new java.io.File(ctx.getFilesDir(), FILE).delete();
    }

    /** 启动阶段 WebView 可能还不可用，先用原生对话框把异常留在屏幕上，再交给系统结束进程 */
    private static void showFatal(Context ctx, Throwable e, Thread.UncaughtExceptionHandler prev, Thread t) {
        String text = "取景教练发生崩溃，请截图反馈：\n\n" + brief(e);
        new Handler(Looper.getMainLooper()).post(() -> {
            try {
                new android.app.AlertDialog.Builder(ctx)
                    .setTitle("启动/运行异常")
                    .setMessage(text)
                    .setPositiveButton("复制并退出", (dialog, which) -> copy(ctx, text))
                    .setNegativeButton("直接退出", null)
                    .setCancelable(false)
                    .setOnDismissListener(dialog -> finish(prev, t, e))
                    .show();
            } catch (Throwable ignore) {
                finish(prev, t, e);
            }
        });
    }

    private static void finish(Thread.UncaughtExceptionHandler prev, Thread t, Throwable e) {
        if (prev != null) {
            prev.uncaughtException(t, e);
            return;
        }
        android.os.Process.killProcess(android.os.Process.myPid());
        System.exit(10);
    }

    private static void copy(Context ctx, String text) {
        try {
            android.content.ClipboardManager cm = (android.content.ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(android.content.ClipData.newPlainText("crash", text));
        } catch (Throwable ignore) {
        }
    }

    private static String brief(Throwable e) {
        StringWriter sw = new StringWriter();
        e.printStackTrace(new PrintWriter(sw));
        String s = sw.toString();
        return s.length() > 5000 ? s.substring(0, 5000) : s;
    }
}
