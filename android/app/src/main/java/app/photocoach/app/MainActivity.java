package app.photocoach.app;

import android.Manifest;
import android.os.Bundle;
import android.util.Log;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        CrashLog.install(this);
        // 自定义插件要在 super.onCreate 之前注册
        registerPlugin(PhotoSaverPlugin.class);
        registerPlugin(NativeCameraPlugin.class);
        super.onCreate(savedInstanceState);
        // 原生相机：在 WebView 底下铺一层 CameraX 预览，WebView 背景透明只做 HUD。
        // 这一步出问题不能拖垮整个 App：记下来，页面会退回"没预览"而不是闪退
        try {
            NativeCameraPlugin.attachPreview(this, bridge.getWebView());
        } catch (Throwable t) {
            Log.e("NativeCamera", "attachPreview failed", t);
            try {
                CrashLog.write(this, t);
            } catch (Exception ignore) {
            }
        }
        EdgeToEdge.enable(this);
        // 取景器一打开就要相机，直接申请运行时权限；原生预览和 WebView 的 getUserMedia 都依赖它
        requestPermissions(new String[] { Manifest.permission.CAMERA, Manifest.permission.WRITE_EXTERNAL_STORAGE }, 101);
    }
}
