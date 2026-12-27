package app.photocoach.app;

import android.content.Context;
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

    static void install(Context ctx) {
        Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                write(ctx, e);
            } catch (Throwable ignore) {
            }
            if (prev != null) prev.uncaughtException(t, e);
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
}
