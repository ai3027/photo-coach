package app.photocoach.app;

import android.Manifest;
import android.os.Bundle;
import android.util.Log;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 必须在 super.onCreate 之前安装，Splash 主题才能正确切回 App 主题
        SplashScreen.installSplashScreen(this);
        CrashLog.install(this);
        // 自定义插件要在 super.onCreate 之前注册
        registerPlugin(PhotoSaverPlugin.class);
        registerPlugin(NativeCameraPlugin.class);
        super.onCreate(savedInstanceState);
        // 原生相机：首帧后再把 CameraX 预览插到 WebView 底下，避免 Activity 建视图期间改层级
        final WebView web = bridge.getWebView();
        if (web != null) {
            web.post(() -> {
                try {
                    NativeCameraPlugin.attachPreview(this, web);
                } catch (Throwable t) {
                    Log.e("NativeCamera", "attachPreview failed", t);
                    try {
                        CrashLog.write(this, t);
                    } catch (Exception ignore) {
                    }
                }
            });
        }
        EdgeToEdge.enable(this);
        // 取景器一打开就要相机，直接申请运行时权限；Android 10+ 写相册不需要存储权限
        requestPermissions(new String[] { Manifest.permission.CAMERA }, 101);
    }

    // 远程快门：音量键 / 耳机线控按键 = 按快门。事件抛给页面，页面调用拍照；按键在这里吃掉，不改变音量
    @Override
    public boolean onKeyDown(int keyCode, android.view.KeyEvent event) {
        if (isShutterKey(keyCode)) {
            if (event.getRepeatCount() == 0 && bridge != null) bridge.triggerWindowJSEvent("photocoachShutter", "{}");
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    public boolean onKeyUp(int keyCode, android.view.KeyEvent event) {
        if (isShutterKey(keyCode)) return true;
        return super.onKeyUp(keyCode, event);
    }

    private static boolean isShutterKey(int keyCode) {
        return keyCode == android.view.KeyEvent.KEYCODE_VOLUME_UP
            || keyCode == android.view.KeyEvent.KEYCODE_VOLUME_DOWN
            || keyCode == android.view.KeyEvent.KEYCODE_HEADSETHOOK
            || keyCode == android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
    }
}
